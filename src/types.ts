export type AppLanguage =
  | 'English'
  | 'Hindi'
  | 'Hinglish'
  | 'Bengali'
  | 'Telugu'
  | 'Kannada';

export const APP_LANGUAGES: AppLanguage[] = [
  'English',
  'Hindi',
  'Hinglish',
  'Bengali',
  'Telugu',
  'Kannada',
];

export type WorkspaceSection =
  | 'home'
  | 'conversation'
  | 'expenses'
  | 'reminders'
  | 'grocery'
  | 'money_lent'
  | 'thoughts'
  | 'inbox'
  | 'settings';

export type ActionSource = 'voice' | 'text' | 'whatsapp';

export type ActionTargetSection =
  | 'expenses'
  | 'reminders'
  | 'grocery'
  | 'money_lent'
  | 'thoughts';

export interface UserProfile {
  id: number;
  name: string;
  language: AppLanguage;
  currency: string;
  timezone?: string;
  updated_at: string;
}

export type VoiceMode = 'command' | 'live';

export type LiveTalkStatus =
  | 'disconnected'
  | 'connecting'
  | 'listening'
  | 'speaking'
  | 'muted';

export interface LiveTalkMessage {
  id: string;
  role: 'user' | 'assistant';
  text: string;
  actions?: ExecutedActionRecord[];
  reviewItems?: ReviewActionDraft[];
  reviewStatus?: PendingReviewStatus | null;
  assistantMessageId?: number;
  createdAt: string;
}

export interface Conversation {
  id: number;
  title: string;
  language: AppLanguage;
  created_at: string;
  updated_at: string;
  message_count?: number;
  matched_snippet?: string | null;
}

export interface ExecutedActionRecord {
  id: string;
  actionType:
    | 'expense_add'
    | 'expense_update'
    | 'expense_delete'
    | 'reminder_add'
    | 'reminder_complete'
    | 'reminder_update'
    | 'reminder_delete'
    | 'grocery_add'
    | 'grocery_remove'
    | 'grocery_complete'
    | 'grocery_update'
    | 'money_lent_add'
    | 'money_lent_repaid'
    | 'money_lent_update'
    | 'money_lent_delete'
    | 'thought_add'
    | 'thought_update'
    | 'thought_delete';
  targetSection: ActionTargetSection;
  recordId: number;
  summary: string;
  editableFields: {
    item?: string;
    amount?: number;
    currency?: string;
    category?: string;
    date?: string;
    unitQuantity?: number | null;
    unit?: string | null;
    unitPrice?: number | null;
    priceMode?: 'unit' | 'total' | 'ambiguous' | 'missing' | null;
    title?: string;
    due_at?: string;
    quantity?: string;
    needed_date?: string;
    person?: string;
    content?: string;
    topic?: string;
    is_all_day?: boolean;
  };
}

export interface ProcessTraceStep {
  content: string;
  status: 'pending' | 'in_progress' | 'completed';
}

export type MessageFeedback = 'like' | 'dislike' | null;

export type DocumentProcessingStatus = 'completed' | 'needs_review' | 'failed' | 'discarded';

export type PendingReviewStatus = 'pending' | 'confirmed' | 'discarded';

export interface ReviewActionDraft {
  id: string;
  actionType: ExecutedActionRecord['actionType'];
  targetSection: ActionTargetSection;
  label: string;
  targetId?: number | null;
  matchQuery?: string | null;
  amount?: number | null;
  currency?: string | null;
  quantity?: string | null;
  unitQuantity?: number | null;
  unit?: string | null;
  unitPrice?: number | null;
  priceMode?: 'unit' | 'total' | 'ambiguous' | 'missing' | null;
  candidateAmount?: number | null;
  category?: string | null;
  date?: string | null;
  dueAt?: string | null;
  isAllDay?: boolean;
  person?: string | null;
  content?: string | null;
  topic?: string | null;
  confidence: number;
  reason?: string | null;
  needsClarification?: boolean;
  missingFields?: string[];
}

export interface PendingConfirmResultItem {
  draftId: string;
  status: 'saved' | 'failed';
  targetSection: ActionTargetSection;
  label: string;
  summary: string;
  error?: string;
  action?: ExecutedActionRecord;
}

export interface ConversationMessage {
  id: number;
  conversation_id: number;
  role: 'user' | 'assistant';
  source: ActionSource;
  raw_text: string;
  transcript_language: AppLanguage;
  needs_clarification: boolean;
  clarification_question: string | null;
  actions: ExecutedActionRecord[];
  review_items?: ReviewActionDraft[];
  review_status?: PendingReviewStatus | null;
  confirm_results?: PendingConfirmResultItem[];
  document_status?: DocumentProcessingStatus | null;
  trace_steps?: ProcessTraceStep[];
  reasoning?: string | null;
  thinking_ms?: number | null;
  feedback?: MessageFeedback;
  created_at: string;
}

export interface ExpenseRecord {
  id: number;
  conversation_id: number | null;
  message_id: number | null;
  item: string;
  amount: number;
  amount_paise?: number | null;
  quantity?: number | null;
  unit?: string;
  unit_price?: number | null;
  unit_price_paise?: number | null;
  price_mode?: 'unit' | 'total' | string;
  currency: string;
  category: string;
  date: string;
  expense_time?: string;
  notes: string;
  created_at: string;
  updated_at: string;
}

export interface ReminderRecord {
  id: number;
  conversation_id: number | null;
  message_id: number | null;
  title: string;
  due_at: string;
  timezone?: string;
  timezone_offset_minutes?: number;
  status: 'upcoming' | 'completed';
  is_all_day?: number | boolean;
  notified_at: string | null;
  source: ActionSource;
  created_at: string;
  updated_at: string;
}

export interface GroceryRecord {
  id: number;
  conversation_id: number | null;
  message_id: number | null;
  item: string;
  quantity: string;
  needed_date?: string | null;
  category?: string;
  completed: number;
  created_at: string;
  updated_at: string;
}

export interface MoneyLentRecord {
  id: number;
  conversation_id: number | null;
  message_id: number | null;
  person: string;
  amount: number;
  currency: string;
  date: string;
  status: 'pending' | 'repaid';
  repaid_at: string | null;
  note: string;
  created_at: string;
  updated_at: string;
}

export interface ThoughtRecord {
  id: number;
  conversation_id: number | null;
  message_id: number | null;
  content: string;
  topic: string;
  created_at: string;
  updated_at: string;
}

export interface InboxEventRecord {
  id: number;
  event_type: 'reminder_scheduled' | 'reminder_alert' | 'system_notice';
  title: string;
  message: string;
  category: string;
  related_section: ActionTargetSection | 'conversation' | null;
  related_id: number | null;
  delivery_status: string;
  is_read: number;
  created_at: string;
  read_at: string | null;
}

export type BackgroundJobStatus =
  | 'queued'
  | 'uploading'
  | 'reading'
  | 'understanding'
  | 'processing'
  | 'completed'
  | 'failed';

export interface BackgroundJobFileMeta {
  name: string;
  mimeType: 'image/jpeg' | 'image/png' | 'image/webp' | 'application/pdf';
  sizeBytes: number;
  sha256: string;
  diskPath?: string;
}

export interface BackgroundJobRecord {
  id: string;
  idempotency_key: string;
  job_type: 'document_analysis';
  status: BackgroundJobStatus;
  stage_label: string;
  progress: number;
  user_key: string;
  conversation_id: number | null;
  user_message_id: number | null;
  assistant_message_id: number | null;
  source: ActionSource;
  language: AppLanguage;
  timezone: string;
  timezone_offset_minutes: number;
  prompt_text: string;
  files: BackgroundJobFileMeta[];
  result_summary: string;
  document_status: DocumentProcessingStatus | null;
  pending_count: number;
  error: string | null;
  created_at: string;
  updated_at: string;
  started_at: string | null;
  completed_at: string | null;
}

export interface ActivityRecord {
  id: number;
  source: ActionSource;
  action_type: string;
  target_section: ActionTargetSection;
  target_id: number;
  summary: string;
  created_at: string;
}

export interface NotificationStatusInfo {
  vapidConfigured: boolean;
  vapidPublicKey: string | null;
  subscriptionCount: number;
  recentDeliveries: Array<{
    id: number;
    reminder_id: number;
    scheduled_for: string;
    delivered_at: string | null;
    status: string;
    error: string | null;
  }>;
}

export interface TestPushNotificationResult {
  ok: boolean;
  deliveredCount: number;
  totalSubscriptions: number;
  results: Array<{
    endpointHost: string;
    statusCode: number | null;
    delivered: boolean;
    error: string | null;
  }>;
}

export interface WhatsAppStatusInfo {
  configured: boolean;
  missingFields: string[];
  verifyTokenConfigured: boolean;
  appSecretConfigured: boolean;
  webhookPath: string;
  recentEvents: Array<{
    id: number;
    wa_message_id: string | null;
    from_number: string | null;
    message_type: string;
    raw_content: string;
    status: string;
    error: string | null;
    created_at: string;
  }>;
}

export interface ElevenLabsStatusInfo {
  configured: boolean;
  apiKeyConfigured: boolean;
  agentIdConfigured: boolean;
  voiceIdConfigured?: boolean;
  voiceId: string;
  missingFields: string[];
  cacheReady?: boolean;
  cacheHits?: number;
  cacheMisses?: number;
}

export interface ElevenLabsSessionInfo {
  signedUrl: string;
  conversationToken?: string;
  voiceId: string;
  expiresInSeconds: number;
  cacheHit?: boolean;
}

export interface WorkspaceUpdates {
  expenses?: { items: ExpenseRecord[]; total: number; byCategory: Record<string, number> };
  reminders?: ReminderRecord[];
  groceries?: GroceryRecord[];
  moneyLent?: { items: MoneyLentRecord[]; pendingTotal: number; repaidTotal: number };
  thoughts?: ThoughtRecord[];
}

export interface ElevenLabsToolResponse {
  ok: boolean;
  conversationId: number;
  userMessageId?: number;
  assistantMessageId: number;
  transcript: string;
  replyText: string;
  speechResponse: string;
  needsClarification: boolean;
  clarificationQuestion: string | null;
  actions: ExecutedActionRecord[];
  reviewItems?: ReviewActionDraft[];
  reviewStatus?: PendingReviewStatus | null;
  v2Actions?: ProcessCommandResponse['v2Actions'];
  data?: Record<string, unknown>;
  workspaceUpdates?: WorkspaceUpdates;
  timings?: ProcessCommandResponse['timings'];
}

export interface ElevenLabsMessageItem {
  id: string;
  role: 'user' | 'agent';
  text: string;
  createdAt: string;
  actions?: ExecutedActionRecord[];
  reviewItems?: ReviewActionDraft[];
  reviewStatus?: PendingReviewStatus | null;
  confirmResults?: PendingConfirmResultItem[];
  needsClarification?: boolean;
  clarificationQuestion?: string | null;
  processing?: boolean;
  assistantMessageId?: number;
  conversationId?: number;
}

export interface ProcessCommandResponse {
  conversationId: number;
  userMessageId: number;
  assistantMessageId: number;
  transcript: string;
  replyText: string;
  needsClarification: boolean;
  clarificationQuestion: string | null;
  actions: ExecutedActionRecord[];
  reviewStatus?: PendingReviewStatus | null;
  workspaceUpdates?: WorkspaceUpdates;
  v2Actions?: Array<{
    intent: string;
    entities: {
      item_name?: string | null;
      canonical_item?: string | null;
      amount_paise?: number | null;
      unit_price_paise?: number | null;
      price_mode?: 'unit' | 'total' | 'ambiguous' | 'missing' | null;
      currency?: string | null;
      category?: string | null;
      quantity?: number | null;
      unit?: string | null;
      needed_on_local_date?: string | null;
      title?: string | null;
      due_at_local?: string | null;
      relative_minutes?: number | null;
      person?: string | null;
      content?: string | null;
      expression?: string | null;
      target_record_id?: string | null;
      correction_of_action_index?: number | null;
    };
    source_span: string;
    confidence: number;
    needs_clarification: boolean;
    clarification_question?: string | null;
  }>;
  processSteps: ProcessTraceStep[];
  reasoning?: string | null;
  thinkingMs?: number | null;
  timings?: {
    transcriptionMs: number;
    intentParsingMs: number;
    actionPersistenceMs: number;
    totalMs: number;
    cacheHits?: {
      conversationContext: boolean;
      workspaceSnapshot: boolean;
      geminiContext: boolean;
      learningMemoryHits: number;
    };
  };
  documentStatus?: DocumentProcessingStatus;
  reviewItems?: ReviewActionDraft[];
  duplicateDocument?: boolean;
  structuredActions?: Array<{
    action_id: string;
    action_type: string;
    destination: string | null;
    item_name: string | null;
    title: string | null;
    amount: number | null;
    unit_price?: number | null;
    price_mode?: 'unit' | 'total' | 'ambiguous' | 'missing' | null;
    currency: string | null;
    quantity: number | null;
    unit: string | null;
    person_name: string | null;
    scheduled_at: string | null;
    is_all_day?: boolean | null;
    timezone: string | null;
    original_text: string;
    confidence: number;
    missing_fields: string[];
    correction_reference: string | null;
  }>;
}

export interface LearningMemoryEntry {
  id: number;
  user_key: string;
  original_phrase: string;
  normalized_phrase: string;
  normalized_meaning: string;
  detected_intent: string;
  extracted_entities: Record<string, unknown>;
  user_shorthand: string;
  language_preference: AppLanguage;
  confirmed_action: string;
  target_section: string;
  category: string;
  is_user_correction: boolean;
  is_confirmed: boolean;
  confidence_score: number;
  usage_count: number;
  last_used_at: string;
  created_at: string;
  updated_at: string;
}

export interface AssistantAttachmentInput {
  name: string;
  mimeType: string;
  dataBase64: string;
  size?: number;
}

