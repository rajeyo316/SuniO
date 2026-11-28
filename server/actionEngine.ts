import { GoogleGenAI, ThinkingLevel, Type } from '@google/genai';
import { db, getProfile, pruneOldIdempotencyKeys } from './db.ts';
import {
  getV2MultiActionExamples,
  getV2ParserSystemPrompt,
  initKnowledgeBase,
  retrieveKnowledgeContext,
  type RetrievedKnowledgeContext,
} from './knowledgeBase.ts';
import { scheduleReminderNotification } from './notifications.ts';
import {
  formatPaiseAmount,
  parseLiveUtteranceDeterministically,
} from '../src/lib/liveCalculator.ts';
import {
  convertV2ActionsToOperations,
  mapV2CategoryToUiCategory,
  normalizeV2Category,
  parseSmartReminderTime,
  parseUtteranceV2Deterministically,
  resolveTimezoneContext,
  type AreyoV2Action,
  type AreyoV2Intent,
  type AreyoV2ParserOutput,
  type DeterministicOperation,
  type RecentConversationActionHint,
} from './deterministicParser.ts';
import type {
  ActionSource,
  ActionTargetSection,
  AppLanguage,
  ExecutedActionRecord,
  ProcessCommandResponse,
  ProcessTraceStep,
} from '../src/types.ts';

interface CachedContextTurn {
  role: string;
  raw_text: string;
  actions_json: string;
}

const MAX_CACHED_CONVS = 50;
const MAX_CONTEXT_TURNS = 6;
const conversationContextCache = new Map<number, CachedContextTurn[]>();

export function invalidateConversationContextCache(conversationId?: number): void {
  if (typeof conversationId === 'number') {
    conversationContextCache.delete(conversationId);
  } else {
    conversationContextCache.clear();
  }
}

function formatRecentContextTurns(turns: CachedContextTurn[]): string {
  return turns
    .map((m) => {
      const actNote =
        m.actions_json && m.actions_json !== '[]' ? ` [actions: ${m.actions_json}]` : '';
      return `${m.role}: ${m.raw_text}${actNote}`;
    })
    .join('\n');
}

function getRecentConversationContext(conversationId: number): {
  contextText: string;
  cacheHit: boolean;
} {
  const cached = conversationContextCache.get(conversationId);
  if (cached) {
    // Refresh LRU order
    conversationContextCache.delete(conversationId);
    conversationContextCache.set(conversationId, cached);
    return { contextText: formatRecentContextTurns(cached), cacheHit: true };
  }

  const prevMsgs = db
    .prepare(
      `SELECT role, raw_text, actions_json FROM messages WHERE conversation_id = ? ORDER BY id DESC LIMIT ?`
    )
    .all(conversationId, MAX_CONTEXT_TURNS) as CachedContextTurn[];

  const chronological = prevMsgs.reverse();
  if (conversationContextCache.size >= MAX_CACHED_CONVS) {
    const oldestKey = conversationContextCache.keys().next().value;
    if (oldestKey !== undefined) conversationContextCache.delete(oldestKey);
  }
  conversationContextCache.set(conversationId, chronological);
  return { contextText: formatRecentContextTurns(chronological), cacheHit: false };
}

function appendConversationContextCache(
  conversationId: number,
  turns: CachedContextTurn[]
): void {
  const existing = conversationContextCache.get(conversationId) || [];
  const merged = [...existing, ...turns].slice(-MAX_CONTEXT_TURNS);
  conversationContextCache.delete(conversationId);
  conversationContextCache.set(conversationId, merged);
}

// Deterministic FX table (USD pivot) for instant offline currency conversions
const FX_RATES_FROM_USD: Record<string, number> = {
  USD: 1,
  INR: 84.5,
  EUR: 0.92,
  GBP: 0.79,
  AED: 3.6725,
  SGD: 1.34,
  CAD: 1.4,
  AUD: 1.54,
  JPY: 154.0,
};

const CURRENCY_TOKEN_MAP: Record<string, string> = {
  inr: 'INR',
  rs: 'INR',
  rupee: 'INR',
  rupees: 'INR',
  rupaye: 'INR',
  '₹': 'INR',
  usd: 'USD',
  dollar: 'USD',
  dollars: 'USD',
  $: 'USD',
  eur: 'EUR',
  euro: 'EUR',
  euros: 'EUR',
  '€': 'EUR',
  gbp: 'GBP',
  pound: 'GBP',
  pounds: 'GBP',
  '£': 'GBP',
  aed: 'AED',
  dirham: 'AED',
  dirhams: 'AED',
  sgd: 'SGD',
  cad: 'CAD',
  aud: 'AUD',
  jpy: 'JPY',
  yen: 'JPY',
};

export function convertCurrencyDeterministically(
  amount: number,
  fromCode: string,
  toCode: string
): { amount: number; converted: number; from: string; to: string } | null {
  if (!Number.isFinite(amount) || amount <= 0) return null;
  const from = fromCode.toUpperCase();
  const to = toCode.toUpperCase();
  const fromRate = FX_RATES_FROM_USD[from];
  const toRate = FX_RATES_FROM_USD[to];
  if (!fromRate || !toRate) return null;
  const usdValue = amount / fromRate;
  const converted = Math.round(usdValue * toRate * 100) / 100;
  return { amount, converted, from, to };
}

export function validateAndNormalizeDate(
  dateStr: string | undefined,
  fallbackYmd: string
): string {
  const raw = dateStr?.trim();
  if (!raw || !/^\d{4}-\d{2}-\d{2}$/.test(raw)) return fallbackYmd;
  const [y, m, d] = raw.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (
    dt.getUTCFullYear() !== y ||
    dt.getUTCMonth() + 1 !== m ||
    dt.getUTCDate() !== d
  ) {
    return fallbackYmd;
  }
  return raw;
}

export function validateAndNormalizeDueAt(
  dueStr: string | undefined,
  fallbackIso: string
): string {
  const raw = dueStr?.trim();
  if (!raw) return fallbackIso;
  const parsed = Date.parse(raw);
  if (Number.isNaN(parsed)) return fallbackIso;
  return new Date(parsed).toISOString();
}

function getAiClient(): GoogleGenAI {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    throw new Error(
      'Cloud AI and audio transcription require GEMINI_API_KEY. Add GEMINI_API_KEY in AI Studio Settings > Secrets, then reload.'
    );
  }
  return new GoogleGenAI({
    apiKey,
    apiVersion: 'v1beta',
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
}

type ParsedOperation = DeterministicOperation;

interface GeminiParsedPayload {
  transcript: string;
  reasoning: string;
  needsClarification: boolean;
  clarificationQuestion: string;
  replyText: string;
  conversationTitle: string;
  operations: ParsedOperation[];
  v2Output: AreyoV2ParserOutput;
}

const VALID_V2_INTENTS = new Set<AreyoV2Intent>([
  'record_expense',
  'create_reminder',
  'add_grocery_item',
  'remove_grocery_item',
  'complete_grocery_item',
  'lend_money',
  'record_repayment',
  'save_thought',
  'calculate',
  'query_expenses',
  'query_reminders',
  'query_grocery',
  'query_lent_money',
  'update_expense',
  'delete_expense',
  'complete_reminder',
  'undo_last_action',
  'general_chat',
  'unknown_or_clarify',
]);

const AREYO_V2_GEMINI_SCHEMA = {
  type: Type.OBJECT,
  properties: {
    transcript: {
      type: Type.STRING,
      description:
        'Clean verbatim transcript of the user input in the selected language script while preserving numbers, dates, and names.',
    },
    reasoning: {
      type: Type.STRING,
      description:
        'Concise 1-sentence explanation of segmented actions or calculation performed. Never mention AI or model names.',
    },
    replyText: {
      type: Type.STRING,
      description:
        'Helpful, concise conversational reply in the selected language script. Zero emojis.',
    },
    conversationTitle: {
      type: Type.STRING,
      description: 'Short 2-5 word summary title for this conversation.',
    },
    actions: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        properties: {
          intent: {
            type: Type.STRING,
            enum: [
              'record_expense',
              'create_reminder',
              'add_grocery_item',
              'remove_grocery_item',
              'complete_grocery_item',
              'lend_money',
              'record_repayment',
              'save_thought',
              'calculate',
              'query_expenses',
              'query_reminders',
              'query_grocery',
              'query_lent_money',
              'update_expense',
              'delete_expense',
              'complete_reminder',
              'undo_last_action',
              'general_chat',
              'unknown_or_clarify',
            ],
          },
          entities: {
            type: Type.OBJECT,
            properties: {
              item_name: { type: Type.STRING, nullable: true },
              canonical_item: { type: Type.STRING, nullable: true },
              amount_paise: { type: Type.INTEGER, nullable: true },
              currency: { type: Type.STRING, nullable: true },
              category: {
                type: Type.STRING,
                enum: [
                  'Groceries',
                  'Food',
                  'Shopping',
                  'Travel',
                  'Bills',
                  'Education',
                  'Health',
                  'Other',
                ],
                nullable: true,
              },
              quantity: { type: Type.NUMBER, nullable: true },
              unit: { type: Type.STRING, nullable: true },
              needed_on_local_date: { type: Type.STRING, nullable: true },
              title: { type: Type.STRING, nullable: true },
              due_at_local: { type: Type.STRING, nullable: true },
              relative_minutes: { type: Type.INTEGER, nullable: true },
              person: { type: Type.STRING, nullable: true },
              content: { type: Type.STRING, nullable: true },
              expression: { type: Type.STRING, nullable: true },
              target_record_id: { type: Type.STRING, nullable: true },
              correction_of_action_index: { type: Type.INTEGER, nullable: true },
            },
          },
          source_span: { type: Type.STRING },
          confidence: { type: Type.NUMBER },
          needs_clarification: { type: Type.BOOLEAN },
          clarification_question: { type: Type.STRING, nullable: true },
        },
        required: ['intent', 'entities', 'source_span', 'confidence', 'needs_clarification'],
      },
    },
    needs_clarification: { type: Type.BOOLEAN },
    clarification_question: { type: Type.STRING, nullable: true },
  },
  required: [
    'transcript',
    'reasoning',
    'replyText',
    'conversationTitle',
    'actions',
    'needs_clarification',
    'clarification_question',
  ],
};

function getLanguageScriptRule(language: AppLanguage): string {
  switch (language) {
    case 'Hindi':
      return 'Write transcript, replyText, clarificationQuestion, and item/title/thought labels in Devanagari script (Hindi). Preserve exact numeric digits, currency, and proper names accurately.';
    case 'Hinglish':
      return 'Write transcript, replyText, and clarificationQuestion in natural Roman-script Hinglish (Hindi-English mix in Latin alphabet).';
    case 'Bengali':
      return 'Write transcript, replyText, clarificationQuestion, and item/title/thought labels in Bengali script (বাংলা). Preserve exact numeric digits and proper names.';
    case 'Telugu':
      return 'Write transcript, replyText, clarificationQuestion, and item/title/thought labels in Telugu script (తెలుగు). Preserve exact numeric digits and proper names.';
    case 'Kannada':
      return 'Write transcript, replyText, clarificationQuestion, and item/title/thought labels in Kannada script (ಕನ್ನಡ). Preserve exact numeric digits and proper names.';
    default:
      return 'Write transcript, replyText, clarificationQuestion, and extracted labels in clear English.';
  }
}

export function buildWorkspaceSnapshot(defaultCurrency: string): string {
  const expenses = db
    .prepare(
      `SELECT id, item, amount, currency, category, date FROM expenses ORDER BY id DESC LIMIT 4`
    )
    .all() as Array<{
    id: number;
    item: string;
    amount: number;
    currency: string;
    category: string;
    date: string;
  }>;
  const expenseTotalRow = db
    .prepare(`SELECT COALESCE(SUM(amount), 0) AS total FROM expenses`)
    .get() as { total: number };

  const reminders = db
    .prepare(
      `SELECT id, title, due_at, status FROM reminders ORDER BY id DESC LIMIT 4`
    )
    .all() as Array<{ id: number; title: string; due_at: string; status: string }>;

  const groceries = db
    .prepare(
      `SELECT id, item, quantity, completed FROM groceries ORDER BY id DESC LIMIT 5`
    )
    .all() as Array<{ id: number; item: string; quantity: string; completed: number }>;

  const moneyLent = db
    .prepare(
      `SELECT id, person, amount, currency, date, status FROM money_lent ORDER BY id DESC LIMIT 4`
    )
    .all() as Array<{
    id: number;
    person: string;
    amount: number;
    currency: string;
    date: string;
    status: string;
  }>;
  const pendingLentRow = db
    .prepare(`SELECT COALESCE(SUM(amount), 0) AS total FROM money_lent WHERE status = 'pending'`)
    .get() as { total: number };

  const thoughts = db
    .prepare(`SELECT id, content, topic FROM thoughts ORDER BY id DESC LIMIT 3`)
    .all() as Array<{ id: number; content: string; topic: string }>;

  const vocabulary = db
    .prepare(
      `SELECT term, canonical_value, target_section, preferred_category FROM user_vocabulary ORDER BY usage_count DESC, updated_at DESC LIMIT 8`
    )
    .all() as Array<{
    term: string;
    canonical_value: string;
    target_section: string;
    preferred_category: string;
  }>;

  const recentCorrections = db
    .prepare(
      `SELECT original_text, corrected_text, target_section FROM user_corrections ORDER BY id DESC LIMIT 4`
    )
    .all() as Array<{ original_text: string; corrected_text: string; target_section: string }>;

  return JSON.stringify({
    expenseTotal: `${defaultCurrency} ${Number(expenseTotalRow?.total || 0).toFixed(2)}`,
    recentExpenses: expenses,
    recentReminders: reminders,
    recentGroceries: groceries,
    pendingLentTotal: `${defaultCurrency} ${Number(pendingLentRow?.total || 0).toFixed(2)}`,
    recentMoneyLent: moneyLent,
    recentThoughts: thoughts,
    vocabulary,
    corrections: recentCorrections,
  });
}

const modelQuotaCooldownUntil = new Map<string, number>();

function isQuotaExceededError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  const status = (err as { status?: number }).status;
  return (
    status === 429 ||
    msg.includes('429') ||
    msg.includes('RESOURCE_EXHAUSTED') ||
    msg.includes('Quota exceeded') ||
    msg.includes('exceeded your current quota')
  );
}

function isModelInCooldown(model: string): boolean {
  const until = modelQuotaCooldownUntil.get(model);
  if (!until) return false;
  if (Date.now() >= until) {
    modelQuotaCooldownUntil.delete(model);
    return false;
  }
  return true;
}

function markModelQuotaCooldown(model: string, err: unknown): void {
  if (isQuotaExceededError(err)) {
    modelQuotaCooldownUntil.set(model, Date.now() + 15 * 60 * 1000);
  }
}

function isTransientAvailabilityError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  const status = (err as { status?: number }).status;
  return (
    status === 503 ||
    status === 429 ||
    msg.includes('503') ||
    msg.includes('429') ||
    msg.includes('UNAVAILABLE') ||
    msg.includes('high demand') ||
    msg.includes('RESOURCE_EXHAUSTED') ||
    msg.includes('Quota exceeded')
  );
}

function formatGeminiError(err: unknown): Error {
  const raw = err instanceof Error ? err.message : 'Unable to reach AI service.';
  if (isQuotaExceededError(err)) {
    return new Error(
      'Free-tier rate limit reached temporarily across backup AI models. Clear commands, math, expenses, reminders, and grocery updates continue to work instantly, or retry in a moment.'
    );
  }
  try {
    const parsed = JSON.parse(raw) as { error?: { code?: number; message?: string; status?: string } };
    if (parsed?.error?.message) {
      return new Error(parsed.error.message);
    }
  } catch {
    // not raw JSON
  }
  if (raw.includes('high demand') || raw.includes('UNAVAILABLE')) {
    return new Error(
      'The AI service is temporarily busy due to high demand. Please try again in a moment.'
    );
  }
  return err instanceof Error ? err : new Error(raw);
}

async function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function withTimeout<T>(promise: Promise<T>, timeoutMs: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error('Request timed out (503 UNAVAILABLE)'));
    }, timeoutMs);
    promise.then(
      (val) => {
        clearTimeout(timer);
        resolve(val);
      },
      (err) => {
        clearTimeout(timer);
        reject(err);
      }
    );
  });
}

const NOISE_ITEM_NAMES = new Set([
  'expense',
  'spent',
  'i spent',
  'paid',
  'i paid',
  'kharch',
  'kharcha',
  'money',
  'amount',
  'total',
]);

function validateAndResolveV2Output(params: {
  rawOutput: {
    actions?: unknown[];
    needs_clarification?: boolean;
    clarification_question?: string | null;
  };
  rawTranscript: string;
  defaultCurrency: string;
  todayYmd: string;
  localTimeHm: string;
  timezoneOffsetMinutes: number;
  nowMs: number;
}): {
  v2Output: AreyoV2ParserOutput;
  operations: ParsedOperation[];
  needsClarification: boolean;
  clarificationQuestion: string;
} {
  const {
    rawOutput,
    rawTranscript,
    defaultCurrency,
    todayYmd,
    localTimeHm,
    timezoneOffsetMinutes,
    nowMs,
  } = params;

  const rawActions = Array.isArray(rawOutput.actions) ? rawOutput.actions : [];
  const normalizedList: AreyoV2Action[] = [];
  const normTranscript = rawTranscript.trim().toLowerCase();

  for (const candidate of rawActions) {
    if (!candidate || typeof candidate !== 'object') continue;
    const c = candidate as Record<string, unknown>;
    const intentStr = String(c.intent || 'unknown_or_clarify') as AreyoV2Intent;
    const intent: AreyoV2Intent = VALID_V2_INTENTS.has(intentStr)
      ? intentStr
      : 'unknown_or_clarify';

    const rawEnt = (c.entities && typeof c.entities === 'object' ? c.entities : {}) as Record<
      string,
      unknown
    >;

    let itemName =
      typeof rawEnt.item_name === 'string' && rawEnt.item_name.trim()
        ? rawEnt.item_name.trim()
        : null;
    if (
      itemName &&
      (NOISE_ITEM_NAMES.has(itemName.toLowerCase()) ||
        (itemName.length > 42 && itemName.toLowerCase() === normTranscript))
    ) {
      itemName = null;
    }

    let canonicalItem =
      typeof rawEnt.canonical_item === 'string' && rawEnt.canonical_item.trim()
        ? rawEnt.canonical_item.trim().toLowerCase()
        : itemName
        ? itemName.toLowerCase()
        : null;
    if (!itemName) canonicalItem = null;

    const amountPaise =
      typeof rawEnt.amount_paise === 'number' &&
      Number.isFinite(rawEnt.amount_paise) &&
      rawEnt.amount_paise >= 0
        ? Math.round(rawEnt.amount_paise)
        : null;

    const quantity =
      typeof rawEnt.quantity === 'number' && Number.isFinite(rawEnt.quantity) && rawEnt.quantity >= 0
        ? rawEnt.quantity
        : null;

    const relativeMinutes =
      typeof rawEnt.relative_minutes === 'number' &&
      Number.isFinite(rawEnt.relative_minutes) &&
      rawEnt.relative_minutes >= 0
        ? Math.round(rawEnt.relative_minutes)
        : null;

    const correctionIdx =
      typeof rawEnt.correction_of_action_index === 'number' &&
      Number.isInteger(rawEnt.correction_of_action_index) &&
      rawEnt.correction_of_action_index >= 0
        ? rawEnt.correction_of_action_index
        : null;

    const cleanedTitle =
      typeof rawEnt.title === 'string' && rawEnt.title.trim()
        ? rawEnt.title.trim().slice(0, 120)
        : null;

    const action: AreyoV2Action = {
      intent,
      entities: {
        item_name: itemName,
        canonical_item: canonicalItem,
        amount_paise: amountPaise,
        currency:
          typeof rawEnt.currency === 'string' && rawEnt.currency.trim()
            ? rawEnt.currency.trim().toUpperCase()
            : defaultCurrency,
        category: rawEnt.category ? normalizeV2Category(String(rawEnt.category)) : null,
        quantity,
        unit: typeof rawEnt.unit === 'string' && rawEnt.unit.trim() ? rawEnt.unit.trim() : null,
        needed_on_local_date:
          typeof rawEnt.needed_on_local_date === 'string' && rawEnt.needed_on_local_date.trim()
            ? rawEnt.needed_on_local_date.trim()
            : null,
        title: cleanedTitle,
        due_at_local:
          typeof rawEnt.due_at_local === 'string' && rawEnt.due_at_local.trim()
            ? rawEnt.due_at_local.trim()
            : null,
        relative_minutes: relativeMinutes,
        person:
          typeof rawEnt.person === 'string' && rawEnt.person.trim()
            ? rawEnt.person.trim()
            : null,
        content:
          typeof rawEnt.content === 'string' && rawEnt.content.trim()
            ? rawEnt.content.trim()
            : null,
        expression:
          typeof rawEnt.expression === 'string' && rawEnt.expression.trim()
            ? rawEnt.expression.trim()
            : null,
        target_record_id:
          typeof rawEnt.target_record_id === 'string' && rawEnt.target_record_id.trim()
            ? rawEnt.target_record_id.trim()
            : null,
        correction_of_action_index: correctionIdx,
      },
      source_span: typeof c.source_span === 'string' ? c.source_span : '',
      confidence:
        typeof c.confidence === 'number' && Number.isFinite(c.confidence)
          ? Math.max(0, Math.min(1, c.confidence))
          : 0.9,
      needs_clarification: Boolean(c.needs_clarification),
      clarification_question:
        typeof c.clarification_question === 'string' && c.clarification_question.trim()
          ? c.clarification_question.trim()
          : null,
    };

    // Apply in-turn correction replacement when correction_of_action_index points to a prior action
    if (
      correctionIdx !== null &&
      correctionIdx >= 0 &&
      correctionIdx < normalizedList.length
    ) {
      const prior = normalizedList[correctionIdx];
      normalizedList[correctionIdx] = {
        ...prior,
        intent: action.intent === 'update_expense' ? 'record_expense' : action.intent,
        entities: {
          ...prior.entities,
          ...Object.fromEntries(
            Object.entries(action.entities).filter(([, v]) => v !== null && v !== undefined)
          ),
          correction_of_action_index: null,
        },
        source_span: action.source_span || prior.source_span,
        confidence: action.confidence,
        needs_clarification: action.needs_clarification,
        clarification_question: action.clarification_question,
      };
    } else {
      normalizedList.push(action);
    }
  }

  const clearActions = normalizedList.filter(
    (a) => !a.needs_clarification && a.intent !== 'unknown_or_clarify'
  );
  const clarifyActions = normalizedList.filter(
    (a) => a.needs_clarification || a.intent === 'unknown_or_clarify'
  );

  const needsClarification = Boolean(rawOutput.needs_clarification || clarifyActions.length > 0);
  const clarificationQuestion =
    (clarifyActions.find((a) => a.clarification_question)?.clarification_question ||
      (typeof rawOutput.clarification_question === 'string'
        ? rawOutput.clarification_question.trim()
        : '') ||
      '') as string;

  const operations = convertV2ActionsToOperations({
    actions: clearActions,
    defaultCurrency,
    todayYmd,
    localTimeHm,
    timezoneOffsetMinutes,
    nowMs,
  });

  return {
    v2Output: {
      actions: normalizedList,
      needs_clarification: needsClarification,
      clarification_question: needsClarification ? clarificationQuestion || null : null,
    },
    operations,
    needsClarification,
    clarificationQuestion,
  };
}

async function parseInputWithGemini(params: {
  text?: string;
  audioBase64?: string;
  audioMimeType?: string;
  source?: ActionSource;
  language: AppLanguage;
  currency: string;
  recentContext?: string;
  workspaceSnapshot: string;
  knowledgeContext?: RetrievedKnowledgeContext;
  timezone?: string;
  timezoneOffsetMinutes?: number;
}): Promise<GeminiParsedPayload> {
  const ai = getAiClient();
  const now = new Date();
  const nowMs = now.getTime();
  const offsetMin = params.timezoneOffsetMinutes ?? -330;
  const localNow = new Date(nowMs - offsetMin * 60 * 1000);
  const todayDate = localNow.toISOString().slice(0, 10);
  const localTimeHm = localNow.toISOString().slice(11, 16);
  const localClockStr = localNow.toISOString().slice(0, 19).replace('T', ' ');
  const nowIso = now.toISOString();
  const tzName = params.timezone || 'Asia/Kolkata';

  const baseV2Prompt = getV2ParserSystemPrompt();
  const systemInstruction = `${baseV2Prompt}

RUNTIME CONTEXT:
- Current UTC timestamp: ${nowIso}
- User IANA timezone: ${tzName} (local date: ${todayDate}, local time: ${localTimeHm}, local clock: ${localClockStr}, offset_minutes: ${offsetMin})
- Default currency: ${params.currency}
- Source: ${params.source || 'voice'}
- Language rule: ${getLanguageScriptRule(params.language)}
- Also populate concise UI helper fields: transcript (clean verbatim text), reasoning (1 sentence, never mention AI/models), replyText (1-2 crisp sentences, zero emojis), conversationTitle (2-5 words).`;

  const parts: Array<{ text: string } | { inlineData: { data: string; mimeType: string } }> = [
    { text: `Workspace snapshot (for target_record_id and queries): ${params.workspaceSnapshot}` },
  ];

  if (params.knowledgeContext) {
    const kb = params.knowledgeContext;
    const compactKb = {
      normalizedText: kb.numberNormalizedText !== kb.normalizedText ? kb.numberNormalizedText : undefined,
      matchedTerms: kb.matchedLexicon.slice(0, 12).map((l) => ({
        term: l.raw_term,
        type: l.entry_type,
        canonical: l.canonical_value,
        section: l.target_section,
        category: l.preferred_category || undefined,
      })),
      multiActionExamples: (kb.matchedMultiActionExamples.length > 0
        ? kb.matchedMultiActionExamples
        : getV2MultiActionExamples().slice(0, 2)
      ).map((ex) => ({
        utterance: ex.utterance,
        expected: ex.expected,
      })),
      correctionCues: kb.hasCorrectionCue
        ? kb.matchedCorrections.map((c) => `${c.language}: ${c.description}`)
        : undefined,
      ambiguityGuardrails: kb.ambiguityRules.map((r) => `${r.rule_key}: ${r.condition_summary}`),
    };
    parts.push({ text: `KnowledgeBaseV2: ${JSON.stringify(compactKb)}` });
  }

  if (params.recentContext) {
    parts.push({ text: `Recent conversation context:\n${params.recentContext}` });
  }

  if (params.audioBase64 && params.audioMimeType) {
    parts.push({
      inlineData: {
        data: params.audioBase64,
        mimeType: params.audioMimeType,
      },
    });
    parts.push({
      text: params.text
        ? `Audio attached + note "${params.text}". Transcribe and return schema-valid v2 actions.`
        : `Transcribe audio and return schema-valid v2 actions.`,
    });
  } else {
    parts.push({ text: `User utterance: ${params.text || ''}` });
  }

  const attempts: Array<{ model: string; thinkingLevel?: ThinkingLevel; delayMs: number }> = [
    { model: 'gemini-3.1-flash-lite', thinkingLevel: ThinkingLevel.MINIMAL, delayMs: 0 },
    { model: 'gemini-4-hydrogen', thinkingLevel: ThinkingLevel.LOW, delayMs: 80 },
  ];

  let responseText = '{}';
  let lastErr: unknown = null;

  for (const attempt of attempts) {
    if (isModelInCooldown(attempt.model)) continue;
    if (attempt.delayMs > 0) {
      await sleep(attempt.delayMs);
    }
    try {
      const config: {
        systemInstruction: string;
        responseMimeType: string;
        responseSchema: typeof AREYO_V2_GEMINI_SCHEMA;
        thinkingConfig?: { thinkingLevel: ThinkingLevel };
      } = {
        systemInstruction,
        responseMimeType: 'application/json',
        responseSchema: AREYO_V2_GEMINI_SCHEMA,
      };
      if (attempt.thinkingLevel) {
        config.thinkingConfig = { thinkingLevel: attempt.thinkingLevel };
      }

      const response = await withTimeout(
        ai.models.generateContent({
          model: attempt.model,
          contents: parts,
          config,
        }),
        9500
      );
      responseText = response.text || '{}';
      lastErr = null;
      break;
    } catch (err: unknown) {
      lastErr = err;
      markModelQuotaCooldown(attempt.model, err);
      if (!isTransientAvailabilityError(err)) {
        throw formatGeminiError(err);
      }
    }
  }

  if (lastErr) {
    throw formatGeminiError(lastErr);
  }

  const rawParsed = JSON.parse(responseText) as {
    transcript?: string;
    reasoning?: string;
    replyText?: string;
    conversationTitle?: string;
    actions?: unknown[];
    needs_clarification?: boolean;
    clarification_question?: string | null;
  };

  const transcript = (rawParsed.transcript || params.text || '').trim();
  const resolved = validateAndResolveV2Output({
    rawOutput: rawParsed,
    rawTranscript: transcript,
    defaultCurrency: params.currency,
    todayYmd: todayDate,
    localTimeHm,
    timezoneOffsetMinutes: offsetMin,
    nowMs,
  });

  return {
    transcript,
    reasoning: (rawParsed.reasoning || '').trim(),
    needsClarification: resolved.needsClarification,
    clarificationQuestion: resolved.clarificationQuestion,
    replyText: (rawParsed.replyText || '').trim(),
    conversationTitle: (rawParsed.conversationTitle || 'New conversation').trim(),
    operations: resolved.operations,
    v2Output: resolved.v2Output,
  };
}

export async function transcribeAudioWithGemini35(params: {
  audioBase64: string;
  audioMimeType: string;
  language?: AppLanguage;
}): Promise<string> {
  const ai = getAiClient();
  const activeLanguage = params.language || getProfile().language || 'English';
  const audioPart = {
    inlineData: {
      mimeType: params.audioMimeType,
      data: params.audioBase64,
    },
  };
  const prompt = `Transcribe the spoken audio accurately verbatim. ${getLanguageScriptRule(activeLanguage)} Return only the transcribed words without commentary.`;

  const attempts: Array<{ model: string; delayMs: number }> = [
    { model: 'gemini-3.5-transcribe', delayMs: 0 },
    { model: 'gemini-3.1-flash-lite', delayMs: 80 },
    { model: 'gemini-4-hydrogen', delayMs: 120 },
  ];
  let lastErr: unknown = null;

  for (const attempt of attempts) {
    if (isModelInCooldown(attempt.model)) continue;
    if (attempt.delayMs > 0) await sleep(attempt.delayMs);
    try {
      const response = await withTimeout(
        ai.models.generateContent({
          model: attempt.model,
          contents: { parts: [audioPart, { text: prompt }] },
        }),
        9500
      );
      return (response.text || '').trim();
    } catch (err: unknown) {
      lastErr = err;
      markModelQuotaCooldown(attempt.model, err);
      if (!isTransientAvailabilityError(err)) {
        throw formatGeminiError(err);
      }
    }
  }

  throw formatGeminiError(lastErr);
}

function sanitizeOperations(
  ops: ParsedOperation[],
  fallbackYmd: string
): ParsedOperation[] {
  const oneHourLaterIso = new Date(Date.now() + 60 * 60 * 1000).toISOString();
  const valid: ParsedOperation[] = [];
  for (const op of ops) {
    if (
      typeof op.unitPrice === 'number' &&
      Number.isFinite(op.unitPrice) &&
      op.unitPrice > 0 &&
      typeof op.unitQuantity === 'number' &&
      Number.isFinite(op.unitQuantity) &&
      op.unitQuantity > 0
    ) {
      op.amount = Number((op.unitQuantity * op.unitPrice).toFixed(2));
      op.amountPaise = Math.round(op.amount * 100);
    }

    if (op.type === 'expense_add') {
      if (!op.item?.trim()) op.item = 'Unspecified';
      if (typeof op.amount !== 'number' || !Number.isFinite(op.amount) || op.amount <= 0) {
        continue;
      }
      op.amount = Number(op.amount.toFixed(2));
      op.amountPaise = op.amountPaise ?? Math.round(op.amount * 100);
      op.date = validateAndNormalizeDate(op.date, fallbackYmd);
    }
    if (op.type === 'expense_update' && op.date) {
      op.date = validateAndNormalizeDate(op.date, fallbackYmd);
    }
    if (op.type === 'money_lent_add') {
      if (!op.person?.trim() || typeof op.amount !== 'number' || !Number.isFinite(op.amount) || op.amount <= 0) {
        continue;
      }
      op.amount = Number(op.amount.toFixed(2));
      op.amountPaise = op.amountPaise ?? Math.round(op.amount * 100);
      op.date = validateAndNormalizeDate(op.date, fallbackYmd);
    }
    if (op.type === 'money_lent_update' && op.date) {
      op.date = validateAndNormalizeDate(op.date, fallbackYmd);
    }
    if (op.type === 'reminder_add') {
      if (!op.title?.trim()) continue;
      op.due_at = validateAndNormalizeDueAt(op.due_at, oneHourLaterIso);
    }
    if (op.type === 'reminder_update' && op.due_at) {
      op.due_at = validateAndNormalizeDueAt(op.due_at, oneHourLaterIso);
    }
    if (op.type === 'grocery_add' && !op.item?.trim()) {
      continue;
    }
    if (op.type === 'thought_add' && !op.content?.trim()) {
      continue;
    }
    valid.push(op);
  }
  return valid;
}

function findRecordId(
  table: 'expenses' | 'reminders' | 'groceries' | 'money_lent' | 'thoughts',
  targetId?: number,
  matchQuery?: string
): number | null {
  if (typeof targetId === 'number' && Number.isFinite(targetId) && targetId > 0) {
    const exists = db.prepare(`SELECT id FROM ${table} WHERE id = ?`).get(targetId) as
      | { id: number }
      | undefined;
    if (exists) return exists.id;
  }

  const q = matchQuery?.trim();
  if (q) {
    const col =
      table === 'expenses' || table === 'groceries'
        ? 'item'
        : table === 'reminders'
        ? 'title'
        : table === 'money_lent'
        ? 'person'
        : 'content';
    const match = db
      .prepare(`SELECT id FROM ${table} WHERE LOWER(${col}) LIKE LOWER(?) ORDER BY id DESC LIMIT 1`)
      .get(`%${q}%`) as { id: number } | undefined;
    if (match) return match.id;
  }

  const latest = db.prepare(`SELECT id FROM ${table} ORDER BY id DESC LIMIT 1`).get() as
    | { id: number }
    | undefined;
  return latest ? latest.id : null;
}

function recordUserCorrectionInAppDb(params: {
  rawInputText: string;
  correctedSummary: string;
  targetSection: ActionTargetSection;
  recordId: number;
  vocabKey?: string;
  canonicalValue?: string;
  preferredCategory?: string;
  now: string;
}): void {
  db.prepare(
    `INSERT INTO user_corrections (original_text, corrected_text, target_section, record_id, created_at)
     VALUES (?, ?, ?, ?, ?)`
  ).run(
    params.rawInputText || params.targetSection,
    params.correctedSummary,
    params.targetSection,
    params.recordId,
    params.now
  );

  const key = params.vocabKey?.trim().toLowerCase();
  if (key) {
    db.prepare(
      `INSERT INTO user_vocabulary (term, canonical_value, target_section, preferred_category, usage_count, updated_at)
       VALUES (?, ?, ?, ?, 1, ?)
       ON CONFLICT(term, target_section) DO UPDATE SET
         canonical_value = excluded.canonical_value,
         preferred_category = CASE WHEN excluded.preferred_category != '' THEN excluded.preferred_category ELSE user_vocabulary.preferred_category END,
         usage_count = user_vocabulary.usage_count + 1,
         updated_at = excluded.updated_at`
    ).run(
      key,
      (params.canonicalValue || key).trim(),
      params.targetSection,
      params.preferredCategory || '',
      params.now
    );
  }
}

function executeOperationsInTx(params: {
  operations: ParsedOperation[];
  conversationId: number;
  assistantMessageId: number;
  source: ActionSource;
  defaultCurrency: string;
  timezone: string;
  timezoneOffsetMinutes: number;
  rawInputText?: string;
  idempotencyPrefix?: string;
}): ExecutedActionRecord[] {
  const nowDate = new Date();
  const now = nowDate.toISOString();
  const localNow = new Date(nowDate.getTime() - params.timezoneOffsetMinutes * 60 * 1000);
  const today = localNow.toISOString().slice(0, 10);
  const executed: ExecutedActionRecord[] = [];
  const scheduledReminders: Array<{ id: number; dueAt: string }> = [];

  const checkAndRecordIdempotency = (
    idx: number,
    section: ActionTargetSection,
    recordId: number
  ): void => {
    if (!params.idempotencyPrefix) return;
    db.prepare(
      `INSERT OR IGNORE INTO action_idempotency (action_key, target_section, record_id, created_at)
       VALUES (?, ?, ?, ?)`
    ).run(`${params.idempotencyPrefix}::${idx}`, section, recordId, now);
  };

  const isAlreadyCommitted = (idx: number): boolean => {
    if (!params.idempotencyPrefix) return false;
    const hit = db
      .prepare(`SELECT record_id FROM action_idempotency WHERE action_key = ?`)
      .get(`${params.idempotencyPrefix}::${idx}`) as { record_id: number } | undefined;
    return Boolean(hit);
  };

  const runTx = db.transaction(() => {
    for (let idx = 0; idx < params.operations.length; idx++) {
      if (isAlreadyCommitted(idx)) continue;
      const op = params.operations[idx];

      if (op.type === 'expense_add' && op.item && op.amount) {
        const currency = (op.currency || params.defaultCurrency || 'INR').toUpperCase();
        const category = op.category?.trim() || 'Other';
        const date = validateAndNormalizeDate(op.date, today);
        const expenseTime =
          op.expense_time?.trim() || localNow.toISOString().slice(11, 16);
        const amountPaise = op.amountPaise ?? Math.round(Number(op.amount) * 100);
        const canonicalItem =
          op.canonicalItem ??
          (op.item.trim() === 'Unspecified' ? '' : op.item.trim().toLowerCase());
        const info = db
          .prepare(
            `INSERT INTO expenses (conversation_id, message_id, item, canonical_item, amount, amount_paise, currency, category, quantity, unit, date, expense_time, notes, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
          )
          .run(
            params.conversationId,
            params.assistantMessageId,
            op.item.trim(),
            canonicalItem,
            Number(op.amount),
            amountPaise,
            currency,
            category,
            typeof op.unitQuantity === 'number' ? op.unitQuantity : null,
            op.unit || '',
            date,
            expenseTime,
            op.notes?.trim() || '',
            now,
            now
          );
        const recordId = Number(info.lastInsertRowid);
        checkAndRecordIdempotency(idx, 'expenses', recordId);
        const summary = `${op.item.trim()} (${currency} ${Number(op.amount).toFixed(2)})`;
        db.prepare(
          `INSERT INTO activity_log (source, action_type, target_section, target_id, summary, created_at)
           VALUES (?, 'expense_add', 'expenses', ?, ?, ?)`
        ).run(params.source, recordId, summary, now);

        executed.push({
          id: `act-${params.assistantMessageId}-${idx}`,
          actionType: 'expense_add',
          targetSection: 'expenses',
          recordId,
          summary,
          editableFields: {
            item: op.item.trim(),
            amount: Number(op.amount),
            currency,
            category,
            date,
          },
        });
      } else if (op.type === 'expense_update') {
        const id = findRecordId('expenses', op.targetId, op.matchQuery || op.item);
        if (id) {
          const existing = db.prepare(`SELECT * FROM expenses WHERE id = ?`).get(id) as {
            item: string;
            canonical_item: string;
            amount: number;
            amount_paise: number | null;
            currency: string;
            category: string;
            date: string;
          };
          const nextItem = op.item?.trim() || existing.item;
          const nextCanon = op.canonicalItem?.trim() || existing.canonical_item || nextItem.toLowerCase();
          const nextAmount =
            typeof op.amount === 'number' && op.amount > 0 ? Number(op.amount) : existing.amount;
          const nextPaise =
            typeof op.amountPaise === 'number' && op.amountPaise > 0
              ? op.amountPaise
              : Math.round(nextAmount * 100);
          const nextCurrency = (op.currency || existing.currency).toUpperCase();
          const nextCat = op.category?.trim() || existing.category;
          const nextDate = validateAndNormalizeDate(op.date, existing.date);
          db.prepare(
            `UPDATE expenses SET item = ?, canonical_item = ?, amount = ?, amount_paise = ?, currency = ?, category = ?, date = ?, updated_at = ? WHERE id = ?`
          ).run(nextItem, nextCanon, nextAmount, nextPaise, nextCurrency, nextCat, nextDate, now, id);
          checkAndRecordIdempotency(idx, 'expenses', id);
          const summary = `Updated: ${nextItem} (${nextCurrency} ${nextAmount.toFixed(2)})`;
          db.prepare(
            `INSERT INTO activity_log (source, action_type, target_section, target_id, summary, created_at)
             VALUES (?, 'expense_update', 'expenses', ?, ?, ?)`
          ).run(params.source, id, summary, now);
          recordUserCorrectionInAppDb({
            rawInputText: params.rawInputText || `${existing.item} (${existing.currency} ${existing.amount})`,
            correctedSummary: summary,
            targetSection: 'expenses',
            recordId: id,
            vocabKey: nextItem,
            canonicalValue: nextItem,
            preferredCategory: nextCat,
            now,
          });
          executed.push({
            id: `act-${params.assistantMessageId}-${idx}`,
            actionType: 'expense_update',
            targetSection: 'expenses',
            recordId: id,
            summary,
            editableFields: {
              item: nextItem,
              amount: nextAmount,
              currency: nextCurrency,
              category: nextCat,
              date: nextDate,
            },
          });
        }
      } else if (op.type === 'expense_delete') {
        const id = findRecordId('expenses', op.targetId, op.matchQuery || op.item);
        if (id) {
          const existing = db.prepare(`SELECT item FROM expenses WHERE id = ?`).get(id) as {
            item: string;
          };
          db.prepare(`DELETE FROM expenses WHERE id = ?`).run(id);
          const summary = `Deleted: ${existing.item}`;
          db.prepare(
            `INSERT INTO activity_log (source, action_type, target_section, target_id, summary, created_at)
             VALUES (?, 'expense_delete', 'expenses', ?, ?, ?)`
          ).run(params.source, id, summary, now);
          executed.push({
            id: `act-${params.assistantMessageId}-${idx}`,
            actionType: 'expense_delete',
            targetSection: 'expenses',
            recordId: id,
            summary,
            editableFields: { item: existing.item },
          });
        }
      } else if (op.type === 'reminder_add' && op.title && op.due_at) {
        const cleanTitle = op.title.trim();
        const dueIso = new Date(op.due_at).toISOString();

        // Duplicate prevention: match upcoming reminder with same title within ±90 seconds
        const duplicate = db
          .prepare(
            `SELECT id, title, due_at FROM reminders
             WHERE status = 'upcoming'
               AND LOWER(TRIM(title)) = LOWER(TRIM(?))
               AND ABS((julianday(due_at) - julianday(?)) * 86400.0) <= 90.0
             ORDER BY id DESC LIMIT 1`
          )
          .get(cleanTitle, dueIso) as { id: number; title: string; due_at: string } | undefined;

        if (duplicate) {
          executed.push({
            id: `act-${params.assistantMessageId}-${idx}`,
            actionType: 'reminder_add',
            targetSection: 'reminders',
            recordId: duplicate.id,
            summary: `${duplicate.title} (already scheduled)`,
            editableFields: {
              title: duplicate.title,
              due_at: duplicate.due_at,
            },
          });
        } else {
          const info = db
            .prepare(
              `INSERT INTO reminders (conversation_id, message_id, title, due_at, timezone, timezone_offset_minutes, status, source, created_at, updated_at)
               VALUES (?, ?, ?, ?, ?, ?, 'upcoming', ?, ?, ?)`
            )
            .run(
              params.conversationId,
              params.assistantMessageId,
              cleanTitle,
              dueIso,
              params.timezone,
              params.timezoneOffsetMinutes,
              params.source,
              now,
              now
            );
          const recordId = Number(info.lastInsertRowid);
          scheduledReminders.push({ id: recordId, dueAt: dueIso });
          const summary = cleanTitle;
          db.prepare(
            `INSERT INTO activity_log (source, action_type, target_section, target_id, summary, created_at)
             VALUES (?, 'reminder_add', 'reminders', ?, ?, ?)`
          ).run(params.source, recordId, summary, now);

          executed.push({
            id: `act-${params.assistantMessageId}-${idx}`,
            actionType: 'reminder_add',
            targetSection: 'reminders',
            recordId,
            summary,
            editableFields: {
              title: cleanTitle,
              due_at: dueIso,
            },
          });
        }
      } else if (op.type === 'reminder_update') {
        const id = findRecordId('reminders', op.targetId, op.matchQuery || op.title);
        if (id) {
          const existing = db.prepare(`SELECT title, due_at FROM reminders WHERE id = ?`).get(id) as {
            title: string;
            due_at: string;
          };
          const nextTitle = op.title?.trim() || existing.title;
          const nextDue = validateAndNormalizeDueAt(op.due_at, existing.due_at);
          db.prepare(
            `UPDATE reminders SET title = ?, due_at = ?, notified_at = NULL, updated_at = ? WHERE id = ?`
          ).run(nextTitle, nextDue, now, id);
          scheduledReminders.push({ id, dueAt: nextDue });
          const summary = `Updated: ${nextTitle}`;
          db.prepare(
            `INSERT INTO activity_log (source, action_type, target_section, target_id, summary, created_at)
             VALUES (?, 'reminder_update', 'reminders', ?, ?, ?)`
          ).run(params.source, id, summary, now);
          recordUserCorrectionInAppDb({
            rawInputText: params.rawInputText || existing.title,
            correctedSummary: summary,
            targetSection: 'reminders',
            recordId: id,
            now,
          });
          executed.push({
            id: `act-${params.assistantMessageId}-${idx}`,
            actionType: 'reminder_update',
            targetSection: 'reminders',
            recordId: id,
            summary,
            editableFields: { title: nextTitle, due_at: nextDue },
          });
        }
      } else if (op.type === 'reminder_delete') {
        const id = findRecordId('reminders', op.targetId, op.matchQuery || op.title);
        if (id) {
          const existing = db.prepare(`SELECT title FROM reminders WHERE id = ?`).get(id) as {
            title: string;
          };
          db.prepare(`DELETE FROM reminders WHERE id = ?`).run(id);
          const summary = `Deleted: ${existing.title}`;
          db.prepare(
            `INSERT INTO activity_log (source, action_type, target_section, target_id, summary, created_at)
             VALUES (?, 'reminder_delete', 'reminders', ?, ?, ?)`
          ).run(params.source, id, summary, now);
          executed.push({
            id: `act-${params.assistantMessageId}-${idx}`,
            actionType: 'reminder_delete',
            targetSection: 'reminders',
            recordId: id,
            summary,
            editableFields: { title: existing.title },
          });
        }
      } else if (op.type === 'reminder_complete' && (op.title || op.targetId || op.matchQuery)) {
        const id = findRecordId('reminders', op.targetId, op.matchQuery || op.title);
        if (id) {
          const match = db.prepare(`SELECT id, title FROM reminders WHERE id = ?`).get(id) as {
            id: number;
            title: string;
          };
          db.prepare(`UPDATE reminders SET status = 'completed', updated_at = ? WHERE id = ?`).run(
            now,
            match.id
          );
          const summary = `Completed: ${match.title}`;
          db.prepare(
            `INSERT INTO activity_log (source, action_type, target_section, target_id, summary, created_at)
             VALUES (?, 'reminder_complete', 'reminders', ?, ?, ?)`
          ).run(params.source, match.id, summary, now);
          executed.push({
            id: `act-${params.assistantMessageId}-${idx}`,
            actionType: 'reminder_complete',
            targetSection: 'reminders',
            recordId: match.id,
            summary,
            editableFields: { title: match.title },
          });
        }
      } else if (op.type === 'grocery_add' && op.item) {
        const qty = op.quantity?.trim() || '';
        const neededDate = op.needed_date?.trim()
          ? validateAndNormalizeDate(op.needed_date, today)
          : null;
        const category = op.category?.trim() || 'Groceries';
        const canonicalItem = op.canonicalItem || op.item.trim().toLowerCase();
        const info = db
          .prepare(
            `INSERT INTO groceries (conversation_id, message_id, item, canonical_item, quantity, quantity_value, unit, needed_date, category, completed, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)`
          )
          .run(
            params.conversationId,
            params.assistantMessageId,
            op.item.trim(),
            canonicalItem,
            qty,
            typeof op.quantityValue === 'number' ? op.quantityValue : null,
            op.unit || '',
            neededDate,
            category,
            now,
            now
          );
        const recordId = Number(info.lastInsertRowid);
        checkAndRecordIdempotency(idx, 'grocery', recordId);
        const summary = qty ? `${op.item.trim()} (${qty})` : op.item.trim();
        db.prepare(
          `INSERT INTO activity_log (source, action_type, target_section, target_id, summary, created_at)
           VALUES (?, 'grocery_add', 'grocery', ?, ?, ?)`
        ).run(params.source, recordId, summary, now);

        executed.push({
          id: `act-${params.assistantMessageId}-${idx}`,
          actionType: 'grocery_add',
          targetSection: 'grocery',
          recordId,
          summary,
          editableFields: {
            item: op.item.trim(),
            quantity: qty,
            needed_date: neededDate || undefined,
            category,
          },
        });
      } else if (op.type === 'grocery_update') {
        const id = findRecordId('groceries', op.targetId, op.matchQuery || op.item);
        if (id) {
          const existing = db.prepare(`SELECT item, quantity FROM groceries WHERE id = ?`).get(id) as {
            item: string;
            quantity: string;
          };
          const nextItem = op.item?.trim() || existing.item;
          const nextQty = op.quantity !== undefined ? op.quantity.trim() : existing.quantity;
          db.prepare(`UPDATE groceries SET item = ?, quantity = ?, updated_at = ? WHERE id = ?`).run(
            nextItem,
            nextQty,
            now,
            id
          );
          const summary = nextQty ? `Updated: ${nextItem} (${nextQty})` : `Updated: ${nextItem}`;
          db.prepare(
            `INSERT INTO activity_log (source, action_type, target_section, target_id, summary, created_at)
             VALUES (?, 'grocery_update', 'grocery', ?, ?, ?)`
          ).run(params.source, id, summary, now);
          recordUserCorrectionInAppDb({
            rawInputText: params.rawInputText || existing.item,
            correctedSummary: summary,
            targetSection: 'grocery',
            recordId: id,
            vocabKey: nextItem,
            canonicalValue: nextItem,
            now,
          });
          executed.push({
            id: `act-${params.assistantMessageId}-${idx}`,
            actionType: 'grocery_update',
            targetSection: 'grocery',
            recordId: id,
            summary,
            editableFields: { item: nextItem, quantity: nextQty },
          });
        }
      } else if (op.type === 'grocery_complete' && (op.item || op.targetId || op.matchQuery)) {
        const id = findRecordId('groceries', op.targetId, op.matchQuery || op.item);
        if (id) {
          const match = db.prepare(`SELECT id, item FROM groceries WHERE id = ?`).get(id) as {
            id: number;
            item: string;
          };
          db.prepare(`UPDATE groceries SET completed = 1, updated_at = ? WHERE id = ?`).run(now, match.id);
          const summary = `Checked off: ${match.item}`;
          db.prepare(
            `INSERT INTO activity_log (source, action_type, target_section, target_id, summary, created_at)
             VALUES (?, 'grocery_complete', 'grocery', ?, ?, ?)`
          ).run(params.source, match.id, summary, now);
          executed.push({
            id: `act-${params.assistantMessageId}-${idx}`,
            actionType: 'grocery_complete',
            targetSection: 'grocery',
            recordId: match.id,
            summary,
            editableFields: { item: match.item },
          });
        }
      } else if (op.type === 'grocery_remove' && (op.item || op.targetId || op.matchQuery)) {
        const id = findRecordId('groceries', op.targetId, op.matchQuery || op.item);
        if (id) {
          const match = db.prepare(`SELECT id, item FROM groceries WHERE id = ?`).get(id) as {
            id: number;
            item: string;
          };
          db.prepare(`DELETE FROM groceries WHERE id = ?`).run(match.id);
          const summary = `Removed: ${match.item}`;
          db.prepare(
            `INSERT INTO activity_log (source, action_type, target_section, target_id, summary, created_at)
             VALUES (?, 'grocery_remove', 'grocery', ?, ?, ?)`
          ).run(params.source, match.id, summary, now);
          executed.push({
            id: `act-${params.assistantMessageId}-${idx}`,
            actionType: 'grocery_remove',
            targetSection: 'grocery',
            recordId: match.id,
            summary,
            editableFields: { item: match.item },
          });
        }
      } else if (op.type === 'money_lent_add' && op.person && op.amount) {
        const currency = (op.currency || params.defaultCurrency || 'INR').toUpperCase();
        const date = op.date?.trim() || today;
        const amountPaise = op.amountPaise ?? Math.round(Number(op.amount) * 100);
        const info = db
          .prepare(
            `INSERT INTO money_lent (conversation_id, message_id, person, amount, amount_paise, currency, date, status, note, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?, ?)`
          )
          .run(
            params.conversationId,
            params.assistantMessageId,
            op.person.trim(),
            Number(op.amount),
            amountPaise,
            currency,
            date,
            op.notes?.trim() || '',
            now,
            now
          );
        const recordId = Number(info.lastInsertRowid);
        checkAndRecordIdempotency(idx, 'money_lent', recordId);
        const summary = `${op.person.trim()} (${currency} ${Number(op.amount).toFixed(2)})`;
        db.prepare(
          `INSERT INTO activity_log (source, action_type, target_section, target_id, summary, created_at)
           VALUES (?, 'money_lent_add', 'money_lent', ?, ?, ?)`
        ).run(params.source, recordId, summary, now);

        executed.push({
          id: `act-${params.assistantMessageId}-${idx}`,
          actionType: 'money_lent_add',
          targetSection: 'money_lent',
          recordId,
          summary,
          editableFields: {
            person: op.person.trim(),
            amount: Number(op.amount),
            currency,
            date,
          },
        });
      } else if (op.type === 'money_lent_update') {
        const id = findRecordId('money_lent', op.targetId, op.matchQuery || op.person);
        if (id) {
          const existing = db.prepare(`SELECT * FROM money_lent WHERE id = ?`).get(id) as {
            person: string;
            amount: number;
            currency: string;
            date: string;
          };
          const nextPerson = op.person?.trim() || existing.person;
          const nextAmount =
            typeof op.amount === 'number' && op.amount > 0 ? Number(op.amount) : existing.amount;
          const nextCurrency = (op.currency || existing.currency).toUpperCase();
          const nextDate = validateAndNormalizeDate(op.date, existing.date);
          db.prepare(
            `UPDATE money_lent SET person = ?, amount = ?, currency = ?, date = ?, updated_at = ? WHERE id = ?`
          ).run(nextPerson, nextAmount, nextCurrency, nextDate, now, id);
          const summary = `Updated: ${nextPerson} (${nextCurrency} ${nextAmount.toFixed(2)})`;
          db.prepare(
            `INSERT INTO activity_log (source, action_type, target_section, target_id, summary, created_at)
             VALUES (?, 'money_lent_update', 'money_lent', ?, ?, ?)`
          ).run(params.source, id, summary, now);
          recordUserCorrectionInAppDb({
            rawInputText: params.rawInputText || `${existing.person} (${existing.currency} ${existing.amount})`,
            correctedSummary: summary,
            targetSection: 'money_lent',
            recordId: id,
            vocabKey: nextPerson,
            canonicalValue: nextPerson,
            now,
          });
          executed.push({
            id: `act-${params.assistantMessageId}-${idx}`,
            actionType: 'money_lent_update',
            targetSection: 'money_lent',
            recordId: id,
            summary,
            editableFields: {
              person: nextPerson,
              amount: nextAmount,
              currency: nextCurrency,
              date: nextDate,
            },
          });
        }
      } else if (op.type === 'money_lent_delete') {
        const id = findRecordId('money_lent', op.targetId, op.matchQuery || op.person);
        if (id) {
          const existing = db.prepare(`SELECT person FROM money_lent WHERE id = ?`).get(id) as {
            person: string;
          };
          db.prepare(`DELETE FROM money_lent WHERE id = ?`).run(id);
          const summary = `Deleted: ${existing.person}`;
          db.prepare(
            `INSERT INTO activity_log (source, action_type, target_section, target_id, summary, created_at)
             VALUES (?, 'money_lent_delete', 'money_lent', ?, ?, ?)`
          ).run(params.source, id, summary, now);
          executed.push({
            id: `act-${params.assistantMessageId}-${idx}`,
            actionType: 'money_lent_delete',
            targetSection: 'money_lent',
            recordId: id,
            summary,
            editableFields: { person: existing.person },
          });
        }
      } else if (op.type === 'money_lent_repaid' && (op.person || op.targetId || op.matchQuery)) {
        const id = findRecordId('money_lent', op.targetId, op.matchQuery || op.person);
        if (id) {
          const match = db
            .prepare(`SELECT id, person, amount, currency FROM money_lent WHERE id = ?`)
            .get(id) as { id: number; person: string; amount: number; currency: string };
          db.prepare(`UPDATE money_lent SET status = 'repaid', repaid_at = ?, updated_at = ? WHERE id = ?`).run(
            now,
            now,
            match.id
          );
          const summary = `Settled: ${match.person} (${match.currency} ${Number(match.amount).toFixed(2)})`;
          db.prepare(
            `INSERT INTO activity_log (source, action_type, target_section, target_id, summary, created_at)
             VALUES (?, 'money_lent_repaid', 'money_lent', ?, ?, ?)`
          ).run(params.source, match.id, summary, now);
          executed.push({
            id: `act-${params.assistantMessageId}-${idx}`,
            actionType: 'money_lent_repaid',
            targetSection: 'money_lent',
            recordId: match.id,
            summary,
            editableFields: {
              person: match.person,
              amount: Number(match.amount),
            },
          });
        }
      } else if (op.type === 'thought_add' && op.content) {
        const topic = op.topic?.trim() || 'General';
        const info = db
          .prepare(
            `INSERT INTO thoughts (conversation_id, message_id, content, topic, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?)`
          )
          .run(params.conversationId, params.assistantMessageId, op.content.trim(), topic, now, now);
        const recordId = Number(info.lastInsertRowid);
        const summary = op.content.trim();
        db.prepare(
          `INSERT INTO activity_log (source, action_type, target_section, target_id, summary, created_at)
           VALUES (?, 'thought_add', 'thoughts', ?, ?, ?)`
        ).run(params.source, recordId, summary, now);

        executed.push({
          id: `act-${params.assistantMessageId}-${idx}`,
          actionType: 'thought_add',
          targetSection: 'thoughts',
          recordId,
          summary,
          editableFields: {
            content: op.content.trim(),
            topic,
          },
        });
      } else if (op.type === 'thought_update') {
        const id = findRecordId('thoughts', op.targetId, op.matchQuery || op.content);
        if (id) {
          const existing = db.prepare(`SELECT content, topic FROM thoughts WHERE id = ?`).get(id) as {
            content: string;
            topic: string;
          };
          const nextContent = op.content?.trim() || existing.content;
          const nextTopic = op.topic?.trim() || existing.topic;
          db.prepare(`UPDATE thoughts SET content = ?, topic = ?, updated_at = ? WHERE id = ?`).run(
            nextContent,
            nextTopic,
            now,
            id
          );
          const summary = `Updated: ${nextContent}`;
          db.prepare(
            `INSERT INTO activity_log (source, action_type, target_section, target_id, summary, created_at)
             VALUES (?, 'thought_update', 'thoughts', ?, ?, ?)`
          ).run(params.source, id, summary, now);
          recordUserCorrectionInAppDb({
            rawInputText: params.rawInputText || existing.content,
            correctedSummary: summary,
            targetSection: 'thoughts',
            recordId: id,
            now,
          });
          executed.push({
            id: `act-${params.assistantMessageId}-${idx}`,
            actionType: 'thought_update',
            targetSection: 'thoughts',
            recordId: id,
            summary,
            editableFields: { content: nextContent, topic: nextTopic },
          });
        }
      } else if (op.type === 'thought_delete') {
        const id = findRecordId('thoughts', op.targetId, op.matchQuery || op.content);
        if (id) {
          const existing = db.prepare(`SELECT content FROM thoughts WHERE id = ?`).get(id) as {
            content: string;
          };
          db.prepare(`DELETE FROM thoughts WHERE id = ?`).run(id);
          const summary = `Deleted: ${existing.content}`;
          db.prepare(
            `INSERT INTO activity_log (source, action_type, target_section, target_id, summary, created_at)
             VALUES (?, 'thought_delete', 'thoughts', ?, ?, ?)`
          ).run(params.source, id, summary, now);
          executed.push({
            id: `act-${params.assistantMessageId}-${idx}`,
            actionType: 'thought_delete',
            targetSection: 'thoughts',
            recordId: id,
            summary,
            editableFields: { content: existing.content },
          });
        }
      }
    }
  });

  runTx();

  for (const r of scheduledReminders) {
    scheduleReminderNotification(r.id, r.dueAt);
  }

  return executed;
}

function buildConfirmedReplyText(params: {
  executedActions: ExecutedActionRecord[];
  defaultCurrency: string;
  geminiReply: string;
  language: AppLanguage;
  mathEquation?: string | null;
  needsClarification?: boolean;
  clarificationQuestion?: string | null;
}): string {
  const {
    executedActions,
    defaultCurrency,
    geminiReply,
    language,
    mathEquation,
    needsClarification,
    clarificationQuestion,
  } = params;
  if (needsClarification && clarificationQuestion) {
    return clarificationQuestion;
  }
  if (executedActions.length === 0) {
    return geminiReply || (mathEquation ? `Result: ${mathEquation}` : 'Ready whenever you are.');
  }

  let expenseAddedTotal = 0;
  let expenseAddedCount = 0;
  let reminderAddedCount = 0;
  let groceryAddedCount = 0;
  let lentAddedTotal = 0;
  let lentAddedCount = 0;

  for (const act of executedActions) {
    if (act.actionType === 'expense_add' && typeof act.editableFields.amount === 'number') {
      expenseAddedTotal += act.editableFields.amount;
      expenseAddedCount += 1;
    } else if (act.actionType === 'reminder_add') {
      reminderAddedCount += 1;
    } else if (act.actionType === 'grocery_add') {
      groceryAddedCount += 1;
    } else if (act.actionType === 'money_lent_add' && typeof act.editableFields.amount === 'number') {
      lentAddedTotal += act.editableFields.amount;
      lentAddedCount += 1;
    }
  }

  if (language !== 'English' && language !== 'Hinglish' && geminiReply) {
    return geminiReply;
  }

  const count = executedActions.length;
  const header = `Done. ${count} ${count === 1 ? 'update' : 'updates'} saved.`;
  const highlights: string[] = [];

  if (mathEquation) {
    highlights.push(`Calculation: ${mathEquation}.`);
  }
  if (expenseAddedCount > 0) {
    highlights.push(
      `${defaultCurrency} ${Number(expenseAddedTotal.toFixed(2))} expense recorded.`
    );
  }
  if (lentAddedCount > 0) {
    highlights.push(
      `${defaultCurrency} ${Number(lentAddedTotal.toFixed(2))} money lent logged.`
    );
  }
  if (reminderAddedCount > 0) {
    highlights.push(
      `${reminderAddedCount} ${reminderAddedCount === 1 ? 'reminder' : 'reminders'} scheduled.`
    );
  }
  if (groceryAddedCount > 0) {
    highlights.push(
      `${groceryAddedCount} grocery ${groceryAddedCount === 1 ? 'item' : 'items'} added.`
    );
  }

  if (highlights.length === 0) {
    return header;
  }
  return `${header} ${highlights.join(' ')}`;
}

function lookupUserVocabularyCategory(itemName: string): {
  canonicalValue?: string;
  preferredCategory?: string;
} | null {
  const normalized = itemName.trim().toLowerCase();
  if (!normalized) return null;
  const row = db
    .prepare(
      `SELECT canonical_value, preferred_category FROM user_vocabulary
       WHERE term = ? AND target_section = 'expenses'
       ORDER BY usage_count DESC LIMIT 1`
    )
    .get(normalized) as
    | { canonical_value: string; preferred_category: string }
    | undefined;
  return row
    ? {
        canonicalValue: row.canonical_value || undefined,
        preferredCategory: row.preferred_category || undefined,
      }
    : null;
}

function tryDeterministicCurrencyQuery(
  rawText: string,
  defaultCurrency: string
): GeminiParsedPayload | null {
  const m = rawText
    .trim()
    .match(
      /^(?:convert\s+)?(?:₹|\$|€|£)?\s*(\d+(?:\.\d+)?)\s*(inr|rs\.?|rupees?|rupaye|usd|dollars?|eur|euros?|gbp|pounds?|aed|dirhams?|sgd|cad|aud|jpy|yen|₹|\$|€|£)\s+(?:to|in|into|mein)\s+(inr|rs\.?|rupees?|rupaye|usd|dollars?|eur|euros?|gbp|pounds?|aed|dirhams?|sgd|cad|aud|jpy|yen)\s*\??$/i
    );
  if (!m) return null;
  const amount = Number(m[1]);
  const fromKey = m[2].replace(/\.$/, '').toLowerCase();
  const toKey = m[3].replace(/\.$/, '').toLowerCase();
  const fromCode = CURRENCY_TOKEN_MAP[fromKey] || defaultCurrency;
  const toCode = CURRENCY_TOKEN_MAP[toKey] || defaultCurrency;
  const conv = convertCurrencyDeterministically(amount, fromCode, toCode);
  if (!conv) return null;
  const reply = `${conv.amount} ${conv.from} = ${conv.converted.toFixed(2)} ${conv.to} (reference rate).`;
  return {
    transcript: rawText,
    reasoning: `Converted ${conv.amount} ${conv.from} to ${conv.to} deterministically.`,
    needsClarification: false,
    clarificationQuestion: '',
    replyText: reply,
    conversationTitle: `${conv.from} to ${conv.to}`,
    operations: [],
    v2Output: {
      actions: [
        {
          intent: 'calculate',
          entities: { expression: rawText },
          source_span: rawText,
          confidence: 0.96,
          needs_clarification: false,
          clarification_question: null,
        },
      ],
      needs_clarification: false,
      clarification_question: null,
    },
  };
}

function getRecentActionHintsForConversation(
  conversationId: number | null
): RecentConversationActionHint[] {
  if (!conversationId) return [];
  const rows = db
    .prepare(
      `SELECT id, item, amount_paise, amount, date FROM expenses
       WHERE conversation_id = ?
       ORDER BY id DESC LIMIT 5`
    )
    .all(conversationId) as Array<{
    id: number;
    item: string;
    amount_paise: number | null;
    amount: number;
    date: string;
  }>;
  return rows.map((r) => ({
    id: r.id,
    section: 'expenses' as const,
    label: r.item,
    amountPaise: r.amount_paise ?? Math.round((r.amount || 0) * 100),
    date: r.date,
  }));
}



function tryDeterministicWorkspaceQuery(
  rawText: string,
  defaultCurrency: string
): { parsed: GeminiParsedPayload; ruleLabel: string } | null {
  const lower = rawText.trim().toLowerCase();
  if (!lower) return null;

  const asksQuestion =
    lower.includes('?') ||
    /(?:\b(?:how much|total|kitna|kitne|show|list|what|who|kaun|kya|pending|balance|summary|spent)\b)/i.test(lower);
  if (!asksQuestion) return null;

  // Avoid catching genuine add commands like "Spent 120 on metro" or "Who? No, Rahul 500"
  if (/\d+/.test(lower) && !/\b(?:today|week|month|all|total)\b/i.test(lower)) return null;

  if (/\b(?:lent|owes|owe|udhaar|udhar|wapas|loan|money lent|pending)\b/i.test(lower)) {
    const rows = db
      .prepare(`SELECT person, amount, currency FROM money_lent WHERE status = 'pending' ORDER BY id DESC LIMIT 10`)
      .all() as Array<{ person: string; amount: number; currency: string }>;
    const total = rows.reduce((s, r) => s + Number(r.amount || 0), 0);
    const replyText =
      rows.length === 0
        ? 'No pending money lent records right now.'
        : `Pending money lent totals ${defaultCurrency} ${total.toFixed(2)}: ${rows
            .map((r) => `${r.person} (${r.currency} ${Number(r.amount).toFixed(0)})`)
            .join(', ')}.`;
    return {
      ruleLabel: 'query_money_lent',
      parsed: {
        transcript: rawText,
        reasoning: 'Queried pending money lent balance directly from SQLite.',
        needsClarification: false,
        clarificationQuestion: '',
        replyText,
        conversationTitle: 'Money Lent Summary',
        operations: [],
        v2Output: {
          actions: [
            {
              intent: 'query_lent_money',
              entities: {},
              source_span: rawText,
              confidence: 0.95,
              needs_clarification: false,
              clarification_question: null,
            },
          ],
          needs_clarification: false,
          clarification_question: null,
        },
      },
    };
  }

  if (/\b(?:grocery|groceries|shopping|list|sabzi|buy)\b/i.test(lower)) {
    const rows = db
      .prepare(`SELECT item, quantity FROM groceries WHERE completed = 0 ORDER BY id DESC LIMIT 12`)
      .all() as Array<{ item: string; quantity: string }>;
    const replyText =
      rows.length === 0
        ? 'Your grocery list is empty.'
        : `Pending grocery items (${rows.length}): ${rows
            .map((r) => (r.quantity ? `${r.item} (${r.quantity})` : r.item))
            .join(', ')}.`;
    return {
      ruleLabel: 'query_grocery',
      parsed: {
        transcript: rawText,
        reasoning: 'Queried active grocery items directly from SQLite.',
        needsClarification: false,
        clarificationQuestion: '',
        replyText,
        conversationTitle: 'Grocery List',
        operations: [],
        v2Output: {
          actions: [
            {
              intent: 'query_grocery',
              entities: {},
              source_span: rawText,
              confidence: 0.95,
              needs_clarification: false,
              clarification_question: null,
            },
          ],
          needs_clarification: false,
          clarification_question: null,
        },
      },
    };
  }

  if (/\b(?:remind|reminder|reminders|upcoming|schedule|alarm)\b/i.test(lower)) {
    const rows = db
      .prepare(`SELECT title, due_at FROM reminders WHERE status = 'upcoming' ORDER BY due_at ASC LIMIT 8`)
      .all() as Array<{ title: string; due_at: string }>;
    const replyText =
      rows.length === 0
        ? 'You have no upcoming reminders.'
        : `Upcoming reminders (${rows.length}): ${rows.map((r) => r.title).join('; ')}.`;
    return {
      ruleLabel: 'query_reminders',
      parsed: {
        transcript: rawText,
        reasoning: 'Queried upcoming reminders directly from SQLite.',
        needsClarification: false,
        clarificationQuestion: '',
        replyText,
        conversationTitle: 'Upcoming Reminders',
        operations: [],
        v2Output: {
          actions: [
            {
              intent: 'query_reminders',
              entities: {},
              source_span: rawText,
              confidence: 0.95,
              needs_clarification: false,
              clarification_question: null,
            },
          ],
          needs_clarification: false,
          clarification_question: null,
        },
      },
    };
  }

  if (/\b(?:expense|expenses|spent|spend|kharch|kharcha|total|kitna|kitne)\b/i.test(lower)) {
    const row = db
      .prepare(`SELECT COUNT(*) AS cnt, COALESCE(SUM(amount), 0) AS total FROM expenses`)
      .get() as { cnt: number; total: number };
    const replyText =
      row.cnt === 0
        ? 'No expenses recorded yet.'
        : `Total recorded expenses across ${row.cnt} entries: ${defaultCurrency} ${Number(row.total).toFixed(2)}.`;
    return {
      ruleLabel: 'query_expenses',
      parsed: {
        transcript: rawText,
        reasoning: 'Computed expense total directly from SQLite.',
        needsClarification: false,
        clarificationQuestion: '',
        replyText,
        conversationTitle: 'Expense Summary',
        operations: [],
        v2Output: {
          actions: [
            {
              intent: 'query_expenses',
              entities: {},
              source_span: rawText,
              confidence: 0.95,
              needs_clarification: false,
              clarification_question: null,
            },
          ],
          needs_clarification: false,
          clarification_question: null,
        },
      },
    };
  }

  return null;
}

function tryKnowledgeBaseMultiOrCorrectionFallback(params: {
  rawText: string;
  kb: RetrievedKnowledgeContext;
  defaultCurrency: string;
  todayYmd: string;
  localTimeHm: string;
  timezoneOffsetMinutes: number;
  language: AppLanguage;
  recentActions?: RecentConversationActionHint[];
}): { parsed: GeminiParsedPayload; ruleLabel: string } | null {
  const raw = params.rawText.trim();
  if (!raw) return null;

  const currencyHit = tryDeterministicCurrencyQuery(
    params.kb.numberNormalizedText,
    params.defaultCurrency
  );
  if (currencyHit) {
    return { ruleLabel: 'currency_convert', parsed: currencyHit };
  }

  // A) Direct workspace read queries
  const queryHit = tryDeterministicWorkspaceQuery(raw, params.defaultCurrency);
  if (queryHit) return queryHit;

  // B) Repayment cue ("Rahul ne 500 wapas de diye", "Rahul repaid")
  if (/\b(?:repaid|returned|wapas|vapas|settled|paid\s+back)\b/i.test(raw)) {
    const firstWord = raw.split(/\s+/)[0]?.replace(/[^A-Za-z\u0900-\u0D7F]/g, '');
    const match = firstWord
      ? (db
          .prepare(
            `SELECT id, person, amount, currency FROM money_lent
             WHERE status = 'pending' AND LOWER(person) LIKE LOWER(?)
             ORDER BY id DESC LIMIT 1`
          )
          .get(`%${firstWord}%`) as { id: number; person: string; amount: number; currency: string } | undefined)
      : undefined;
    if (match) {
      return {
        ruleLabel: 'money_lent_repaid',
        parsed: {
          transcript: raw,
          reasoning: `Marked ${match.person}'s pending lending record as repaid.`,
          needsClarification: false,
          clarificationQuestion: '',
          replyText: `Marked ${match.person} (${match.currency} ${Number(match.amount).toFixed(2)}) as repaid.`,
          conversationTitle: `Repaid: ${match.person}`,
          operations: [{ type: 'money_lent_repaid', targetId: match.id, person: match.person }],
          v2Output: {
            actions: [
              {
                intent: 'record_repayment',
                entities: {
                  person: match.person,
                  amount_paise: Math.round(Number(match.amount) * 100),
                  currency: match.currency,
                  target_record_id: String(match.id),
                },
                source_span: raw,
                confidence: 0.94,
                needs_clarification: false,
                clarification_question: null,
              },
            ],
            needs_clarification: false,
            clarification_question: null,
          },
        },
      };
    }
  }

  // C) Cross-turn record update / correction ("Actually coffee was 150 not 120", "Auto ka kiraya 40 nahi 45 tha")
  if (params.kb.hasCorrectionCue || /\b(?:update|change|instead|nahi|not)\b/i.test(raw)) {
    const numbers = [...params.kb.numberNormalizedText.matchAll(/(?<![\p{L}\p{M}\p{N}])(\d+(?:\.\d+)?)(?![\p{L}\p{M}\p{N}])/gu)].map(
      (m) => Number(m[1])
    );
    const nahiPair = params.kb.numberNormalizedText.match(
      /(\d+(?:\.\d+)?)\s+(?:nahi|na)\s+(\d+(?:\.\d+)?)/i
    );
    const notPair = params.kb.numberNormalizedText.match(
      /(\d+(?:\.\d+)?)\s+not\s+(\d+(?:\.\d+)?)/i
    );
    const newAmount = nahiPair
      ? Number(nahiPair[2])
      : notPair
      ? Number(notPair[1])
      : numbers.length > 0
      ? numbers[0]
      : null;

    if (newAmount && Number.isFinite(newAmount) && newAmount > 0) {
      const recentExpenses = db
        .prepare(`SELECT id, item, amount FROM expenses ORDER BY id DESC LIMIT 6`)
        .all() as Array<{ id: number; item: string; amount: number }>;
      const lowerRaw = raw.toLowerCase();
      const matchedExp =
        recentExpenses.find((e) => lowerRaw.includes(e.item.toLowerCase())) ||
        recentExpenses[0];
      if (matchedExp) {
        return {
          ruleLabel: 'kb_correction_update',
          parsed: {
            transcript: raw,
            reasoning: `Updated existing "${matchedExp.item}" record in place to ${newAmount} without duplicating.`,
            needsClarification: false,
            clarificationQuestion: '',
            replyText: `Updated ${matchedExp.item} to ${params.defaultCurrency} ${newAmount.toFixed(2)}.`,
            conversationTitle: `Updated ${matchedExp.item}`,
            operations: [
              {
                type: 'expense_update',
                targetId: matchedExp.id,
                item: matchedExp.item,
                amount: newAmount,
                amountPaise: Math.round(newAmount * 100),
              },
            ],
            v2Output: {
              actions: [
                {
                  intent: 'update_expense',
                  entities: {
                    item_name: matchedExp.item,
                    canonical_item: matchedExp.item.toLowerCase(),
                    amount_paise: Math.round(newAmount * 100),
                    currency: params.defaultCurrency,
                    target_record_id: String(matchedExp.id),
                  },
                  source_span: raw,
                  confidence: 0.92,
                  needs_clarification: false,
                  clarification_question: null,
                },
              ],
              needs_clarification: false,
              clarification_question: null,
            },
          },
        };
      }
    }
  }

  // D) Ambiguity guardrail ("Rahul 500")
  const tokens = raw.split(/\s+/).filter(Boolean);
  if (tokens.length === 2 && /^[A-Za-z\u0900-\u0D7F]+$/u.test(tokens[0]) && /^\d+(?:\.\d+)?$/.test(tokens[1])) {
    const firstLower = tokens[0].toLowerCase();
    const isKnownAlias = params.kb.matchedLexicon.some(
      (l) => l.normalized_term === firstLower && (l.entry_type === 'category_alias' || l.entry_type === 'grocery_alias')
    );
    if (!isKnownAlias && !params.kb.inferredCategory) {
      const q = `Did you spend ${tokens[1]} on ${tokens[0]}, lend it to ${tokens[0]}, or receive repayment?`;
      return {
        ruleLabel: 'kb_ambiguity_clarify',
        parsed: {
          transcript: raw,
          reasoning: 'Matched ambiguity rule for person + amount without lending or spending verb.',
          needsClarification: true,
          clarificationQuestion: q,
          replyText: q,
          conversationTitle: `Clarify: ${raw}`,
          operations: [],
          v2Output: {
            actions: [
              {
                intent: 'unknown_or_clarify',
                entities: {
                  person: tokens[0],
                  amount_paise: Math.round(Number(tokens[1]) * 100),
                  currency: params.defaultCurrency,
                },
                source_span: raw,
                confidence: 0.65,
                needs_clarification: true,
                clarification_question: q,
              },
            ],
            needs_clarification: true,
            clarification_question: q,
          },
        },
      };
    }
  }

  // E) Full v2 segmented parser pass (fallback for multi-action utterances)
  const v2Retry = parseUtteranceV2Deterministically({
    rawText: raw,
    kb: params.kb,
    defaultCurrency: params.defaultCurrency,
    todayYmd: params.todayYmd,
    localTimeHm: params.localTimeHm,
    timezoneOffsetMinutes: params.timezoneOffsetMinutes,
    language: params.language,
    recentActions: params.recentActions,
  });
  if (v2Retry) {
    return {
      ruleLabel: v2Retry.ruleLabel,
      parsed: {
        transcript: v2Retry.transcript,
        reasoning: v2Retry.reasoning,
        needsClarification: v2Retry.needsClarification,
        clarificationQuestion: v2Retry.clarificationQuestion,
        replyText: v2Retry.replyText,
        conversationTitle: v2Retry.conversationTitle,
        operations: v2Retry.operations,
        v2Output: v2Retry.v2Output,
      },
    };
  }

  return null;
}

export async function processAssistantCommand(params: {
  text?: string;
  audioBase64?: string;
  audioMimeType?: string;
  source: ActionSource;
  conversationId?: number | null;
  language?: AppLanguage;
  timezone?: string;
  timezoneOffsetMinutes?: number;
  idempotencyKey?: string;
}): Promise<ProcessCommandResponse> {
  initKnowledgeBase();

  const cleanIdempotencyKey = params.idempotencyKey?.trim();
  if (cleanIdempotencyKey) {
    const cached = db
      .prepare(`SELECT response_json FROM idempotency_keys WHERE key = ?`)
      .get(cleanIdempotencyKey) as { response_json: string } | undefined;
    if (cached?.response_json) {
      try {
        return JSON.parse(cached.response_json) as ProcessCommandResponse;
      } catch {
        // fall through on malformed cache entry
      }
    }
  }

  const startedAt = Date.now();
  const profile = getProfile();
  const activeLanguage = params.language || profile.language || 'English';
  const defaultCurrency = profile.currency || 'INR';
  const nowDate = new Date();
  const now = nowDate.toISOString();
  const tzCtx = resolveTimezoneContext({
    requestedTimezone: params.timezone,
    requestedOffsetMinutes: params.timezoneOffsetMinutes,
    profileTimezone: profile.timezone,
    now: nowDate,
  });
  const activeTimezone = tzCtx.timezone;
  const activeOffsetMin = tzCtx.timezoneOffsetMinutes;
  const localTodayYmd = tzCtx.todayYmd;
  const localTimeHm = tzCtx.localTimeHm;
  const processSteps: ProcessTraceStep[] = [];

  let effectiveText = params.text?.trim() || '';
  let passAudioToParser = false;
  const hasGeminiKey = Boolean(process.env.GEMINI_API_KEY?.trim());

  if (effectiveText) {
    processSteps.push({
      content: `Read ${params.source} message`,
      status: 'completed',
    });
  } else if (params.audioBase64 && params.audioMimeType) {
    if (hasGeminiKey) {
      try {
        const transcribed = await transcribeAudioWithGemini35({
          audioBase64: params.audioBase64,
          audioMimeType: params.audioMimeType,
          language: activeLanguage,
        });
        if (transcribed) {
          effectiveText = transcribed;
          processSteps.push({
            content: 'Transcribed voice recording',
            status: 'completed',
          });
        } else {
          passAudioToParser = true;
          processSteps.push({
            content: 'Captured voice recording',
            status: 'completed',
          });
        }
      } catch {
        passAudioToParser = true;
        processSteps.push({
          content: 'Captured voice recording',
          status: 'completed',
        });
      }
    } else {
      passAudioToParser = true;
      processSteps.push({
        content: 'Captured voice recording',
        status: 'completed',
      });
    }
  }

  let conversationId = params.conversationId || null;
  const recentActionHints = getRecentActionHintsForConversation(conversationId);
  const knowledgeContext = retrieveKnowledgeContext(effectiveText, activeLanguage);

  const preCalc =
    !passAudioToParser && effectiveText
      ? parseLiveUtteranceDeterministically(effectiveText)
      : null;

  const currencyOnlyMatch =
    !passAudioToParser && effectiveText
      ? tryDeterministicCurrencyQuery(knowledgeContext.numberNormalizedText, defaultCurrency)
      : null;

  const fastDeterministicMatch =
    !passAudioToParser && !currencyOnlyMatch && effectiveText
      ? parseUtteranceV2Deterministically({
          rawText: effectiveText,
          kb: knowledgeContext,
          defaultCurrency,
          todayYmd: localTodayYmd,
          localTimeHm,
          timezoneOffsetMinutes: activeOffsetMin,
          nowMs: startedAt,
          language: activeLanguage,
          recentActions: recentActionHints,
        })
      : null;

  const FAST_MATH_BLOCK_RE =
    /\b(expense|spent|spend|kharch|kharida|liya|li|liye|bought|paid|pay|rupaye|rupees|rs|inr|usd|eur|lent|udhaar|udhar|borrow|diya|diye|repaid|settled|wapas|remind|reminder|yaad|kal|tomorrow|today|aaj|baje|alarm|am|pm|schedule|grocery|groceries|list|milk|doodh|bread|sabzi|egg|eggs|thought|note|idea|total|how much|kitna|kitne|what|kaun|kya|change|edit|update|delete|remove|cancel|hata|badal|fix|typo|convert)\b/i;

  const useFastMathPath = Boolean(
    !currencyOnlyMatch &&
      !fastDeterministicMatch &&
      preCalc &&
      preCalc.mathSteps.length >= 1 &&
      preCalc.mathEquation !== null &&
      preCalc.items.length === 0 &&
      preCalc.mathResultPaise !== null &&
      !FAST_MATH_BLOCK_RE.test(effectiveText)
  );

  const offlineFallbackMatch =
    !passAudioToParser &&
    !currencyOnlyMatch &&
    !useFastMathPath &&
    !fastDeterministicMatch &&
    effectiveText &&
    !hasGeminiKey
      ? tryKnowledgeBaseMultiOrCorrectionFallback({
          rawText: effectiveText,
          kb: knowledgeContext,
          defaultCurrency,
          todayYmd: localTodayYmd,
          localTimeHm,
          timezoneOffsetMinutes: activeOffsetMin,
          language: activeLanguage,
          recentActions: recentActionHints,
        })
      : null;

  let parsed: GeminiParsedPayload;
  let fastMathEquationOverride: string | null =
    fastDeterministicMatch?.mathEquation ?? null;

  if (currencyOnlyMatch) {
    processSteps.push({
      content: 'Converted currency deterministically',
      status: 'completed',
    });
    parsed = currencyOnlyMatch;
  } else if (fastDeterministicMatch) {
    processSteps.push({
      content: `Segmented ${fastDeterministicMatch.v2Output.actions.length} v2 action(s) (${fastDeterministicMatch.ruleLabel})`,
      status: 'completed',
    });
    parsed = {
      transcript: fastDeterministicMatch.transcript,
      reasoning: fastDeterministicMatch.reasoning,
      needsClarification: fastDeterministicMatch.needsClarification,
      clarificationQuestion: fastDeterministicMatch.clarificationQuestion,
      replyText: fastDeterministicMatch.replyText,
      conversationTitle: fastDeterministicMatch.conversationTitle,
      operations: fastDeterministicMatch.operations,
      v2Output: fastDeterministicMatch.v2Output,
    };
  } else if (useFastMathPath && preCalc && preCalc.mathResultPaise !== null) {
    const formattedResult = formatPaiseAmount(preCalc.mathResultPaise);
    const equation = preCalc.mathEquation || formattedResult;
    fastMathEquationOverride = equation;
    processSteps.push({
      content: `Evaluated calculation: ${equation}`,
      status: 'completed',
    });
    parsed = {
      transcript: effectiveText,
      reasoning: `Calculated ${preCalc.mathSteps.length} step(s) directly: ${equation}.`,
      needsClarification: false,
      clarificationQuestion: '',
      replyText: `${equation}`,
      conversationTitle: `Calc: ${formattedResult}`,
      operations: [],
      v2Output: {
        actions: [
          {
            intent: 'calculate',
            entities: { expression: effectiveText },
            source_span: effectiveText,
            confidence: 0.98,
            needs_clarification: false,
            clarification_question: null,
          },
        ],
        needs_clarification: false,
        clarification_question: null,
      },
    };
  } else if (offlineFallbackMatch) {
    processSteps.push({
      content: `Matched v2 knowledge-base rule (${offlineFallbackMatch.ruleLabel})`,
      status: 'completed',
    });
    parsed = offlineFallbackMatch.parsed;
  } else if (!hasGeminiKey) {
    processSteps.push({
      content: `Checked ${knowledgeContext.matchedLexicon.length} lexicon & ${knowledgeContext.ambiguityRules.length} ambiguity rules`,
      status: 'completed',
    });
    const guidance = passAudioToParser && !effectiveText
      ? 'Voice recording received, but cloud audio transcription requires GEMINI_API_KEY in AI Studio Settings > Secrets. Add GEMINI_API_KEY there and reload, or type your request below.'
      : 'Could not resolve this request unambiguously without AI parsing. Please phrase it clearly (for example: "Spent 120 on coffee", "100 + 50 - 20", "Remind me tomorrow at 8 am to take medicine", or "Add milk to grocery list").';
    parsed = {
      transcript: effectiveText || 'Voice audio',
      reasoning: 'Evaluated with local v2 knowledge base and deterministic rules (no AI key configured).',
      needsClarification: true,
      clarificationQuestion: guidance,
      replyText: guidance,
      conversationTitle: effectiveText ? effectiveText.slice(0, 36) : 'Voice check',
      operations: [],
      v2Output: {
        actions: [
          {
            intent: 'unknown_or_clarify',
            entities: {},
            source_span: effectiveText || 'Voice audio',
            confidence: 0.4,
            needs_clarification: true,
            clarification_question: guidance,
          },
        ],
        needs_clarification: true,
        clarification_question: guidance,
      },
    };
  } else {
    let recentContext = '';
    if (conversationId) {
      const ctx = getRecentConversationContext(conversationId);
      recentContext = ctx.contextText;
    }

    const workspaceSnapshot = buildWorkspaceSnapshot(defaultCurrency);
    processSteps.push({
      content: `Retrieved ${knowledgeContext.matchedLexicon.length} v2 lexicon & ${knowledgeContext.matchedMultiActionExamples.length} multi-action cues`,
      status: 'completed',
    });

    try {
      parsed = await parseInputWithGemini({
        text: effectiveText,
        audioBase64: passAudioToParser ? params.audioBase64 : undefined,
        audioMimeType: passAudioToParser ? params.audioMimeType : undefined,
        source: params.source,
        language: activeLanguage,
        currency: defaultCurrency,
        recentContext,
        workspaceSnapshot,
        knowledgeContext,
        timezone: activeTimezone,
        timezoneOffsetMinutes: activeOffsetMin,
      });

      processSteps.push({
        content:
          parsed.reasoning ||
          `Segmented ${parsed.v2Output.actions.length} v2 action(s) with schema validation`,
        status: 'completed',
      });
    } catch (geminiErr) {
      const kbEmergencyHit =
        !passAudioToParser && effectiveText
          ? tryKnowledgeBaseMultiOrCorrectionFallback({
              rawText: effectiveText,
              kb: knowledgeContext,
              defaultCurrency,
              todayYmd: localTodayYmd,
              localTimeHm,
              timezoneOffsetMinutes: activeOffsetMin,
              language: activeLanguage,
              recentActions: recentActionHints,
            })
          : null;
      if (kbEmergencyHit) {
        processSteps.push({
          content: `Matched v2 knowledge-base fallback (${kbEmergencyHit.ruleLabel})`,
          status: 'completed',
        });
        parsed = kbEmergencyHit.parsed;
      } else {
        throw geminiErr;
      }
    }
  }

  const safeOperations = sanitizeOperations(parsed.operations, localTodayYmd);
  // Rule 17: Clear actions execute even if another action in the same turn requires clarification
  const needsClarification = Boolean(parsed.needsClarification || parsed.v2Output?.needs_clarification);
  const clarificationQuestion = needsClarification
    ? parsed.clarificationQuestion ||
      parsed.v2Output?.clarification_question ||
      parsed.replyText ||
      'Could you please clarify?'
    : null;

  if (!conversationId) {
    const convTitle =
      parsed.conversationTitle ||
      (effectiveText || parsed.transcript).slice(0, 40) ||
      'Conversation';
    const info = db
      .prepare(
        `INSERT INTO conversations (title, language, created_at, updated_at) VALUES (?, ?, ?, ?)`
      )
      .run(convTitle, activeLanguage, now, now);
    conversationId = Number(info.lastInsertRowid);
  } else {
    db.prepare(`UPDATE conversations SET updated_at = ? WHERE id = ?`).run(now, conversationId);
  }

  const finalUserTranscript = effectiveText || parsed.transcript || '';
  const deterministicCalc = preCalc || parseLiveUtteranceDeterministically(finalUserTranscript);

  const userMsgInfo = db
    .prepare(
      `INSERT INTO messages (conversation_id, role, source, raw_text, transcript_language, needs_clarification, clarification_question, actions_json, trace_steps_json, created_at)
       VALUES (?, 'user', ?, ?, ?, 0, NULL, '[]', '[]', ?)`
    )
    .run(conversationId, params.source, finalUserTranscript, activeLanguage, now);
  const userMessageId = Number(userMsgInfo.lastInsertRowid);

  const assistantMsgInfo = db
    .prepare(
      `INSERT INTO messages (conversation_id, role, source, raw_text, transcript_language, needs_clarification, clarification_question, actions_json, trace_steps_json, created_at)
       VALUES (?, 'assistant', ?, '', ?, ?, ?, '[]', '[]', ?)`
    )
    .run(
      conversationId,
      params.source,
      activeLanguage,
      needsClarification ? 1 : 0,
      clarificationQuestion,
      now
    );
  const assistantMessageId = Number(assistantMsgInfo.lastInsertRowid);

  let executedActions: ExecutedActionRecord[] = [];
  if (safeOperations.length > 0) {
    executedActions = executeOperationsInTx({
      operations: safeOperations,
      conversationId,
      assistantMessageId,
      source: params.source,
      defaultCurrency,
      timezone: activeTimezone,
      timezoneOffsetMinutes: activeOffsetMin,
      rawInputText: finalUserTranscript,
      idempotencyPrefix: cleanIdempotencyKey
        ? `idem:${cleanIdempotencyKey}`
        : `msg:${conversationId}:${assistantMessageId}`,
    });

    for (const act of executedActions) {
      processSteps.push({
        content: `Confirmed saved (${act.targetSection.replace('_', ' ')}): ${act.summary}`,
        status: 'completed',
      });
    }
  } else if (!useFastMathPath) {
    processSteps.push({
      content: needsClarification
        ? 'Requested clarification before saving'
        : deterministicCalc.mathSteps.length > 0 && deterministicCalc.mathEquation
        ? `Calculated ${deterministicCalc.mathEquation}`
        : 'Prepared direct conversational response',
      status: 'completed',
    });
  }

  // Persist structured v2 intent tracking & integer-paise calculation entries
  const recordIntentAndCalcTx = db.transaction(() => {
    const v2ActionsToPersist = parsed.v2Output?.actions || [];
    if (v2ActionsToPersist.length > 0) {
      const insertIntent = db.prepare(
        `INSERT INTO recognized_intents (conversation_id, message_id, intent_type, entities_json, confidence, created_at)
         VALUES (?, ?, ?, ?, ?, ?)`
      );
      for (const act of v2ActionsToPersist) {
        insertIntent.run(
          conversationId,
          assistantMessageId,
          act.intent,
          JSON.stringify(act.entities),
          act.confidence ?? 1.0,
          now
        );
      }
    } else if (executedActions.length > 0) {
      const insertIntent = db.prepare(
        `INSERT INTO recognized_intents (conversation_id, message_id, intent_type, entities_json, confidence, created_at)
         VALUES (?, ?, ?, ?, 1.0, ?)`
      );
      for (const act of executedActions) {
        insertIntent.run(
          conversationId,
          assistantMessageId,
          act.actionType,
          JSON.stringify(act.editableFields),
          now
        );
      }
    } else if (deterministicCalc.mathSteps.length > 0 && !needsClarification) {
      db.prepare(
        `INSERT INTO recognized_intents (conversation_id, message_id, intent_type, entities_json, confidence, created_at)
         VALUES (?, ?, 'calculate', ?, 1.0, ?)`
      ).run(
        conversationId,
        assistantMessageId,
        JSON.stringify({
          equation: deterministicCalc.mathEquation,
          resultPaise: deterministicCalc.mathResultPaise,
        }),
        now
      );
    }

    if (
      !needsClarification &&
      (deterministicCalc.mathSteps.length > 0 || deterministicCalc.items.length > 0)
    ) {
      const insertCalc = db.prepare(
        `INSERT INTO calculation_entries (conversation_id, message_id, label, operator, amount_paise, is_expense, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`
      );
      for (const step of deterministicCalc.mathSteps) {
        insertCalc.run(
          conversationId,
          assistantMessageId,
          step.label || 'Calculation',
          step.operator,
          step.amountPaise,
          0,
          now
        );
      }
      for (const item of deterministicCalc.items) {
        insertCalc.run(
          conversationId,
          assistantMessageId,
          item.label,
          '+',
          item.amountPaise,
          item.kind === 'expense' ? 1 : 0,
          now
        );
      }
    }
  });
  recordIntentAndCalcTx();

  const replyText = buildConfirmedReplyText({
    executedActions,
    defaultCurrency,
    geminiReply: parsed.replyText,
    language: activeLanguage,
    mathEquation:
      fastMathEquationOverride ||
      (deterministicCalc.mathSteps.length > 0 ? deterministicCalc.mathEquation : null),
    needsClarification,
    clarificationQuestion,
  });

  const thinkingMs = Math.max(15, Date.now() - startedAt);
  const actionBreakdown =
    executedActions.length > 0
      ? executedActions
          .map((a) => `${a.targetSection.replace('_', ' ')}: ${a.summary}`)
          .join('; ')
      : '';
  const finalReasoning =
    parsed.reasoning && actionBreakdown
      ? `${parsed.reasoning}\n\nCommitted to SQLite: ${actionBreakdown}.`
      : parsed.reasoning ||
        (actionBreakdown
          ? `Identified and committed ${executedActions.length} update(s): ${actionBreakdown}.`
          : `Answered directly using your current ${defaultCurrency} workspace snapshot.`);

  db.prepare(
    `UPDATE messages SET raw_text = ?, actions_json = ?, trace_steps_json = ?, reasoning = ?, thinking_ms = ?, needs_clarification = ?, clarification_question = ? WHERE id = ?`
  ).run(
    replyText,
    JSON.stringify(executedActions),
    JSON.stringify(processSteps),
    finalReasoning,
    thinkingMs,
    needsClarification ? 1 : 0,
    clarificationQuestion,
    assistantMessageId
  );

  appendConversationContextCache(conversationId, [
    { role: 'user', raw_text: finalUserTranscript, actions_json: '[]' },
    { role: 'assistant', raw_text: replyText, actions_json: JSON.stringify(executedActions) },
  ]);

  const responsePayload: ProcessCommandResponse = {
    conversationId,
    userMessageId,
    assistantMessageId,
    transcript: finalUserTranscript,
    replyText,
    needsClarification,
    clarificationQuestion,
    actions: executedActions,
    v2Actions: parsed.v2Output?.actions,
    processSteps,
    reasoning: finalReasoning,
    thinkingMs,
  };

  if (cleanIdempotencyKey) {
    db.prepare(
      `INSERT OR REPLACE INTO idempotency_keys (key, response_json, created_at) VALUES (?, ?, ?)`
    ).run(cleanIdempotencyKey, JSON.stringify(responsePayload), now);
    pruneOldIdempotencyKeys();
  }

  return responsePayload;
}

export function updateExistingActionRecord(params: {
  targetSection: ActionTargetSection;
  recordId: number;
  assistantMessageId?: number;
  updates: {
    item?: string;
    amount?: number;
    currency?: string;
    category?: string;
    date?: string;
    title?: string;
    due_at?: string;
    quantity?: string;
    needed_date?: string;
    person?: string;
    content?: string;
    topic?: string;
  };
}): { updatedSummary: string; updatedFields: ExecutedActionRecord['editableFields'] } {
  const now = new Date().toISOString();
  let updatedSummary = '';
  const updatedFields: ExecutedActionRecord['editableFields'] = { ...params.updates };

  const runTx = db.transaction(() => {
    if (params.targetSection === 'expenses') {
      const existing = db.prepare(`SELECT * FROM expenses WHERE id = ?`).get(params.recordId) as
        | { item: string; amount: number; currency: string; category: string; date: string }
        | undefined;
      if (!existing) throw new Error('Expense record not found.');
      const nextItem = params.updates.item?.trim() || existing.item;
      const nextAmount =
        typeof params.updates.amount === 'number' && params.updates.amount > 0
          ? params.updates.amount
          : existing.amount;
      const nextCurrency = params.updates.currency?.trim().toUpperCase() || existing.currency;
      const nextCategory = params.updates.category?.trim() || existing.category;
      const nextDate = params.updates.date?.trim() || existing.date;

      db.prepare(
        `UPDATE expenses SET item = ?, amount = ?, currency = ?, category = ?, date = ?, updated_at = ? WHERE id = ?`
      ).run(nextItem, nextAmount, nextCurrency, nextCategory, nextDate, now, params.recordId);

      updatedSummary = `${nextItem} (${nextCurrency} ${Number(nextAmount).toFixed(2)})`;
      updatedFields.item = nextItem;
      updatedFields.amount = nextAmount;
      updatedFields.currency = nextCurrency;
      updatedFields.category = nextCategory;
      updatedFields.date = nextDate;
    } else if (params.targetSection === 'reminders') {
      const existing = db.prepare(`SELECT * FROM reminders WHERE id = ?`).get(params.recordId) as
        | { title: string; due_at: string }
        | undefined;
      if (!existing) throw new Error('Reminder record not found.');
      const nextTitle = params.updates.title?.trim() || existing.title;
      const nextDue =
        params.updates.due_at && !Number.isNaN(Date.parse(params.updates.due_at))
          ? new Date(params.updates.due_at).toISOString()
          : existing.due_at;

      db.prepare(
        `UPDATE reminders SET title = ?, due_at = ?, notified_at = NULL, updated_at = ? WHERE id = ?`
      ).run(nextTitle, nextDue, now, params.recordId);
      updatedSummary = nextTitle;
      updatedFields.title = nextTitle;
      updatedFields.due_at = nextDue;
    } else if (params.targetSection === 'grocery') {
      const existing = db
        .prepare(`SELECT item, quantity, needed_date, category FROM groceries WHERE id = ?`)
        .get(params.recordId) as
        | { item: string; quantity: string; needed_date: string | null; category: string }
        | undefined;
      if (!existing) throw new Error('Grocery record not found.');
      const nextItem = params.updates.item?.trim() || existing.item;
      const nextQty =
        params.updates.quantity !== undefined ? params.updates.quantity.trim() : existing.quantity;
      const nextNeededDate =
        params.updates.needed_date !== undefined
          ? params.updates.needed_date.trim() || null
          : existing.needed_date;
      const nextCategory = params.updates.category?.trim() || existing.category || 'Groceries';

      db.prepare(
        `UPDATE groceries SET item = ?, quantity = ?, needed_date = ?, category = ?, updated_at = ? WHERE id = ?`
      ).run(nextItem, nextQty, nextNeededDate, nextCategory, now, params.recordId);
      updatedSummary = nextQty ? `${nextItem} (${nextQty})` : nextItem;
      updatedFields.item = nextItem;
      updatedFields.quantity = nextQty;
      updatedFields.needed_date = nextNeededDate || undefined;
      updatedFields.category = nextCategory;
    } else if (params.targetSection === 'money_lent') {
      const existing = db.prepare(`SELECT * FROM money_lent WHERE id = ?`).get(params.recordId) as
        | { person: string; amount: number; currency: string; date: string }
        | undefined;
      if (!existing) throw new Error('Money lent record not found.');
      const nextPerson = params.updates.person?.trim() || existing.person;
      const nextAmount =
        typeof params.updates.amount === 'number' && params.updates.amount > 0
          ? params.updates.amount
          : existing.amount;
      const nextCurrency = params.updates.currency?.trim().toUpperCase() || existing.currency;
      const nextDate = params.updates.date?.trim() || existing.date;

      db.prepare(
        `UPDATE money_lent SET person = ?, amount = ?, currency = ?, date = ?, updated_at = ? WHERE id = ?`
      ).run(nextPerson, nextAmount, nextCurrency, nextDate, now, params.recordId);

      updatedSummary = `${nextPerson} (${nextCurrency} ${Number(nextAmount).toFixed(2)})`;
      updatedFields.person = nextPerson;
      updatedFields.amount = nextAmount;
      updatedFields.currency = nextCurrency;
      updatedFields.date = nextDate;
    } else if (params.targetSection === 'thoughts') {
      const existing = db.prepare(`SELECT * FROM thoughts WHERE id = ?`).get(params.recordId) as
        | { content: string; topic: string }
        | undefined;
      if (!existing) throw new Error('Thought record not found.');
      const nextContent = params.updates.content?.trim() || existing.content;
      const nextTopic = params.updates.topic?.trim() || existing.topic;

      db.prepare(`UPDATE thoughts SET content = ?, topic = ?, updated_at = ? WHERE id = ?`).run(
        nextContent,
        nextTopic,
        now,
        params.recordId
      );
      updatedSummary = nextContent;
      updatedFields.content = nextContent;
      updatedFields.topic = nextTopic;
    }

    db.prepare(`UPDATE activity_log SET summary = ? WHERE target_section = ? AND target_id = ?`).run(
      updatedSummary,
      params.targetSection,
      params.recordId
    );

    // Record user correction and reinforce learned vocabulary/category preference
    const origTerm =
      params.updates.item ||
      params.updates.person ||
      params.updates.title ||
      params.updates.content ||
      '';
    if (origTerm || updatedSummary) {
      db.prepare(
        `INSERT INTO user_corrections (original_text, corrected_text, target_section, record_id, created_at)
         VALUES (?, ?, ?, ?, ?)`
      ).run(origTerm || params.targetSection, updatedSummary, params.targetSection, params.recordId, now);

      const vocabKey = (updatedFields.item || updatedFields.person || '').trim().toLowerCase();
      if (vocabKey) {
        db.prepare(
          `INSERT INTO user_vocabulary (term, canonical_value, target_section, preferred_category, usage_count, updated_at)
           VALUES (?, ?, ?, ?, 1, ?)
           ON CONFLICT(term, target_section) DO UPDATE SET
             canonical_value = excluded.canonical_value,
             preferred_category = CASE WHEN excluded.preferred_category != '' THEN excluded.preferred_category ELSE user_vocabulary.preferred_category END,
             usage_count = user_vocabulary.usage_count + 1,
             updated_at = excluded.updated_at`
        ).run(
          vocabKey,
          (updatedFields.item || updatedFields.person || vocabKey).trim(),
          params.targetSection,
          updatedFields.category || '',
          now
        );
      }
    }

    if (params.assistantMessageId) {
      const msgRow = db
        .prepare(`SELECT actions_json FROM messages WHERE id = ?`)
        .get(params.assistantMessageId) as { actions_json: string } | undefined;
      if (msgRow) {
        try {
          const actions = JSON.parse(msgRow.actions_json) as ExecutedActionRecord[];
          const nextActions = actions.map((a) =>
            a.targetSection === params.targetSection && a.recordId === params.recordId
              ? {
                  ...a,
                  summary: updatedSummary,
                  editableFields: { ...a.editableFields, ...updatedFields },
                }
              : a
          );
          db.prepare(`UPDATE messages SET actions_json = ? WHERE id = ?`).run(
            JSON.stringify(nextActions),
            params.assistantMessageId
          );
        } catch {
          // Ignore malformed JSON on legacy message
        }
      }
    }
  });

  runTx();
  return { updatedSummary, updatedFields };
}

export function executeLiveToolOperations(params: {
  operations: ParsedOperation[];
  conversationId?: number | null;
  userText?: string;
  replyText?: string;
  language?: AppLanguage;
  timezone?: string;
  timezoneOffsetMinutes?: number;
}): {
  conversationId: number;
  assistantMessageId: number;
  executedActions: ExecutedActionRecord[];
  confirmationText: string;
} {
  initKnowledgeBase();
  const profile = getProfile();
  const activeLanguage = params.language || profile.language || 'English';
  const defaultCurrency = profile.currency || 'INR';
  const nowDate = new Date();
  const now = nowDate.toISOString();
  const tzCtx = resolveTimezoneContext({
    requestedTimezone: params.timezone,
    requestedOffsetMinutes: params.timezoneOffsetMinutes,
    profileTimezone: profile.timezone,
    now: nowDate,
  });

  let conversationId = params.conversationId || null;
  if (!conversationId) {
    const convTitle = (params.userText || 'Live Talk').slice(0, 40);
    const info = db
      .prepare(
        `INSERT INTO conversations (title, language, created_at, updated_at) VALUES (?, ?, ?, ?)`
      )
      .run(convTitle, activeLanguage, now, now);
    conversationId = Number(info.lastInsertRowid);
  } else {
    db.prepare(`UPDATE conversations SET updated_at = ? WHERE id = ?`).run(now, conversationId);
  }

  if (params.userText?.trim()) {
    db.prepare(
      `INSERT INTO messages (conversation_id, role, source, raw_text, transcript_language, needs_clarification, clarification_question, actions_json, trace_steps_json, created_at)
       VALUES (?, 'user', 'voice', ?, ?, 0, NULL, '[]', '[]', ?)`
    ).run(conversationId, params.userText.trim(), activeLanguage, now);
  }

  const assistantMsgInfo = db
    .prepare(
      `INSERT INTO messages (conversation_id, role, source, raw_text, transcript_language, needs_clarification, clarification_question, actions_json, trace_steps_json, created_at)
       VALUES (?, 'assistant', 'voice', '', ?, 0, NULL, '[]', '[]', ?)`
    )
    .run(conversationId, activeLanguage, now);
  const assistantMessageId = Number(assistantMsgInfo.lastInsertRowid);

  const safeOperations = sanitizeOperations(params.operations || [], tzCtx.todayYmd);
  const executedActions =
    safeOperations.length > 0
      ? executeOperationsInTx({
          operations: safeOperations,
          conversationId,
          assistantMessageId,
          source: 'voice',
          defaultCurrency,
          timezone: tzCtx.timezone,
          timezoneOffsetMinutes: tzCtx.timezoneOffsetMinutes,
          rawInputText: params.userText,
        })
      : [];

  if (executedActions.length > 0) {
    const insertIntent = db.prepare(
      `INSERT INTO recognized_intents (conversation_id, message_id, intent_type, entities_json, confidence, created_at)
       VALUES (?, ?, ?, ?, 1.0, ?)`
    );
    for (const act of executedActions) {
      insertIntent.run(
        conversationId,
        assistantMessageId,
        act.actionType,
        JSON.stringify(act.editableFields),
        now
      );
    }
  }

  const confirmationText = buildConfirmedReplyText({
    executedActions,
    defaultCurrency,
    geminiReply: params.replyText || '',
    language: activeLanguage,
  });

  db.prepare(`UPDATE messages SET raw_text = ?, actions_json = ? WHERE id = ?`).run(
    confirmationText,
    JSON.stringify(executedActions),
    assistantMessageId
  );

  appendConversationContextCache(conversationId, [
    ...(params.userText?.trim()
      ? [{ role: 'user', raw_text: params.userText.trim(), actions_json: '[]' }]
      : []),
    {
      role: 'assistant',
      raw_text: confirmationText,
      actions_json: JSON.stringify(executedActions),
    },
  ]);

  return {
    conversationId,
    assistantMessageId,
    executedActions,
    confirmationText,
  };
}
