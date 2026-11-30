import 'dotenv/config';
import http from 'http';
import express from 'express';
import type { Request, Response } from 'express';
import multer from 'multer';
import path from 'path';
import fs from 'fs';
import { fileURLToPath } from 'url';
import {
  db,
  getActiveDatabase,
  getBackgroundJob,
  getConversationMessages,
  getProfile,
  initDatabase,
  listActivity,
  listBackgroundJobs,
  listConversations,
  listExpenses,
  listGroceries,
  listInboxEvents,
  listMoneyLent,
  listReminders,
  listThoughts,
  markAllInboxEventsRead,
  markInboxEventRead,
  searchConversations,
  updateMessageFeedback,
  updateProfile,
} from './server/db.ts';
import {
  assertDurablePersistenceConfigured,
  confirmReviewedDocumentActions,
  discardPendingDraftActions,
  executeElevenLabsToolCommand,
  invalidateConversationContextCache,
  invalidateWorkspaceSnapshotCache,
  processAssistantCommand,
  transcribeAudioWithGemini35,
  updateExistingActionRecord,
  updatePendingDraftActions,
} from './server/actionEngine.ts';
import {
  deleteProcessedDocumentsForConversation,
  sanitizeUserFacingText,
} from './server/documentSecurity.ts';
import {
  getConfiguredDocumentModel,
  getConfiguredIntentModel,
  getRecentGeminiAttemptDiagnostics,
  hasConfiguredGeminiApiKey,
  invalidateWorkspaceContextCache,
} from './server/conversationIntelligence.ts';
import { getKnowledgeBaseStats, initKnowledgeBase } from './server/knowledgeBase.ts';
import {
  clearLearningMemoryForUser,
  deleteLearningMemoryEntry,
  listLearningMemory,
  recordCorrectionLearningMemory,
  resolveActiveUserKey,
} from './server/learningMemory.ts';
import { resolveTimezoneContext } from './server/deterministicParser.ts';
import { attachWebSocketHandlers } from './server/liveTalk.ts';
import {
  clearScheduledReminderTimer,
  getNotificationStatus,
  getPendingBrowserAlerts,
  markBrowserNotificationDelivered,
  processDueReminders,
  removePushSubscription,
  savePushSubscription,
  scheduleReminderNotification,
  sendTestPushNotification,
  startReminderScheduler,
} from './server/notifications.ts';
import {
  getWhatsAppStatus,
  handleIncomingWhatsAppPayload,
  verifyWebhookChallenge,
  verifyWebhookSignature,
} from './server/whatsapp.ts';
import {
  ElevenLabsConfigError,
  createElevenLabsSignedSession,
  getElevenLabsStatus,
  prewarmElevenLabsSession,
} from './server/elevenlabs.ts';
import {
  enqueueDocumentAnalysisJob,
  processBackgroundJobNow,
  startBackgroundJobWorker,
} from './server/jobWorker.ts';
import { MAX_ATTACHMENT_BYTES, MAX_ATTACHMENTS_PER_TURN } from './server/documentSecurity.ts';
import { flushCloudSnapshotIfDirty } from './server/dbSnapshotSync.ts';
import {
  getDatabasePersistenceMode,
  isPersistentDatabaseConfigured,
  isServerlessRuntime,
} from './server/runtimeEnv.ts';
import type {
  ActionTargetSection,
  AppLanguage,
  AssistantAttachmentInput,
  ReviewActionDraft,
} from './src/types.ts';

interface RequestWithRawBody extends Request {
  rawBody?: Buffer;
}

const VALID_LANGUAGES: AppLanguage[] = [
  'English',
  'Hindi',
  'Hinglish',
  'Bengali',
  'Telugu',
  'Kannada',
];

const documentUploadMiddleware = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: MAX_ATTACHMENT_BYTES,
    files: MAX_ATTACHMENTS_PER_TURN,
  },
});

let appSingletonPromise: Promise<express.Express> | null = null;

export async function flushDatabaseSnapshotIfNeeded(): Promise<void> {
  await flushCloudSnapshotIfDirty(getActiveDatabase());
}

function isPersistenceConfigError(message: string): boolean {
  return /not configured for serverless|persistence is not configured/i.test(message);
}

function handlePersistenceCheck(res: Response): boolean {
  try {
    assertDurablePersistenceConfigured();
    return true;
  } catch (err: unknown) {
    const message =
      err instanceof Error ? err.message : 'Database persistence is not configured.';
    res.status(503).json({ ok: false, error: sanitizeUserFacingText(message) });
    return false;
  }
}

export async function createApp(): Promise<express.Express> {
  if (appSingletonPromise) {
    return appSingletonPromise;
  }

  appSingletonPromise = (async () => {
    const serverless = isServerlessRuntime();
    initDatabase();
    initKnowledgeBase();
    if (!serverless) {
      startReminderScheduler();
      startBackgroundJobWorker();
      prewarmElevenLabsSession();
    }

    const app = express();
    app.use(
      express.json({
        limit: '24mb',
        verify: (req, _res, buf) => {
          (req as RequestWithRawBody).rawBody = buf;
        },
      })
    );

    app.use('/api', (req: Request, res: Response, next) => {
      const origin = req.header('origin');
      if (origin) {
        res.setHeader('Access-Control-Allow-Origin', origin);
        res.setHeader('Vary', 'Origin');
      } else {
        res.setHeader('Access-Control-Allow-Origin', '*');
      }
      res.setHeader('Access-Control-Allow-Methods', 'GET,POST,PUT,PATCH,DELETE,OPTIONS');
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type,Accept,Authorization,X-Requested-With');
      res.setHeader('Cache-Control', 'no-store');
      res.setHeader('X-Content-Type-Options', 'nosniff');

      if (req.method === 'OPTIONS') {
        res.status(204).end();
        return;
      }

      const startedAt = Date.now();
      res.on('finish', () => {
        if (res.statusCode >= 500) {
          console.error(
            `[SuniO API] ${req.method} ${req.originalUrl} -> ${res.statusCode} (${Date.now() - startedAt}ms)`
          );
        }
      });
      next();
    });

    app.get('/api/health', (_req: Request, res: Response) => {
      const elevenLabs = getElevenLabsStatus();
      const dbPersistence = getDatabasePersistenceMode();
      const persistentStorageConfigured = isPersistentDatabaseConfigured();
      res.json({
        ok: true,
        runtime: isServerlessRuntime() ? 'serverless' : 'node-server',
        websocketSupported: !isServerlessRuntime(),
        dbPersistence,
        persistentStorageConfigured,
        ...(dbPersistence === 'tmp-ephemeral'
          ? {
              persistenceWarning:
                'Serverless ephemeral /tmp storage active without cloud snapshot env vars (BLOB_READ_WRITE_TOKEN, UPSTASH_REDIS_REST_*, KV_REST_API_*, or FIREBASE_DATABASE_URL).',
            }
          : {}),
        geminiConfigured: hasConfiguredGeminiApiKey(),
        elevenLabsConfigured: elevenLabs.configured,
        timestamp: new Date().toISOString(),
      });
    });

    app.get('/api/cron/reminders', async (_req: Request, res: Response) => {
      try {
        const newlyDue = await processDueReminders();
        res.json({
          ok: true,
          checkedAt: new Date().toISOString(),
          dueCount: newlyDue.length,
        });
      } catch (err: unknown) {
        const message = err instanceof Error ? err.message : 'Unable to sweep due reminders.';
        console.error('[SuniO Cron] Reminder sweep error:', err);
        res.status(500).json({ ok: false, error: message });
      }
    });

  // --- Profile & Language ---
  app.get('/api/profile', (_req: Request, res: Response) => {
    res.json(getProfile());
  });

  app.put('/api/profile', (req: Request, res: Response) => {
    const { name, language, currency, timezone } = req.body as {
      name?: string;
      language?: AppLanguage;
      currency?: string;
      timezone?: string;
    };
    if (language && !VALID_LANGUAGES.includes(language)) {
      res.status(400).json({ error: 'Unsupported language.' });
      return;
    }
    res.json(updateProfile({ name, language, currency, timezone }));
  });

  // --- Conversations ---
  app.get('/api/conversations', (req: Request, res: Response) => {
    const query = typeof req.query.q === 'string' ? req.query.q.trim() : '';
    res.json(query ? searchConversations(query) : listConversations());
  });

  app.get('/api/conversations/:id', (req: Request, res: Response) => {
    const id = Number(req.params.id);
    if (!Number.isFinite(id)) {
      res.status(400).json({ error: 'Invalid conversation ID.' });
      return;
    }
    res.json({ messages: getConversationMessages(id) });
  });

  app.delete('/api/conversations/:id', (req: Request, res: Response) => {
    const id = Number(req.params.id);
    if (!Number.isFinite(id)) {
      res.status(400).json({ error: 'Invalid conversation ID.' });
      return;
    }
    deleteProcessedDocumentsForConversation(id);
    db.prepare(`DELETE FROM conversations WHERE id = ?`).run(id);
    invalidateConversationContextCache(id);
    res.json({ ok: true });
  });

  // --- Linguistic Knowledge Base Status ---
  app.get('/api/knowledge/status', (_req: Request, res: Response) => {
    res.json(getKnowledgeBaseStats());
  });

  // --- User-Specific Learning Memory ---
  app.get('/api/memory', (_req: Request, res: Response) => {
    const userKey = resolveActiveUserKey();
    res.json({
      userKey,
      items: listLearningMemory(userKey),
    });
  });

  app.delete('/api/memory/:id', (req: Request, res: Response) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      res.status(400).json({ error: 'Invalid memory entry ID.' });
      return;
    }
    const userKey = resolveActiveUserKey();
    const deleted = deleteLearningMemoryEntry(id, userKey);
    if (!deleted) {
      res.status(404).json({ error: 'Learning memory entry not found.' });
      return;
    }
    res.json({
      ok: true,
      userKey,
      items: listLearningMemory(userKey),
    });
  });

  app.delete('/api/memory', (_req: Request, res: Response) => {
    const userKey = resolveActiveUserKey();
    const clearedCount = clearLearningMemoryForUser(userKey);
    res.json({
      ok: true,
      userKey,
      clearedCount,
      items: [],
    });
  });

  // --- Assistant Command Processing (Voice Audio / Live Transcript / Typed Input) ---
  app.post('/api/assistant/process', async (req: Request, res: Response) => {
    try {
      const {
        text,
        audioBase64,
        audioMimeType,
        attachments,
        source,
        conversationId,
        language,
        timezone,
        timezoneOffsetMinutes,
        idempotencyKey,
      } = req.body as {
        text?: string;
        audioBase64?: string;
        audioMimeType?: string;
        attachments?: AssistantAttachmentInput[];
        source?: 'voice' | 'text';
        conversationId?: number | null;
        language?: AppLanguage;
        timezone?: string;
        timezoneOffsetMinutes?: number;
        idempotencyKey?: string;
      };

      const sanitizedAttachments: AssistantAttachmentInput[] = [];
      if (Array.isArray(attachments)) {
        if (attachments.length > 5) {
          res.status(400).json({ error: 'Please attach up to 5 images or PDFs at a time.' });
          return;
        }
        for (const att of attachments) {
          const name = typeof att?.name === 'string' ? att.name.trim() : 'attachment';
          const mimeType = typeof att?.mimeType === 'string' ? att.mimeType.trim().toLowerCase() : '';
          const dataBase64 = typeof att?.dataBase64 === 'string' ? att.dataBase64.trim() : '';
          const size = typeof att?.size === 'number' && Number.isFinite(att.size) ? att.size : undefined;
          if (!dataBase64) {
            res.status(400).json({
              error: `File "${name}" is empty or unreadable.`,
            });
            return;
          }
          if (dataBase64.length > 16 * 1024 * 1024) {
            res.status(400).json({
              error: `File "${name}" is too large. Please upload files under 10 MB.`,
            });
            return;
          }
          sanitizedAttachments.push({ name, mimeType, dataBase64, size });
        }
      }

      if (
        (!text || !text.trim()) &&
        (!audioBase64 || !audioMimeType) &&
        sanitizedAttachments.length === 0
      ) {
        res.status(400).json({ error: 'Please speak, attach an image/PDF, or enter a message first.' });
        return;
      }

      if (language && !VALID_LANGUAGES.includes(language)) {
        res.status(400).json({ error: 'Unsupported language.' });
        return;
      }

      const result = await processAssistantCommand({
        text: text?.trim(),
        audioBase64,
        audioMimeType,
        attachments: sanitizedAttachments.length > 0 ? sanitizedAttachments : undefined,
        source: source === 'voice' ? 'voice' : 'text',
        conversationId: conversationId ? Number(conversationId) : null,
        language,
        timezone: timezone?.trim() || 'UTC',
        timezoneOffsetMinutes: typeof timezoneOffsetMinutes === 'number' ? timezoneOffsetMinutes : 0,
        idempotencyKey: typeof idempotencyKey === 'string' ? idempotencyKey : undefined,
      });

      res.json(result);
    } catch (err: unknown) {
      const rawMessage = err instanceof Error ? err.message : 'Unable to process request.';
      const message = sanitizeUserFacingText(rawMessage);
      const isValidationError =
        /Unsupported file|exceeds the 10 MB|empty or corrupted|does not match|password-protected|encrypted|corrupted|up to 5/i.test(
          rawMessage
        );
      const isUnavailable =
        /GEMINI_API_KEY|unavailable|timed out|Quota exceeded|503|rate limit|Settings > Secrets/i.test(
          rawMessage
        );
      const statusCode = isPersistenceConfigError(rawMessage)
        ? 503
        : isValidationError
        ? 400
        : isUnavailable
        ? 424
        : 500;
      res.status(statusCode).json({ error: message });
    }
  });

  app.post('/api/assistant/confirm-actions', (req: Request, res: Response) => {
    try {
      const {
        messageId,
        conversationId,
        approvedItems,
        language,
        timezone,
        timezoneOffsetMinutes,
        idempotencyKey,
      } = req.body as {
        messageId?: number;
        conversationId?: number;
        approvedItems?: ReviewActionDraft[];
        language?: AppLanguage;
        timezone?: string;
        timezoneOffsetMinutes?: number;
        idempotencyKey?: string;
      };

      const msgId = Number(messageId);
      if (!Number.isInteger(msgId) || msgId <= 0) {
        res.status(400).json({ error: 'Valid assistant message ID is required.' });
        return;
      }
      if (!Array.isArray(approvedItems)) {
        res.status(400).json({ error: 'Approved items list is required.' });
        return;
      }
      if (language && !VALID_LANGUAGES.includes(language)) {
        res.status(400).json({ error: 'Unsupported language.' });
        return;
      }

      const convIdParsed =
        typeof conversationId === 'number' && Number.isInteger(conversationId) && conversationId > 0
          ? conversationId
          : undefined;

      const confirmed = confirmReviewedDocumentActions({
        messageId: msgId,
        conversationId: convIdParsed,
        approvedItems,
        language,
        timezone: timezone?.trim() || 'UTC',
        timezoneOffsetMinutes:
          typeof timezoneOffsetMinutes === 'number' ? timezoneOffsetMinutes : 0,
        idempotencyKey: typeof idempotencyKey === 'string' ? idempotencyKey : undefined,
      });

      res.json(confirmed);
    } catch (err: unknown) {
      const rawMessage = err instanceof Error ? err.message : 'Unable to confirm items.';
      const status = isPersistenceConfigError(rawMessage)
        ? 503
        : /not found/i.test(rawMessage)
        ? 404
        : /discarded|already confirmed/i.test(rawMessage)
        ? 409
        : /valid positive amount|required|select at least|missing|provide|specify|enter/i.test(rawMessage)
        ? 400
        : 500;
      res.status(status).json({ error: sanitizeUserFacingText(rawMessage) });
    }
  });

  app.patch('/api/assistant/pending/:messageId', (req: Request, res: Response) => {
    try {
      const msgId = Number(req.params.messageId);
      if (!Number.isInteger(msgId) || msgId <= 0) {
        res.status(400).json({ error: 'Valid assistant message ID is required.' });
        return;
      }
      const { conversationId, items, timezone, timezoneOffsetMinutes } = req.body as {
        conversationId?: number;
        items?: ReviewActionDraft[];
        timezone?: string;
        timezoneOffsetMinutes?: number;
      };
      if (!Array.isArray(items)) {
        res.status(400).json({ error: 'Pending items array is required.' });
        return;
      }
      const convIdParsed =
        typeof conversationId === 'number' && Number.isInteger(conversationId) && conversationId > 0
          ? conversationId
          : undefined;
      const updated = updatePendingDraftActions({
        messageId: msgId,
        conversationId: convIdParsed,
        items,
        timezone: timezone?.trim() || 'UTC',
        timezoneOffsetMinutes:
          typeof timezoneOffsetMinutes === 'number' ? timezoneOffsetMinutes : 0,
      });
      res.json(updated);
    } catch (err: unknown) {
      const rawMessage = err instanceof Error ? err.message : 'Unable to update pending items.';
      const status = /not found/i.test(rawMessage)
        ? 404
        : /discarded|already been confirmed/i.test(rawMessage)
        ? 409
        : 400;
      res.status(status).json({ error: sanitizeUserFacingText(rawMessage) });
    }
  });

  app.post('/api/assistant/discard-actions', (req: Request, res: Response) => {
    try {
      const body = (req.body || {}) as { messageId?: number; conversationId?: number };
      const msgId = Number(body.messageId);
      if (!Number.isInteger(msgId) || msgId <= 0) {
        res.status(400).json({ error: 'Valid assistant message ID is required.' });
        return;
      }
      const convIdParsed =
        typeof body.conversationId === 'number' &&
        Number.isInteger(body.conversationId) &&
        body.conversationId > 0
          ? body.conversationId
          : undefined;
      const discarded = discardPendingDraftActions({
        messageId: msgId,
        conversationId: convIdParsed,
      });
      res.json(discarded);
    } catch (err: unknown) {
      const rawMessage = err instanceof Error ? err.message : 'Unable to discard pending items.';
      const status = /not found/i.test(rawMessage)
        ? 404
        : /already confirmed/i.test(rawMessage)
        ? 409
        : 400;
      res.status(status).json({ error: sanitizeUserFacingText(rawMessage) });
    }
  });

  app.post('/api/conversations/:id/edit-turn', async (req: Request, res: Response) => {
    const convId = Number(req.params.id);
    if (!Number.isFinite(convId)) {
      res.status(400).json({ error: 'Invalid conversation ID.' });
      return;
    }

    try {
      const { userMessageId, newText, language, timezone, timezoneOffsetMinutes, idempotencyKey } =
        req.body as {
          userMessageId?: number;
          newText?: string;
          language?: AppLanguage;
          timezone?: string;
          timezoneOffsetMinutes?: number;
          idempotencyKey?: string;
        };

      if (!Number.isFinite(Number(userMessageId)) || !newText?.trim()) {
        res.status(400).json({ error: 'Message ID and updated text are required.' });
        return;
      }

      if (language && !VALID_LANGUAGES.includes(language)) {
        res.status(400).json({ error: 'Unsupported language.' });
        return;
      }

      const existingMsg = db
        .prepare(`SELECT id, raw_text, source FROM messages WHERE id = ? AND conversation_id = ? AND role = 'user'`)
        .get(Number(userMessageId), convId) as
        | { id: number; raw_text: string; source: 'voice' | 'text' }
        | undefined;

      if (!existingMsg) {
        res.status(404).json({ error: 'User message not found.' });
        return;
      }

      const now = new Date().toISOString();
      db.transaction(() => {
        db.prepare(
          `INSERT INTO user_corrections (original_text, corrected_text, target_section, record_id, created_at)
           VALUES (?, ?, 'conversation', ?, ?)`
        ).run(existingMsg.raw_text, newText.trim(), existingMsg.id, now);
        db.prepare(`DELETE FROM messages WHERE conversation_id = ? AND id >= ?`).run(
          convId,
          existingMsg.id
        );
      })();
      invalidateConversationContextCache(convId);

      const result = await processAssistantCommand({
        text: newText.trim(),
        source: existingMsg.source === 'voice' ? 'voice' : 'text',
        conversationId: convId,
        language,
        timezone: timezone?.trim() || 'UTC',
        timezoneOffsetMinutes: typeof timezoneOffsetMinutes === 'number' ? timezoneOffsetMinutes : 0,
        idempotencyKey: typeof idempotencyKey === 'string' ? idempotencyKey : undefined,
      });

      if (
        existingMsg.raw_text.trim().toLowerCase() !== newText.trim().toLowerCase() &&
        result.actions.length > 0
      ) {
        const primaryAction = result.actions[0];
        recordCorrectionLearningMemory({
          originalPhrase: existingMsg.raw_text,
          correctedSummary: result.actions.map((a) => a.summary).join('; '),
          targetSection: primaryAction.targetSection,
          detectedIntent: primaryAction.actionType,
          extractedEntities: primaryAction.editableFields,
          category: primaryAction.editableFields.category,
          languagePreference: language,
        });
      }

      res.json(result);
    } catch (err: unknown) {
      const rawMessage = err instanceof Error ? err.message : 'Unable to update message.';
      const message = sanitizeUserFacingText(rawMessage);
      const isUnavailable =
        /GEMINI_API_KEY|unavailable|timed out|Quota exceeded|503|rate limit|Settings > Secrets/i.test(
          rawMessage
        );
      res.status(isUnavailable ? 424 : 500).json({ error: message });
    }
  });

  app.patch('/api/messages/:id/feedback', (req: Request, res: Response) => {
    const id = Number(req.params.id);
    if (!Number.isFinite(id)) {
      res.status(400).json({ error: 'Invalid message ID.' });
      return;
    }
    const { feedback } = req.body as { feedback?: 'like' | 'dislike' | null };
    if (feedback !== 'like' && feedback !== 'dislike' && feedback !== null) {
      res.status(400).json({ error: 'Invalid feedback value.' });
      return;
    }
    updateMessageFeedback(id, feedback);
    res.json({ ok: true, feedback });
  });

  app.post('/api/assistant/transcribe', async (req: Request, res: Response) => {
    try {
      const { audioBase64, audioMimeType, language } = req.body as {
        audioBase64?: string;
        audioMimeType?: string;
        language?: AppLanguage;
      };

      if (!audioBase64 || !audioMimeType) {
        res.status(400).json({ error: 'Audio data is required for transcription.' });
        return;
      }

      if (language && !VALID_LANGUAGES.includes(language)) {
        res.status(400).json({ error: 'Unsupported language.' });
        return;
      }

      const transcript = await transcribeAudioWithGemini35({
        audioBase64,
        audioMimeType,
        language,
      });

      res.json({ transcript });
    } catch (err: unknown) {
      const rawMessage = err instanceof Error ? err.message : 'Unable to transcribe audio.';
      const message = sanitizeUserFacingText(rawMessage);
      const isUnavailable =
        /GEMINI_API_KEY|unavailable|timed out|Quota exceeded|503|429|rate limit|Settings > Secrets/i.test(
          rawMessage
        );
      res.status(isUnavailable ? 424 : 500).json({ error: message });
    }
  });

  // --- Inline Correction of Executed Action (No Duplicates) ---
  app.patch('/api/actions/:targetSection/:recordId', (req: Request, res: Response) => {
    const targetSection = req.params.targetSection as ActionTargetSection;
    const recordId = Number(req.params.recordId);
    const allowed: ActionTargetSection[] = ['expenses', 'reminders', 'grocery', 'money_lent', 'thoughts'];

    if (!allowed.includes(targetSection) || !Number.isFinite(recordId)) {
      res.status(400).json({ error: 'Invalid action target.' });
      return;
    }

    try {
      assertDurablePersistenceConfigured();
      const { assistantMessageId, updates } = req.body as {
        assistantMessageId?: number;
        updates: Record<string, unknown>;
      };

      const result = updateExistingActionRecord({
        targetSection,
        recordId,
        assistantMessageId,
        updates: (updates || {}) as Parameters<typeof updateExistingActionRecord>[0]['updates'],
      });

      res.json({ ok: true, ...result });
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : 'Failed to update record.';
      res.status(isPersistenceConfigError(message) ? 503 : 404).json({ error: message });
    }
  });

  // --- Expenses ---
  app.get('/api/expenses', (_req: Request, res: Response) => {
    res.json(listExpenses());
  });

  app.post('/api/expenses', (req: Request, res: Response) => {
    if (!handlePersistenceCheck(res)) return;
    const {
      item,
      amount,
      currency,
      category,
      date,
      expense_time,
      notes,
      quantity,
      unit,
      unit_price,
      price_mode,
    } = req.body as {
      item?: string;
      amount?: number;
      currency?: string;
      category?: string;
      date?: string;
      expense_time?: string;
      notes?: string;
      quantity?: number;
      unit?: string;
      unit_price?: number;
      price_mode?: 'unit' | 'total' | 'ambiguous' | 'missing';
    };
    const qtyVal = typeof quantity === 'number' && Number.isFinite(quantity) && quantity > 0 ? quantity : null;
    const unitStr = typeof unit === 'string' ? unit.trim() : '';
    const unitPricePaise =
      price_mode !== 'total' && typeof unit_price === 'number' && Number.isFinite(unit_price) && unit_price > 0
        ? Math.round(unit_price * 100)
        : null;
    const unitPriceVal = unitPricePaise ? Number((unitPricePaise / 100).toFixed(2)) : null;
    const effectiveMode = price_mode || (unitPricePaise ? 'unit' : 'total');
    const amountPaise =
      effectiveMode === 'unit' && unitPricePaise && qtyVal
        ? Math.round(qtyVal * unitPricePaise)
        : typeof amount === 'number' && Number.isFinite(amount) && amount > 0
        ? Math.round(amount * 100)
        : 0;
    const finalAmount = Number((amountPaise / 100).toFixed(2));
    if (!item?.trim() || amountPaise <= 0) {
      res.status(400).json({ error: 'Item and a positive amount are required.' });
      return;
    }
    const now = new Date().toISOString();
    const profile = getProfile();
    const tzCtx = resolveTimezoneContext({ profileTimezone: profile.timezone });
    const cur = (currency || profile.currency || 'INR').toUpperCase();
    const cat = category?.trim() || 'Other';
    const expDate = date?.trim() || tzCtx.todayYmd;
    const expTime = expense_time?.trim() || tzCtx.localTimeHm;
    const curSummary = cur === 'INR' ? 'Rs' : cur;

    const info = db
      .prepare(
        `INSERT INTO expenses (item, canonical_item, amount, amount_paise, unit_price, unit_price_paise, price_mode, currency, category, quantity, unit, date, expense_time, notes, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        item.trim(),
        item.trim().toLowerCase(),
        finalAmount,
        amountPaise,
        unitPriceVal,
        unitPricePaise,
        effectiveMode,
        cur,
        cat,
        qtyVal,
        unitStr,
        expDate,
        expTime,
        notes?.trim() || '',
        now,
        now
      );
    const id = Number(info.lastInsertRowid);
    const verified = db.prepare(`SELECT id FROM expenses WHERE id = ?`).get(id) as
      | { id: number }
      | undefined;
    if (!verified) {
      res.status(500).json({ error: 'Expense could not be verified in database after save.' });
      return;
    }
    db.prepare(
      `INSERT INTO activity_log (source, action_type, target_section, target_id, summary, created_at)
       VALUES ('text', 'expense_add', 'expenses', ?, ?, ?)`
    ).run(id, `${item.trim()} (${curSummary} ${finalAmount.toFixed(2)})`, now);
    invalidateWorkspaceContextCache();
    invalidateWorkspaceSnapshotCache();

    res.status(201).json(listExpenses());
  });

  app.patch('/api/expenses/:id', (req: Request, res: Response) => {
    if (!handlePersistenceCheck(res)) return;
    const id = Number(req.params.id);
    if (!Number.isFinite(id)) {
      res.status(400).json({ error: 'Invalid expense ID.' });
      return;
    }
    try {
      updateExistingActionRecord({
        targetSection: 'expenses',
        recordId: id,
        updates: req.body as Parameters<typeof updateExistingActionRecord>[0]['updates'],
      });
      res.json(listExpenses());
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : 'Expense not found.';
      res.status(404).json({ error: message });
    }
  });

  app.delete('/api/expenses/:id', (req: Request, res: Response) => {
    if (!handlePersistenceCheck(res)) return;
    const id = Number(req.params.id);
    if (!Number.isFinite(id)) {
      res.status(400).json({ error: 'Invalid expense ID.' });
      return;
    }
    db.prepare(`DELETE FROM expenses WHERE id = ?`).run(id);
    invalidateWorkspaceContextCache();
    invalidateWorkspaceSnapshotCache();
    res.json(listExpenses());
  });

  // --- Reminders ---
  app.get('/api/reminders', (_req: Request, res: Response) => {
    res.json(listReminders());
  });

  app.post('/api/reminders', (req: Request, res: Response) => {
    if (!handlePersistenceCheck(res)) return;
    const { title, due_at, timezone, timezoneOffsetMinutes } = req.body as {
      title?: string;
      due_at?: string;
      timezone?: string;
      timezoneOffsetMinutes?: number;
    };
    if (!title?.trim() || !due_at || Number.isNaN(Date.parse(due_at))) {
      res.status(400).json({ error: 'Reminder title and valid date/time are required.' });
      return;
    }
    const now = new Date().toISOString();
    const dueIso = new Date(due_at).toISOString();
    const tzCtx = resolveTimezoneContext({
      requestedTimezone: timezone,
      requestedOffsetMinutes: timezoneOffsetMinutes,
      profileTimezone: getProfile().timezone,
    });
    const info = db
      .prepare(
        `INSERT INTO reminders (title, due_at, timezone, timezone_offset_minutes, status, source, created_at, updated_at)
         VALUES (?, ?, ?, ?, 'upcoming', 'text', ?, ?)`
      )
      .run(title.trim(), dueIso, tzCtx.timezone, tzCtx.timezoneOffsetMinutes, now, now);
    const id = Number(info.lastInsertRowid);
    const verified = db.prepare(`SELECT id FROM reminders WHERE id = ?`).get(id) as
      | { id: number }
      | undefined;
    if (!verified) {
      res.status(500).json({ error: 'Reminder could not be verified in database after save.' });
      return;
    }
    scheduleReminderNotification(id, dueIso);
    const verifiedSched = db
      .prepare(`SELECT id FROM notification_schedules WHERE reminder_id = ? LIMIT 1`)
      .get(id) as { id: number } | undefined;
    if (!verifiedSched) {
      res.status(500).json({ error: 'Reminder schedule could not be verified after save.' });
      return;
    }
    db.prepare(
      `INSERT INTO activity_log (source, action_type, target_section, target_id, summary, created_at)
       VALUES ('text', 'reminder_add', 'reminders', ?, ?, ?)`
    ).run(id, title.trim(), now);
    invalidateWorkspaceContextCache();
    invalidateWorkspaceSnapshotCache();
    res.status(201).json(listReminders());
  });

  app.patch('/api/reminders/:id', (req: Request, res: Response) => {
    if (!handlePersistenceCheck(res)) return;
    const id = Number(req.params.id);
    if (!Number.isFinite(id)) {
      res.status(400).json({ error: 'Invalid reminder ID.' });
      return;
    }
    const { status, title, due_at } = req.body as {
      status?: 'upcoming' | 'completed';
      title?: string;
      due_at?: string;
    };
    const now = new Date().toISOString();
    if (status === 'upcoming' || status === 'completed') {
      db.prepare(`UPDATE reminders SET status = ?, updated_at = ? WHERE id = ?`).run(status, now, id);
      if (status === 'completed') {
        clearScheduledReminderTimer(id);
      } else {
        const row = db.prepare(`SELECT due_at FROM reminders WHERE id = ?`).get(id) as
          | { due_at: string }
          | undefined;
        if (row) scheduleReminderNotification(id, row.due_at);
      }
      invalidateWorkspaceContextCache();
      invalidateWorkspaceSnapshotCache();
    }
    if (title !== undefined || due_at !== undefined) {
      updateExistingActionRecord({
        targetSection: 'reminders',
        recordId: id,
        updates: { title, due_at },
      });
      if (due_at && !Number.isNaN(Date.parse(due_at))) {
        scheduleReminderNotification(id, new Date(due_at).toISOString());
      }
    }
    res.json(listReminders());
  });

  app.delete('/api/reminders/:id', (req: Request, res: Response) => {
    if (!handlePersistenceCheck(res)) return;
    const id = Number(req.params.id);
    if (!Number.isFinite(id)) {
      res.status(400).json({ error: 'Invalid reminder ID.' });
      return;
    }
    clearScheduledReminderTimer(id);
    db.prepare(`DELETE FROM reminders WHERE id = ?`).run(id);
    invalidateWorkspaceContextCache();
    invalidateWorkspaceSnapshotCache();
    res.json(listReminders());
  });

  // --- Grocery ---
  app.get('/api/grocery', (_req: Request, res: Response) => {
    res.json(listGroceries());
  });

  app.post('/api/grocery', (req: Request, res: Response) => {
    if (!handlePersistenceCheck(res)) return;
    const { item, quantity, needed_date, category } = req.body as {
      item?: string;
      quantity?: string;
      needed_date?: string;
      category?: string;
    };
    if (!item?.trim()) {
      res.status(400).json({ error: 'Item name is required.' });
      return;
    }
    const now = new Date().toISOString();
    const info = db
      .prepare(
        `INSERT INTO groceries (item, quantity, needed_date, category, completed, created_at, updated_at)
         VALUES (?, ?, ?, ?, 0, ?, ?)`
      )
      .run(
        item.trim(),
        quantity?.trim() || '',
        needed_date?.trim() || null,
        category?.trim() || 'Groceries',
        now,
        now
      );
    const id = Number(info.lastInsertRowid);
    const verified = db.prepare(`SELECT id FROM groceries WHERE id = ?`).get(id) as
      | { id: number }
      | undefined;
    if (!verified) {
      res.status(500).json({ error: 'Grocery item could not be verified in database after save.' });
      return;
    }
    db.prepare(
      `INSERT INTO activity_log (source, action_type, target_section, target_id, summary, created_at)
       VALUES ('text', 'grocery_add', 'grocery', ?, ?, ?)`
    ).run(id, quantity?.trim() ? `${item.trim()} (${quantity.trim()})` : item.trim(), now);
    invalidateWorkspaceContextCache();
    invalidateWorkspaceSnapshotCache();
    res.status(201).json(listGroceries());
  });

  app.patch('/api/grocery/:id', (req: Request, res: Response) => {
    if (!handlePersistenceCheck(res)) return;
    const id = Number(req.params.id);
    if (!Number.isFinite(id)) {
      res.status(400).json({ error: 'Invalid grocery ID.' });
      return;
    }
    const { completed, item, quantity, needed_date, category } = req.body as {
      completed?: boolean;
      item?: string;
      quantity?: string;
      needed_date?: string;
      category?: string;
    };
    const now = new Date().toISOString();
    if (typeof completed === 'boolean') {
      db.prepare(`UPDATE groceries SET completed = ?, updated_at = ? WHERE id = ?`).run(
        completed ? 1 : 0,
        now,
        id
      );
      invalidateWorkspaceContextCache();
      invalidateWorkspaceSnapshotCache();
    }
    if (
      item !== undefined ||
      quantity !== undefined ||
      needed_date !== undefined ||
      category !== undefined
    ) {
      updateExistingActionRecord({
        targetSection: 'grocery',
        recordId: id,
        updates: { item, quantity, needed_date, category },
      });
    }
    res.json(listGroceries());
  });

  app.delete('/api/grocery/:id', (req: Request, res: Response) => {
    if (!handlePersistenceCheck(res)) return;
    const id = Number(req.params.id);
    if (!Number.isFinite(id)) {
      res.status(400).json({ error: 'Invalid grocery ID.' });
      return;
    }
    db.prepare(`DELETE FROM groceries WHERE id = ?`).run(id);
    invalidateWorkspaceContextCache();
    invalidateWorkspaceSnapshotCache();
    res.json(listGroceries());
  });

  // --- Money Lent ---
  app.get('/api/money-lent', (_req: Request, res: Response) => {
    res.json(listMoneyLent());
  });

  app.post('/api/money-lent', (req: Request, res: Response) => {
    if (!handlePersistenceCheck(res)) return;
    const { person, amount, currency, date, note } = req.body as {
      person?: string;
      amount?: number;
      currency?: string;
      date?: string;
      note?: string;
    };
    if (!person?.trim() || typeof amount !== 'number' || !Number.isFinite(amount) || amount <= 0) {
      res.status(400).json({ error: 'Recipient name and positive amount are required.' });
      return;
    }
    const now = new Date().toISOString();
    const cur = (currency || getProfile().currency || 'INR').toUpperCase();
    const info = db
      .prepare(
        `INSERT INTO money_lent (person, amount, currency, date, status, note, created_at, updated_at)
         VALUES (?, ?, ?, ?, 'pending', ?, ?, ?)`
      )
      .run(person.trim(), amount, cur, date?.trim() || now.slice(0, 10), note?.trim() || '', now, now);
    const id = Number(info.lastInsertRowid);
    const verified = db.prepare(`SELECT id FROM money_lent WHERE id = ?`).get(id) as
      | { id: number }
      | undefined;
    if (!verified) {
      res.status(500).json({ error: 'Money lent record could not be verified in database after save.' });
      return;
    }
    db.prepare(
      `INSERT INTO activity_log (source, action_type, target_section, target_id, summary, created_at)
       VALUES ('text', 'money_lent_add', 'money_lent', ?, ?, ?)`
    ).run(id, `${person.trim()} (${cur} ${amount.toFixed(2)})`, now);
    invalidateWorkspaceContextCache();
    invalidateWorkspaceSnapshotCache();
    res.status(201).json(listMoneyLent());
  });

  app.patch('/api/money-lent/:id', (req: Request, res: Response) => {
    if (!handlePersistenceCheck(res)) return;
    const id = Number(req.params.id);
    if (!Number.isFinite(id)) {
      res.status(400).json({ error: 'Invalid record ID.' });
      return;
    }
    const { status, person, amount, date } = req.body as {
      status?: 'pending' | 'repaid';
      person?: string;
      amount?: number;
      date?: string;
    };
    const now = new Date().toISOString();
    if (status === 'pending' || status === 'repaid') {
      db.prepare(`UPDATE money_lent SET status = ?, repaid_at = ?, updated_at = ? WHERE id = ?`).run(
        status,
        status === 'repaid' ? now : null,
        now,
        id
      );
      invalidateWorkspaceContextCache();
      invalidateWorkspaceSnapshotCache();
    }
    if (person !== undefined || amount !== undefined || date !== undefined) {
      updateExistingActionRecord({
        targetSection: 'money_lent',
        recordId: id,
        updates: { person, amount, date },
      });
    }
    res.json(listMoneyLent());
  });

  app.delete('/api/money-lent/:id', (req: Request, res: Response) => {
    if (!handlePersistenceCheck(res)) return;
    const id = Number(req.params.id);
    if (!Number.isFinite(id)) {
      res.status(400).json({ error: 'Invalid record ID.' });
      return;
    }
    db.prepare(`DELETE FROM money_lent WHERE id = ?`).run(id);
    invalidateWorkspaceContextCache();
    invalidateWorkspaceSnapshotCache();
    res.json(listMoneyLent());
  });

  // --- Thoughts ---
  app.get('/api/thoughts', (_req: Request, res: Response) => {
    res.json(listThoughts());
  });

  app.post('/api/thoughts', (req: Request, res: Response) => {
    if (!handlePersistenceCheck(res)) return;
    const { content, topic } = req.body as { content?: string; topic?: string };
    if (!content?.trim()) {
      res.status(400).json({ error: 'Thought content is required.' });
      return;
    }
    const now = new Date().toISOString();
    const info = db
      .prepare(`INSERT INTO thoughts (content, topic, created_at, updated_at) VALUES (?, ?, ?, ?)`)
      .run(content.trim(), topic?.trim() || 'General', now, now);
    const id = Number(info.lastInsertRowid);
    const verified = db.prepare(`SELECT id FROM thoughts WHERE id = ?`).get(id) as
      | { id: number }
      | undefined;
    if (!verified) {
      res.status(500).json({ error: 'Thought could not be verified in database after save.' });
      return;
    }
    db.prepare(
      `INSERT INTO activity_log (source, action_type, target_section, target_id, summary, created_at)
       VALUES ('text', 'thought_add', 'thoughts', ?, ?, ?)`
    ).run(id, content.trim(), now);
    invalidateWorkspaceContextCache();
    invalidateWorkspaceSnapshotCache();
    res.status(201).json(listThoughts());
  });

  app.patch('/api/thoughts/:id', (req: Request, res: Response) => {
    if (!handlePersistenceCheck(res)) return;
    const id = Number(req.params.id);
    if (!Number.isFinite(id)) {
      res.status(400).json({ error: 'Invalid thought ID.' });
      return;
    }
    try {
      updateExistingActionRecord({
        targetSection: 'thoughts',
        recordId: id,
        updates: req.body as Parameters<typeof updateExistingActionRecord>[0]['updates'],
      });
      res.json(listThoughts());
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : 'Thought not found.';
      res.status(404).json({ error: message });
    }
  });

  app.delete('/api/thoughts/:id', (req: Request, res: Response) => {
    if (!handlePersistenceCheck(res)) return;
    const id = Number(req.params.id);
    if (!Number.isFinite(id)) {
      res.status(400).json({ error: 'Invalid thought ID.' });
      return;
    }
    db.prepare(`DELETE FROM thoughts WHERE id = ?`).run(id);
    invalidateWorkspaceContextCache();
    invalidateWorkspaceSnapshotCache();
    res.json(listThoughts());
  });

  // --- Inbox (Real Notifications & Scheduled Alerts) ---
  app.get('/api/inbox', (_req: Request, res: Response) => {
    res.json(listInboxEvents());
  });

  app.patch('/api/inbox/:id/read', (req: Request, res: Response) => {
    const id = Number(req.params.id);
    if (!Number.isFinite(id)) {
      res.status(400).json({ error: 'Invalid inbox item ID.' });
      return;
    }
    res.json(markInboxEventRead(id));
  });

  app.post('/api/inbox/read-all', (_req: Request, res: Response) => {
    res.json(markAllInboxEventsRead());
  });

  // --- Activity Log ---
  app.get('/api/activity', (req: Request, res: Response) => {
    const source = typeof req.query.source === 'string' ? req.query.source : undefined;
    res.json(listActivity(source));
  });

  // --- Notifications & Web Push ---
  app.get('/api/notifications/status', (_req: Request, res: Response) => {
    res.json(getNotificationStatus());
  });

  app.post('/api/notifications/subscribe', (req: Request, res: Response) => {
    const sub = req.body as { endpoint?: string; keys?: { p256dh?: string; auth?: string } };
    if (!sub?.endpoint || !sub?.keys?.p256dh || !sub?.keys?.auth) {
      res.status(400).json({ error: 'Invalid push subscription payload.' });
      return;
    }
    res.json(
      savePushSubscription({
        endpoint: sub.endpoint,
        keys: { p256dh: sub.keys.p256dh, auth: sub.keys.auth },
      })
    );
  });

  app.post('/api/notifications/unsubscribe', (req: Request, res: Response) => {
    const { endpoint } = req.body as { endpoint?: string };
    if (endpoint) removePushSubscription(endpoint);
    res.json({ ok: true });
  });

  app.get('/api/notifications/due', async (_req: Request, res: Response) => {
    const newlyDue = await processDueReminders();
    const pendingAlerts = getPendingBrowserAlerts();
    const mergedMap = new Map<number, (typeof newlyDue)[number]>();
    for (const r of [...newlyDue, ...pendingAlerts]) {
      mergedMap.set(r.id, r);
    }
    res.json({ dueReminders: [...mergedMap.values()] });
  });

  app.post('/api/notifications/ack', (req: Request, res: Response) => {
    const { reminderId, delivered, error } = req.body as {
      reminderId?: number;
      delivered?: boolean;
      error?: string;
    };
    if (!Number.isFinite(Number(reminderId))) {
      res.status(400).json({ error: 'Invalid reminderId.' });
      return;
    }
    markBrowserNotificationDelivered(Number(reminderId), Boolean(delivered), error);
    res.json({ ok: true });
  });

  app.post('/api/notifications/test', async (req: Request, res: Response) => {
    try {
      const { endpoint } = (req.body || {}) as { endpoint?: string };
      const result = await sendTestPushNotification(
        typeof endpoint === 'string' && endpoint.trim() ? endpoint.trim() : undefined
      );
      if (!result.ok) {
        const firstErr = result.results.find((r) => r.error)?.error || 'Push delivery failed.';
        res.status(502).json({ error: firstErr, ...result });
        return;
      }
      res.json(result);
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : 'Unable to send test notification.';
      const status = /No active browser push subscription/i.test(message) ? 400 : 500;
      res.status(status).json({ error: message });
    }
  });

  // --- Official WhatsApp Cloud API ---
  app.get('/api/whatsapp/status', (_req: Request, res: Response) => {
    res.json(getWhatsAppStatus());
  });

  app.get('/api/whatsapp/webhook', (req: Request, res: Response) => {
    const mode = typeof req.query['hub.mode'] === 'string' ? req.query['hub.mode'] : undefined;
    const token =
      typeof req.query['hub.verify_token'] === 'string' ? req.query['hub.verify_token'] : undefined;
    const challenge =
      typeof req.query['hub.challenge'] === 'string' ? req.query['hub.challenge'] : undefined;

    const verification = verifyWebhookChallenge({ mode, token, challenge });
    res.status(verification.status).send(verification.body);
  });

  app.post('/api/whatsapp/webhook', async (req: Request, res: Response) => {
    const sig = req.header('x-hub-signature-256');
    const rawBody = (req as RequestWithRawBody).rawBody;
    if (!verifyWebhookSignature(rawBody, sig)) {
      res.status(401).json({ error: 'Invalid WhatsApp webhook signature.' });
      return;
    }
    await handleIncomingWhatsAppPayload(req.body);
    res.status(200).json({ status: 'received' });
  });

  // --- ElevenLabs Conversational AI ---
  app.get('/api/elevenlabs/status', (_req: Request, res: Response) => {
    res.type('application/json');
    try {
      res.json(getElevenLabsStatus());
    } catch (err: unknown) {
      const message =
        err instanceof Error ? err.message : 'Unable to check ElevenLabs status.';
      res.status(500).json({ error: message });
    }
  });

  app.post('/api/elevenlabs/session', async (req: Request, res: Response) => {
    res.type('application/json');
    try {
      const forceRefresh = Boolean((req.body as { forceRefresh?: boolean } | undefined)?.forceRefresh);
      const session = await createElevenLabsSignedSession({ forceRefresh });
      res.json(session);
    } catch (err: unknown) {
      if (err instanceof ElevenLabsConfigError) {
        res.status(err.statusCode).json({
          error: err.message,
          missingFields: err.missingFields,
        });
        return;
      }
      const message =
        err instanceof Error ? err.message : 'Unable to start ElevenLabs session.';
      res.status(500).json({ error: message });
    }
  });

  app.post('/api/elevenlabs/tool', async (req: Request, res: Response) => {
    res.type('application/json');
    try {
      const body = (req.body || {}) as {
        toolName?: string;
        tool_name?: string;
        arguments?: Record<string, unknown>;
        parameters?: Record<string, unknown>;
        transcript?: string;
        text?: string;
        command?: string;
        utterance?: string;
        query?: string;
        conversationId?: number | string | null;
        conversation_id?: number | string | null;
        language?: AppLanguage;
        timezone?: string;
        timezoneOffsetMinutes?: number;
        idempotencyKey?: string;
      };

      const language = body.language;
      if (language && !VALID_LANGUAGES.includes(language)) {
        res.status(400).json({ error: 'Unsupported language.' });
        return;
      }

      const rawConvId = body.conversationId ?? body.conversation_id;
      const conversationId =
        typeof rawConvId === 'number' && Number.isFinite(rawConvId)
          ? rawConvId
          : typeof rawConvId === 'string' && /^\d+$/.test(rawConvId.trim())
          ? Number(rawConvId.trim())
          : null;

      const result = await executeElevenLabsToolCommand({
        toolName: body.toolName || body.tool_name,
        arguments: body.arguments || body.parameters || (req.body as Record<string, unknown>),
        transcript: body.transcript || body.text || body.command || body.utterance || body.query,
        conversationId,
        language,
        timezone: body.timezone?.trim() || getProfile().timezone || 'Asia/Kolkata',
        timezoneOffsetMinutes:
          typeof body.timezoneOffsetMinutes === 'number' ? body.timezoneOffsetMinutes : undefined,
        idempotencyKey: body.idempotencyKey,
      });

      res.json(result);
    } catch (err: unknown) {
      const message =
        err instanceof Error ? err.message : 'Unable to execute ElevenLabs tool command.';
      res
        .status(isPersistenceConfigError(message) ? 503 : 500)
        .json({ ok: false, error: sanitizeUserFacingText(message) });
    }
  });

  // --- AI Readiness Status (boolean only; secret remains strictly server-side) ---
  app.get('/api/ai/status', (_req: Request, res: Response) => {
    res.json({
      configured: hasConfiguredGeminiApiKey(),
      secretName: 'GEMINI_API_KEY',
      model: getConfiguredIntentModel(),
      documentModel: getConfiguredDocumentModel(),
      recentAttempts: getRecentGeminiAttemptDiagnostics(),
    });
  });

  // --- Durable Background Document & File Jobs ---
  app.get('/api/uploads/config', (_req: Request, res: Response) => {
    const serverlessMaxBytes = Math.min(MAX_ATTACHMENT_BYTES, 4 * 1024 * 1024);
    res.json({
      maxFileSizeBytes: isServerlessRuntime() ? serverlessMaxBytes : MAX_ATTACHMENT_BYTES,
      maxFiles: MAX_ATTACHMENTS_PER_TURN,
      allowedExtensions: ['.pdf', '.jpg', '.jpeg', '.png', '.webp'],
      allowedMimeTypes: ['application/pdf', 'image/jpeg', 'image/png', 'image/webp'],
    });
  });

  app.post('/api/jobs/documents', (req: Request, res: Response) => {
    res.type('application/json');
    const secFetchSite = (req.header('sec-fetch-site') || '').trim().toLowerCase();
    if (secFetchSite === 'cross-site') {
      res.status(403).json({ error: 'Cross-site upload requests are not permitted.' });
      return;
    }

    documentUploadMiddleware.array('files', MAX_ATTACHMENTS_PER_TURN)(req, res, (uploadErr) => {
      if (uploadErr) {
        if (uploadErr instanceof multer.MulterError) {
          if (uploadErr.code === 'LIMIT_FILE_SIZE') {
            const limitMb = Math.round(MAX_ATTACHMENT_BYTES / (1024 * 1024));
            res.status(400).json({ error: `Each uploaded file must be ${limitMb} MB or smaller.` });
            return;
          }
          if (uploadErr.code === 'LIMIT_FILE_COUNT') {
            res.status(400).json({
              error: `Please upload up to ${MAX_ATTACHMENTS_PER_TURN} images or PDFs at a time.`,
            });
            return;
          }
        }
        const msg = uploadErr instanceof Error ? uploadErr.message : 'File upload failed.';
        res.status(400).json({ error: msg });
        return;
      }

      void (async () => {
        try {
          const uploadedFiles = (req.files as Express.Multer.File[] | undefined) || [];
          if (uploadedFiles.length === 0) {
            res.status(400).json({ error: 'Please upload at least one PDF or image file.' });
            return;
          }
          if (isServerlessRuntime()) {
            const totalUploadBytes = uploadedFiles.reduce((acc, f) => acc + (f.buffer?.length || 0), 0);
            if (totalUploadBytes > 4.2 * 1024 * 1024) {
              res.status(413).json({
                error: 'Total upload size exceeds Vercel 4.5 MB request limit. Please upload files under 4 MB.',
              });
              return;
            }
          }
          if (!hasConfiguredGeminiApiKey()) {
            res.status(503).json({
              error:
                'Document understanding is unavailable because GEMINI_API_KEY is missing in Settings > Secrets.',
              code: 'GEMINI_API_KEY_MISSING',
              secretName: 'GEMINI_API_KEY',
            });
            return;
          }

          const body = (req.body || {}) as {
            text?: string;
            source?: 'voice' | 'text';
            conversationId?: string;
            language?: AppLanguage;
            timezone?: string;
            timezoneOffsetMinutes?: string;
            idempotencyKey?: string;
          };

          if (body.language && !VALID_LANGUAGES.includes(body.language)) {
            res.status(400).json({ error: 'Unsupported language.' });
            return;
          }

          const convIdParsed =
            typeof body.conversationId === 'string' && /^\d+$/.test(body.conversationId.trim())
              ? Number(body.conversationId.trim())
              : null;
          const offsetParsed =
            typeof body.timezoneOffsetMinutes === 'string' && /^-?\d+$/.test(body.timezoneOffsetMinutes.trim())
              ? Number(body.timezoneOffsetMinutes.trim())
              : undefined;

          const { job, idempotentHit, inMemoryAttachments } = enqueueDocumentAnalysisJob({
            files: uploadedFiles.map((f) => ({
              originalname: f.originalname,
              mimetype: f.mimetype,
              buffer: f.buffer,
            })),
            promptText: typeof body.text === 'string' ? body.text : undefined,
            source: body.source === 'voice' ? 'voice' : 'text',
            conversationId: convIdParsed,
            language: body.language,
            timezone: typeof body.timezone === 'string' ? body.timezone.trim() : undefined,
            timezoneOffsetMinutes: offsetParsed,
            idempotencyKey: typeof body.idempotencyKey === 'string' ? body.idempotencyKey : undefined,
          });

          if (isServerlessRuntime()) {
            const finishedJob =
              job.status === 'completed' || job.status === 'failed'
                ? job
                : (await processBackgroundJobNow(job.id, inMemoryAttachments)) || job;
            const messages = finishedJob.conversation_id
              ? getConversationMessages(finishedJob.conversation_id)
              : undefined;
            res.status(200).json({
              ok: true,
              idempotentHit,
              job: finishedJob,
              ...(messages ? { messages } : {}),
            });
            return;
          }

          res.status(idempotentHit ? 200 : 202).json({
            ok: true,
            idempotentHit,
            job,
          });
        } catch (err: unknown) {
          const msg = err instanceof Error ? err.message : 'Unable to process uploaded files.';
          res.status(400).json({ error: sanitizeUserFacingText(msg) });
        }
      })();
    });
  });

  app.get('/api/jobs', (req: Request, res: Response) => {
    const activeUserKey = resolveActiveUserKey();
    const rawLimit = typeof req.query.limit === 'string' ? Number(req.query.limit) : 40;
    const jobs = listBackgroundJobs(Number.isFinite(rawLimit) ? rawLimit : 40, activeUserKey);
    res.json({ jobs });
  });

  app.get('/api/jobs/:id', (req: Request, res: Response) => {
    const activeUserKey = resolveActiveUserKey();
    const job = getBackgroundJob(String(req.params.id || '').trim(), activeUserKey);
    if (!job) {
      res.status(404).json({ error: 'Background job not found.' });
      return;
    }
    res.json({ job });
  });

  app.use('/api', (_req: Request, res: Response) => {
    res.status(404).json({ error: 'API endpoint not found.' });
  });

  app.use('/api', (err: unknown, req: Request, res: Response, _next: express.NextFunction) => {
    const rawType = (err as { type?: unknown })?.type;
    const status =
      rawType === 'entity.too.large'
        ? 413
        : typeof (err as { status?: unknown })?.status === 'number'
        ? (err as { status: number }).status
        : 500;
    const message =
      status === 413
        ? 'Uploaded payload is too large. Please keep files within the size limit.'
        : err instanceof Error
        ? err.message
        : 'Unexpected server error.';
    console.error(`[SuniO API Error] ${req.method} ${req.originalUrl} (${status}):`, err);
    res.status(status).json({ error: message });
  });

  return app;
  })();

  return appSingletonPromise;
}

async function startServer(): Promise<void> {
  const app = await createApp();

  // --- Vite Dev Middleware / Production Static Serving ---
  const isProd = process.env.NODE_ENV === 'production';
  if (!isProd) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req: Request, res: Response) => {
      const indexFile = path.join(distDir, 'index.html');
      if (fs.existsSync(indexFile)) {
        res.sendFile(indexFile);
      } else {
        res.status(404).send('Build output missing. Run npm run build first.');
      }
    });
  }

  const PORT = isProd ? Number(process.env.PORT) || 3000 : 3000;
  const httpServer = http.createServer(app);
  attachWebSocketHandlers(httpServer);

  httpServer.listen(PORT, '0.0.0.0', () => {
    console.log(`SuniO server listening on http://0.0.0.0:${PORT}`);
  });
}

function isDirectServerEntry(): boolean {
  const entryArg = process.argv[1];
  if (!entryArg) return false;
  try {
    const currentPath = fs.realpathSync(fileURLToPath(import.meta.url));
    const entryPath = fs.realpathSync(path.resolve(entryArg));
    return currentPath === entryPath;
  } catch {
    return path.resolve(entryArg) === path.resolve(fileURLToPath(import.meta.url));
  }
}

if (!isServerlessRuntime() && isDirectServerEntry()) {
  void startServer();
}
