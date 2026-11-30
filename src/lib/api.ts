import type {
  ActionTargetSection,
  ActivityRecord,
  AppLanguage,
  AssistantAttachmentInput,
  BackgroundJobRecord,
  Conversation,
  ConversationMessage,
  DocumentProcessingStatus,
  ExecutedActionRecord,
  ExpenseRecord,
  GroceryRecord,
  InboxEventRecord,
  LearningMemoryEntry,
  MessageFeedback,
  MoneyLentRecord,
  NotificationStatusInfo,
  PendingConfirmResultItem,
  PendingReviewStatus,
  ProcessCommandResponse,
  ReminderRecord,
  ReviewActionDraft,
  TestPushNotificationResult,
  ThoughtRecord,
  UserProfile,
  WhatsAppStatusInfo,
  ElevenLabsStatusInfo,
  ElevenLabsSessionInfo,
  ElevenLabsToolResponse,
} from '../types';
import { getCurrentIdToken } from '../firebase';

export interface HealthResponse {
  ok: boolean;
  runtime: 'serverless' | 'node-server';
  websocketSupported: boolean;
  dbPersistence: string;
  persistentStorageConfigured?: boolean;
  firebaseProjectId?: string | null;
  firestoreDatabaseId?: string;
  firestoreConnected?: boolean;
  persistenceWarning?: string;
  geminiConfigured: boolean;
  elevenLabsConfigured: boolean;
  timestamp: string;
}

const unauthorizedListeners = new Set<() => void>();

export function registerUnauthorizedListener(listener: () => void): () => void {
  unauthorizedListeners.add(listener);
  return () => {
    unauthorizedListeners.delete(listener);
  };
}

function notifyUnauthorized(): void {
  for (const listener of unauthorizedListeners) {
    try {
      listener();
    } catch {
      // ignore listener errors
    }
  }
}

async function requestJson<T>(
  url: string,
  init?: RequestInit,
  retryOnHtml = true,
  retryOn401 = true
): Promise<T> {
  const token = await getCurrentIdToken(!retryOn401);
  const res = await fetch(url, {
    cache: 'no-store',
    ...init,
    headers: {
      Accept: 'application/json',
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(init?.headers || {}),
    },
  });

  if (res.status === 401 && retryOn401 && token) {
    return requestJson<T>(url, init, retryOnHtml, false);
  }

  const contentType = res.headers.get('content-type') || '';
  const rawText = await res.text();
  const trimmed = rawText.trim();
  const looksLikeHtml =
    contentType.includes('text/html') ||
    trimmed.startsWith('<!doctype') ||
    trimmed.startsWith('<!DOCTYPE') ||
    trimmed.startsWith('<html');

  if (looksLikeHtml && retryOnHtml) {
    await new Promise((resolve) => setTimeout(resolve, 1200));
    return requestJson<T>(url, init, false, retryOn401);
  }

  let parsed: unknown = null;
  if (trimmed && !looksLikeHtml) {
    try {
      parsed = JSON.parse(trimmed) as unknown;
    } catch {
      parsed = null;
    }
  }

  if (!res.ok) {
    if (res.status === 401) {
      notifyUnauthorized();
    }
    let message = `Request failed (${res.status})`;
    if (
      parsed &&
      typeof parsed === 'object' &&
      'error' in parsed &&
      typeof (parsed as { error?: unknown }).error === 'string'
    ) {
      message = (parsed as { error: string }).error;
    } else if (looksLikeHtml) {
      message = `API endpoint ${url} returned HTML (HTTP ${res.status}). The backend server may still be restarting — please wait a moment and reload.`;
    }
    throw new Error(message);
  }

  if (looksLikeHtml || parsed === null) {
    throw new Error(
      `API endpoint ${url} returned ${looksLikeHtml ? 'an HTML page' : 'non-JSON content'} (HTTP ${res.status}${contentType ? `, ${contentType}` : ''}). Please wait a moment for the server to finish restarting and reload.`
    );
  }

  return parsed as T;
}

export const api = {
  getHealth: () => requestJson<HealthResponse>('/api/health'),
  getProfile: () => requestJson<UserProfile>('/api/profile'),
  updateProfile: (payload: {
    name?: string;
    language?: AppLanguage;
    currency?: string;
    timezone?: string;
  }) =>
    requestJson<UserProfile>('/api/profile', {
      method: 'PUT',
      body: JSON.stringify(payload),
    }),

  listConversations: () => requestJson<Conversation[]>('/api/conversations'),
  searchConversations: (query: string) =>
    requestJson<Conversation[]>(
      query.trim()
        ? `/api/conversations?q=${encodeURIComponent(query.trim())}`
        : '/api/conversations'
    ),
  getConversation: (id: number) =>
    requestJson<{ messages: ConversationMessage[] }>(`/api/conversations/${id}`),
  deleteConversation: (id: number) =>
    requestJson<{ ok: boolean }>(`/api/conversations/${id}`, { method: 'DELETE' }),

  processCommand: async (
    payload: {
      text?: string;
      audioBase64?: string;
      audioMimeType?: string;
      attachments?: AssistantAttachmentInput[];
      source: 'voice' | 'text';
      conversationId?: number | null;
      language?: AppLanguage;
      timezone?: string;
      timezoneOffsetMinutes?: number;
      idempotencyKey?: string;
    },
    options?: {
      onUploadProgress?: (percent: number) => void;
    }
  ): Promise<ProcessCommandResponse> => {
    const bodyObj = {
      ...payload,
      timezone:
        payload.timezone ||
        (typeof Intl !== 'undefined' ? Intl.DateTimeFormat().resolvedOptions().timeZone : 'UTC'),
      timezoneOffsetMinutes:
        typeof payload.timezoneOffsetMinutes === 'number'
          ? payload.timezoneOffsetMinutes
          : new Date().getTimezoneOffset(),
    };

    if (
      payload.attachments &&
      payload.attachments.length > 0 &&
      typeof XMLHttpRequest !== 'undefined'
    ) {
      const token = await getCurrentIdToken();
      return new Promise<ProcessCommandResponse>((resolve, reject) => {
        const xhr = new XMLHttpRequest();
        xhr.open('POST', '/api/assistant/process', true);
        xhr.timeout = 60_000;
        xhr.setRequestHeader('Accept', 'application/json');
        xhr.setRequestHeader('Content-Type', 'application/json');
        if (token) {
          xhr.setRequestHeader('Authorization', `Bearer ${token}`);
        }
        xhr.upload.onprogress = (event) => {
          if (event.lengthComputable && event.total > 0) {
            const pct = Math.min(99, Math.max(5, Math.round((event.loaded / event.total) * 100)));
            options?.onUploadProgress?.(pct);
          }
        };
        xhr.upload.onload = () => {
          options?.onUploadProgress?.(100);
        };
        xhr.onload = () => {
          const contentType = (xhr.getResponseHeader('content-type') || '').toLowerCase();
          const raw = (xhr.responseText || '').trim();
          const looksLikeHtml =
            contentType.includes('text/html') ||
            raw.startsWith('<!doctype') ||
            raw.startsWith('<!DOCTYPE') ||
            raw.startsWith('<html');

          let parsed: unknown = null;
          if (raw && !looksLikeHtml) {
            try {
              parsed = JSON.parse(raw) as unknown;
            } catch {
              parsed = null;
            }
          }
          if (xhr.status >= 200 && xhr.status < 300 && parsed && typeof parsed === 'object') {
            resolve(parsed as ProcessCommandResponse);
            return;
          }
          if (xhr.status === 401) {
            notifyUnauthorized();
          }
          const serverErr =
            parsed &&
            typeof parsed === 'object' &&
            'error' in parsed &&
            typeof (parsed as { error?: unknown }).error === 'string'
              ? (parsed as { error: string }).error
              : xhr.status === 413
              ? 'Request payload exceeds the server size limit (4.5 MB on Vercel).'
              : looksLikeHtml
              ? `API endpoint /api/assistant/process returned HTML (HTTP ${xhr.status}). Please retry in a moment.`
              : `Request failed (${xhr.status})`;
          reject(new Error(serverErr));
        };
        xhr.onerror = () => {
          reject(new Error('Network error while uploading files. Please try again.'));
        };
        xhr.ontimeout = () => {
          reject(new Error('Request timed out. Please try again.'));
        };
        xhr.send(JSON.stringify(bodyObj));
      });
    }

    return requestJson<ProcessCommandResponse>('/api/assistant/process', {
      method: 'POST',
      body: JSON.stringify(bodyObj),
    });
  },

  confirmReviewedActions: (payload: {
    messageId: number;
    conversationId?: number;
    approvedItems: ReviewActionDraft[];
    language?: AppLanguage;
    timezone?: string;
    timezoneOffsetMinutes?: number;
    idempotencyKey?: string;
  }) =>
    requestJson<{
      ok: boolean;
      alreadyConfirmed?: boolean;
      conversationId: number;
      assistantMessageId: number;
      actions: ExecutedActionRecord[];
      results?: PendingConfirmResultItem[];
      savedCount?: number;
      failedCount?: number;
      replyText: string;
      documentStatus: DocumentProcessingStatus;
      reviewStatus?: PendingReviewStatus;
    }>('/api/assistant/confirm-actions', {
      method: 'POST',
      body: JSON.stringify({
        ...payload,
        timezone:
          payload.timezone ||
          (typeof Intl !== 'undefined' ? Intl.DateTimeFormat().resolvedOptions().timeZone : 'UTC'),
        timezoneOffsetMinutes:
          typeof payload.timezoneOffsetMinutes === 'number'
            ? payload.timezoneOffsetMinutes
            : new Date().getTimezoneOffset(),
      }),
    }),

  updatePendingActions: (
    messageId: number,
    payload: {
      conversationId?: number;
      items: ReviewActionDraft[];
      timezone?: string;
      timezoneOffsetMinutes?: number;
    }
  ) =>
    requestJson<{
      ok: boolean;
      conversationId: number;
      assistantMessageId: number;
      reviewItems: ReviewActionDraft[];
      replyText: string;
      needsClarification: boolean;
    }>(`/api/assistant/pending/${messageId}`, {
      method: 'PATCH',
      body: JSON.stringify({
        ...payload,
        timezone:
          payload.timezone ||
          (typeof Intl !== 'undefined' ? Intl.DateTimeFormat().resolvedOptions().timeZone : 'UTC'),
        timezoneOffsetMinutes:
          typeof payload.timezoneOffsetMinutes === 'number'
            ? payload.timezoneOffsetMinutes
            : new Date().getTimezoneOffset(),
      }),
    }),

  discardPendingActions: (messageId: number, conversationId?: number) =>
    requestJson<{
      ok: boolean;
      conversationId: number;
      assistantMessageId: number;
      reviewStatus: PendingReviewStatus;
      replyText: string;
    }>('/api/assistant/discard-actions', {
      method: 'POST',
      body: JSON.stringify({ messageId, conversationId }),
    }),

  editConversationTurn: (
    conversationId: number,
    payload: {
      userMessageId: number;
      newText: string;
      language?: AppLanguage;
      timezone?: string;
      timezoneOffsetMinutes?: number;
      idempotencyKey?: string;
    }
  ) =>
    requestJson<ProcessCommandResponse>(`/api/conversations/${conversationId}/edit-turn`, {
      method: 'POST',
      body: JSON.stringify({
        ...payload,
        timezone:
          payload.timezone ||
          (typeof Intl !== 'undefined' ? Intl.DateTimeFormat().resolvedOptions().timeZone : 'UTC'),
        timezoneOffsetMinutes:
          typeof payload.timezoneOffsetMinutes === 'number'
            ? payload.timezoneOffsetMinutes
            : new Date().getTimezoneOffset(),
      }),
    }),

  setMessageFeedback: (messageId: number, feedback: MessageFeedback) =>
    requestJson<{ ok: boolean; feedback: MessageFeedback }>(`/api/messages/${messageId}/feedback`, {
      method: 'PATCH',
      body: JSON.stringify({ feedback }),
    }),

  transcribeAudio: (payload: {
    audioBase64: string;
    audioMimeType: string;
    language?: AppLanguage;
  }) =>
    requestJson<{ transcript: string }>('/api/assistant/transcribe', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  updateExecutedAction: (
    targetSection: ActionTargetSection,
    recordId: number,
    assistantMessageId: number | undefined,
    updates: Record<string, unknown>
  ) =>
    requestJson<{ ok: boolean; updatedSummary: string; updatedFields: Record<string, unknown> }>(
      `/api/actions/${targetSection}/${recordId}`,
      {
        method: 'PATCH',
        body: JSON.stringify({ assistantMessageId, updates }),
      }
    ),

  listExpenses: () =>
    requestJson<{ items: ExpenseRecord[]; total: number; byCategory: Record<string, number> }>(
      '/api/expenses'
    ),
  addExpense: (payload: {
    item: string;
    amount: number;
    currency?: string;
    category?: string;
    date?: string;
  }) =>
    requestJson<{ items: ExpenseRecord[]; total: number; byCategory: Record<string, number> }>(
      '/api/expenses',
      { method: 'POST', body: JSON.stringify(payload) }
    ),
  updateExpense: (id: number, payload: Partial<ExpenseRecord>) =>
    requestJson<{ items: ExpenseRecord[]; total: number; byCategory: Record<string, number> }>(
      `/api/expenses/${id}`,
      { method: 'PATCH', body: JSON.stringify(payload) }
    ),
  deleteExpense: (id: number) =>
    requestJson<{ items: ExpenseRecord[]; total: number; byCategory: Record<string, number> }>(
      `/api/expenses/${id}`,
      { method: 'DELETE' }
    ),

  listReminders: () => requestJson<ReminderRecord[]>('/api/reminders'),
  addReminder: (payload: { title: string; due_at: string; timezone?: string; timezoneOffsetMinutes?: number }) =>
    requestJson<ReminderRecord[]>('/api/reminders', {
      method: 'POST',
      body: JSON.stringify({
        ...payload,
        timezone:
          payload.timezone ||
          (typeof Intl !== 'undefined' ? Intl.DateTimeFormat().resolvedOptions().timeZone : 'UTC'),
        timezoneOffsetMinutes:
          typeof payload.timezoneOffsetMinutes === 'number'
            ? payload.timezoneOffsetMinutes
            : new Date().getTimezoneOffset(),
      }),
    }),
  updateReminder: (id: number, payload: { status?: 'upcoming' | 'completed'; title?: string; due_at?: string }) =>
    requestJson<ReminderRecord[]>(`/api/reminders/${id}`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    }),
  deleteReminder: (id: number) =>
    requestJson<ReminderRecord[]>(`/api/reminders/${id}`, { method: 'DELETE' }),

  listGroceries: () => requestJson<GroceryRecord[]>('/api/grocery'),
  addGrocery: (payload: {
    item: string;
    quantity?: string;
    needed_date?: string;
    category?: string;
  }) =>
    requestJson<GroceryRecord[]>('/api/grocery', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  updateGrocery: (
    id: number,
    payload: {
      completed?: boolean;
      item?: string;
      quantity?: string;
      needed_date?: string;
      category?: string;
    }
  ) =>
    requestJson<GroceryRecord[]>(`/api/grocery/${id}`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    }),
  deleteGrocery: (id: number) =>
    requestJson<GroceryRecord[]>(`/api/grocery/${id}`, { method: 'DELETE' }),

  listMoneyLent: () =>
    requestJson<{ items: MoneyLentRecord[]; pendingTotal: number; repaidTotal: number }>(
      '/api/money-lent'
    ),
  addMoneyLent: (payload: { person: string; amount: number; date?: string; note?: string }) =>
    requestJson<{ items: MoneyLentRecord[]; pendingTotal: number; repaidTotal: number }>(
      '/api/money-lent',
      { method: 'POST', body: JSON.stringify(payload) }
    ),
  updateMoneyLent: (
    id: number,
    payload: { status?: 'pending' | 'repaid'; person?: string; amount?: number; date?: string }
  ) =>
    requestJson<{ items: MoneyLentRecord[]; pendingTotal: number; repaidTotal: number }>(
      `/api/money-lent/${id}`,
      { method: 'PATCH', body: JSON.stringify(payload) }
    ),
  deleteMoneyLent: (id: number) =>
    requestJson<{ items: MoneyLentRecord[]; pendingTotal: number; repaidTotal: number }>(
      `/api/money-lent/${id}`,
      { method: 'DELETE' }
    ),

  listThoughts: () => requestJson<ThoughtRecord[]>('/api/thoughts'),
  addThought: (payload: { content: string; topic?: string }) =>
    requestJson<ThoughtRecord[]>('/api/thoughts', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  updateThought: (id: number, payload: { content?: string; topic?: string }) =>
    requestJson<ThoughtRecord[]>(`/api/thoughts/${id}`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    }),
  deleteThought: (id: number) =>
    requestJson<ThoughtRecord[]>(`/api/thoughts/${id}`, { method: 'DELETE' }),

  listInbox: () =>
    requestJson<{ items: InboxEventRecord[]; unreadCount: number }>('/api/inbox'),
  markInboxRead: (id: number) =>
    requestJson<{ items: InboxEventRecord[]; unreadCount: number }>(`/api/inbox/${id}/read`, {
      method: 'PATCH',
    }),
  markAllInboxRead: () =>
    requestJson<{ items: InboxEventRecord[]; unreadCount: number }>('/api/inbox/read-all', {
      method: 'POST',
    }),

  listActivity: (source?: string) =>
    requestJson<ActivityRecord[]>(
      source && source !== 'all' ? `/api/activity?source=${encodeURIComponent(source)}` : '/api/activity'
    ),

  getNotificationStatus: () => requestJson<NotificationStatusInfo>('/api/notifications/status'),
  subscribePush: (subscription: PushSubscriptionJSON) =>
    requestJson<{ saved: boolean }>('/api/notifications/subscribe', {
      method: 'POST',
      body: JSON.stringify(subscription),
    }),
  unsubscribePush: (endpoint: string) =>
    requestJson<{ ok: boolean }>('/api/notifications/unsubscribe', {
      method: 'POST',
      body: JSON.stringify({ endpoint }),
    }),
  checkDueReminders: () =>
    requestJson<{ dueReminders: ReminderRecord[] }>('/api/notifications/due'),
  ackNotification: (payload: { reminderId: number; delivered: boolean; error?: string }) =>
    requestJson<{ ok: boolean }>('/api/notifications/ack', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  sendTestNotification: (endpoint?: string) =>
    requestJson<TestPushNotificationResult>('/api/notifications/test', {
      method: 'POST',
      body: JSON.stringify(endpoint ? { endpoint } : {}),
    }),

  getWhatsAppStatus: () => requestJson<WhatsAppStatusInfo>('/api/whatsapp/status'),

  getElevenLabsStatus: () => requestJson<ElevenLabsStatusInfo>('/api/elevenlabs/status'),
  createElevenLabsSession: (forceRefresh = false) =>
    requestJson<ElevenLabsSessionInfo>('/api/elevenlabs/session', {
      method: 'POST',
      body: JSON.stringify({ forceRefresh }),
    }),
  executeElevenLabsTool: (payload: {
    toolName?: string;
    arguments?: Record<string, unknown>;
    transcript?: string;
    conversationId?: number | null;
    language?: AppLanguage;
    timezone?: string;
    timezoneOffsetMinutes?: number;
    idempotencyKey?: string;
  }) =>
    requestJson<ElevenLabsToolResponse>('/api/elevenlabs/tool', {
      method: 'POST',
      body: JSON.stringify({
        ...payload,
        timezone:
          payload.timezone ||
          (typeof Intl !== 'undefined' ? Intl.DateTimeFormat().resolvedOptions().timeZone : 'UTC'),
        timezoneOffsetMinutes:
          typeof payload.timezoneOffsetMinutes === 'number'
            ? payload.timezoneOffsetMinutes
            : new Date().getTimezoneOffset(),
      }),
    }),

  listLearningMemory: () =>
    requestJson<{ userKey: string; items: LearningMemoryEntry[] }>('/api/memory'),
  deleteLearningMemoryEntry: (id: number) =>
    requestJson<{ ok: boolean; userKey: string; items: LearningMemoryEntry[] }>(
      `/api/memory/${id}`,
      { method: 'DELETE' }
    ),
  clearLearningMemory: () =>
    requestJson<{ ok: boolean; userKey: string; clearedCount: number; items: LearningMemoryEntry[] }>(
      '/api/memory',
      { method: 'DELETE' }
    ),

  getUploadConfig: () =>
    requestJson<{
      maxFileSizeBytes: number;
      maxFiles: number;
      allowedExtensions: string[];
      allowedMimeTypes: string[];
    }>('/api/uploads/config'),

  uploadDocumentJob: async (
    payload: {
      files: File[];
      text?: string;
      source?: 'voice' | 'text';
      conversationId?: number | null;
      language?: AppLanguage;
      timezone?: string;
      timezoneOffsetMinutes?: number;
      idempotencyKey?: string;
    },
    options?: {
      onUploadProgress?: (percent: number) => void;
      signal?: AbortSignal;
    }
  ): Promise<{
    ok: boolean;
    idempotentHit: boolean;
    job: BackgroundJobRecord;
    messages?: ConversationMessage[];
  }> => {
    const token = await getCurrentIdToken();
    const formData = new FormData();
    for (const file of payload.files) {
      formData.append('files', file, file.name);
    }
    if (payload.text?.trim()) {
      formData.append('text', payload.text.trim());
    }
    formData.append('source', payload.source || 'text');
    if (typeof payload.conversationId === 'number' && Number.isFinite(payload.conversationId)) {
      formData.append('conversationId', String(payload.conversationId));
    }
    if (payload.language) {
      formData.append('language', payload.language);
    }
    const tz =
      payload.timezone ||
      (typeof Intl !== 'undefined' ? Intl.DateTimeFormat().resolvedOptions().timeZone : 'UTC');
    formData.append('timezone', tz);
    const offset =
      typeof payload.timezoneOffsetMinutes === 'number'
        ? payload.timezoneOffsetMinutes
        : new Date().getTimezoneOffset();
    formData.append('timezoneOffsetMinutes', String(offset));
    if (payload.idempotencyKey) {
      formData.append('idempotencyKey', payload.idempotencyKey);
    }

    if (typeof XMLHttpRequest !== 'undefined') {
      return new Promise((resolve, reject) => {
        const xhr = new XMLHttpRequest();
        xhr.open('POST', '/api/jobs/documents', true);
        xhr.timeout = 65_000;
        xhr.setRequestHeader('Accept', 'application/json');
        if (token) {
          xhr.setRequestHeader('Authorization', `Bearer ${token}`);
        }

        const onAbortSignal = () => {
          xhr.abort();
        };
        if (options?.signal) {
          if (options.signal.aborted) {
            reject(new Error('Upload cancelled.'));
            return;
          }
          options.signal.addEventListener('abort', onAbortSignal, { once: true });
        }

        const cleanupAbortListener = () => {
          if (options?.signal) {
            options.signal.removeEventListener('abort', onAbortSignal);
          }
        };

        xhr.upload.onprogress = (event) => {
          if (event.lengthComputable && event.total > 0) {
            const pct = Math.min(99, Math.max(5, Math.round((event.loaded / event.total) * 100)));
            options?.onUploadProgress?.(pct);
          }
        };
        xhr.upload.onload = () => {
          options?.onUploadProgress?.(100);
        };
        xhr.onload = () => {
          cleanupAbortListener();
          const contentType = (xhr.getResponseHeader('content-type') || '').toLowerCase();
          const raw = (xhr.responseText || '').trim();
          const looksLikeHtml =
            contentType.includes('text/html') ||
            raw.startsWith('<!doctype') ||
            raw.startsWith('<!DOCTYPE') ||
            raw.startsWith('<html');

          let parsed: unknown = null;
          if (raw && !looksLikeHtml) {
            try {
              parsed = JSON.parse(raw) as unknown;
            } catch {
              parsed = null;
            }
          }
          if (xhr.status >= 200 && xhr.status < 300 && parsed && typeof parsed === 'object') {
            resolve(
              parsed as {
                ok: boolean;
                idempotentHit: boolean;
                job: BackgroundJobRecord;
                messages?: ConversationMessage[];
              }
            );
            return;
          }
          if (xhr.status === 401) {
            notifyUnauthorized();
          }
          const serverErr =
            parsed &&
            typeof parsed === 'object' &&
            'error' in parsed &&
            typeof (parsed as { error?: unknown }).error === 'string'
              ? (parsed as { error: string }).error
              : xhr.status === 413
              ? 'Uploaded file exceeds the server size limit.'
              : looksLikeHtml
              ? `Upload endpoint returned an unexpected HTML page (HTTP ${xhr.status}). Please retry.`
              : `Upload failed (${xhr.status})`;
          reject(new Error(serverErr));
        };
        xhr.onerror = () => {
          cleanupAbortListener();
          reject(new Error('Network error while uploading files. Please check your connection and try again.'));
        };
        xhr.ontimeout = () => {
          cleanupAbortListener();
          reject(new Error('Upload timed out. Please try again with a smaller file or stable connection.'));
        };
        xhr.onabort = () => {
          cleanupAbortListener();
          reject(new Error('Upload cancelled.'));
        };
        // Never set Content-Type manually so browser injects exact multipart/form-data boundary
        xhr.send(formData);
      });
    }

    return fetch('/api/jobs/documents', {
      method: 'POST',
      headers: token ? { Authorization: `Bearer ${token}` } : undefined,
      body: formData,
      signal: options?.signal,
    }).then(async (res) => {
      if (res.status === 401) {
        notifyUnauthorized();
      }
      const contentType = (res.headers.get('content-type') || '').toLowerCase();
      if (contentType.includes('text/html')) {
        throw new Error(`Upload endpoint returned unexpected HTML (HTTP ${res.status}).`);
      }
      const data = (await res.json()) as {
        ok?: boolean;
        idempotentHit?: boolean;
        job?: BackgroundJobRecord;
        messages?: ConversationMessage[];
        error?: string;
      };
      if (!res.ok || !data.job) {
        throw new Error(data.error || `Upload failed (${res.status})`);
      }
      return {
        ok: true,
        idempotentHit: Boolean(data.idempotentHit),
        job: data.job,
        ...(Array.isArray(data.messages) ? { messages: data.messages } : {}),
      };
    });
  },

  listJobs: (limit = 40) => requestJson<{ jobs: BackgroundJobRecord[] }>(`/api/jobs?limit=${limit}`),
  getJob: (id: string) => requestJson<{ job: BackgroundJobRecord }>(`/api/jobs/${encodeURIComponent(id)}`),
};
