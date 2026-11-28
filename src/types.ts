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
  updated_at: string;
}

export interface Conversation {
  id: number;
  title: string;
  language: AppLanguage;
  created_at: string;
  updated_at: string;
  message_count?: number;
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
    title?: string;
    due_at?: string;
    quantity?: string;
    person?: string;
    content?: string;
    topic?: string;
  };
}

export interface ProcessTraceStep {
  content: string;
  status: 'pending' | 'in_progress' | 'completed';
}

export type MessageFeedback = 'like' | 'dislike' | null;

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
  currency: string;
  category: string;
  date: string;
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
  related_section: ActionTargetSection | null;
  related_id: number | null;
  delivery_status: string;
  is_read: number;
  created_at: string;
  read_at: string | null;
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

export interface ProcessCommandResponse {
  conversationId: number;
  userMessageId: number;
  assistantMessageId: number;
  transcript: string;
  replyText: string;
  needsClarification: boolean;
  clarificationQuestion: string | null;
  actions: ExecutedActionRecord[];
  processSteps: ProcessTraceStep[];
  reasoning?: string | null;
  thinkingMs?: number | null;
}
