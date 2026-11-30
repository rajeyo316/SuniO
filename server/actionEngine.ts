import {
  bumpSyncRevision,
  db,
  getProfile,
  listExpenses,
  listGroceries,
  listMoneyLent,
  listReminders,
  listThoughts,
  pruneOldIdempotencyKeys,
  recordSyncTombstone,
} from './db.ts';
import {
  initKnowledgeBase,
  retrieveKnowledgeContext,
  type RetrievedKnowledgeContext,
} from './knowledgeBase.ts';
import {
  getConfiguredDocumentModel,
  getConfiguredIntentModel,
  getRelevantContextFromDb,
  hasConfiguredGeminiApiKey,
  invalidateWorkspaceContextCache,
  transcribeAudioWithGemini,
  understandConversationWithGemini,
  type DocumentQualityAssessment,
  type StructuredConversationAction,
} from './conversationIntelligence.ts';
import {
  findActiveDuplicateDocument,
  sanitizeUserFacingText,
  saveProcessedDocumentMetadata,
  validateAndInspectAttachments,
  type ValidatedAttachment,
} from './documentSecurity.ts';
import { scheduleReminderNotification } from './notifications.ts';
import { isServerlessRuntime } from './runtimeEnv.ts';
import {
  evaluateCalcSteps,
  formatPaiseAmount,
  parseLiveUtteranceDeterministically,
} from '../src/lib/liveCalculator.ts';
import {
  mapV2CategoryToUiCategory,
  normalizeExpenseUiCategory,
  normalizeV2Category,
  parseSmartReminderTime,
  parseUtteranceV2Deterministically,
  resolveTimezoneContext,
  type SunioV2ParserOutput,
  type DeterministicOperation,
  type PendingClarificationHint,
  type RecentConversationActionHint,
} from './deterministicParser.ts';
import {
  bumpLearningMemoryUsage,
  logIntelligencePipelineRun,
  recordConfirmedLearningMemory,
  recordCorrectionLearningMemory,
  resolveActiveUserKey,
  retrieveRelevantLearningMemory,
} from './learningMemory.ts';
import { resolveExpenseQuantityAndPrice, type PriceMode } from './quantityPriceResolver.ts';
import type {
  ActionSource,
  ActionTargetSection,
  AppLanguage,
  AssistantAttachmentInput,
  BackgroundJobStatus,
  DocumentProcessingStatus,
  ExecutedActionRecord,
  PendingConfirmResultItem,
  PendingReviewStatus,
  ProcessCommandResponse,
  ProcessTraceStep,
  ReviewActionDraft,
  WorkspaceUpdates,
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

function formatCurrencyForSummary(currency?: string | null): string {
  const clean = (currency || '').trim().toUpperCase();
  return !clean || clean === 'INR' ? 'Rs' : clean;
}

function formatCurrencySymbolForPreview(currency?: string | null): string {
  const clean = (currency || '').trim().toUpperCase();
  return !clean || clean === 'INR' ? '₹' : `${clean} `;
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

type ParsedOperation = DeterministicOperation;

interface GeminiParsedPayload {
  transcript: string;
  reasoning: string;
  needsClarification: boolean;
  clarificationQuestion: string;
  replyText: string;
  conversationTitle: string;
  operations: ParsedOperation[];
  v2Output: SunioV2ParserOutput;
  structuredActions?: StructuredConversationAction[];
  modelUsed?: string;
  intentParsingMs?: number;
  documentQuality?: DocumentQualityAssessment | null;
  documentSummary?: string | null;
  documentStatus?: DocumentProcessingStatus;
  reviewItems?: ReviewActionDraft[];
}

const WORKSPACE_SNAPSHOT_CACHE_TTL_MS = 30_000;
const workspaceSnapshotCache = new Map<string, { snapshot: string; loadedAt: number }>();

export function invalidateWorkspaceSnapshotCache(): void {
  workspaceSnapshotCache.clear();
}

export function getWorkspaceSnapshotWithCache(defaultCurrency: string): {
  snapshot: string;
  cacheHit: boolean;
} {
  const cached = workspaceSnapshotCache.get(defaultCurrency);
  const now = Date.now();
  if (cached && now - cached.loadedAt < WORKSPACE_SNAPSHOT_CACHE_TTL_MS) {
    return { snapshot: cached.snapshot, cacheHit: true };
  }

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

  const snapshot = JSON.stringify({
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

  workspaceSnapshotCache.set(defaultCurrency, { snapshot, loadedAt: now });
  return { snapshot, cacheHit: false };
}

export function buildWorkspaceSnapshot(defaultCurrency: string): string {
  return getWorkspaceSnapshotWithCache(defaultCurrency).snapshot;
}

export async function transcribeAudioWithGemini35(params: {
  audioBase64: string;
  audioMimeType: string;
  language?: AppLanguage;
}): Promise<string> {
  const result = await transcribeAudioWithGemini(params);
  return result.transcript;
}

function sanitizeOperations(
  ops: ParsedOperation[],
  fallbackYmd: string
): ParsedOperation[] {
  const oneHourLaterIso = new Date(Date.now() + 60 * 60 * 1000).toISOString();
  const valid: ParsedOperation[] = [];
  for (const op of ops) {
    if (
      (op.unitPricePaise ||
        (typeof op.unitPrice === 'number' && Number.isFinite(op.unitPrice) && op.unitPrice > 0)) &&
      typeof op.unitQuantity === 'number' &&
      Number.isFinite(op.unitQuantity) &&
      op.unitQuantity > 0 &&
      op.priceMode !== 'total'
    ) {
      const unitPaise = op.unitPricePaise ?? Math.round((op.unitPrice ?? 0) * 100);
      op.unitPricePaise = unitPaise;
      op.unitPrice = Number((unitPaise / 100).toFixed(2));
      op.amountPaise = Math.round(op.unitQuantity * unitPaise);
      op.amount = Number((op.amountPaise / 100).toFixed(2));
      op.priceMode = 'unit';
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

  recordCorrectionLearningMemory({
    originalPhrase: params.rawInputText || params.targetSection,
    correctedSummary: params.correctedSummary,
    targetSection: params.targetSection,
    userShorthand: key,
    category: params.preferredCategory,
    extractedEntities: {
      vocabKey: key,
      canonicalValue: params.canonicalValue,
      recordId: params.recordId,
    },
  });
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

  const getCommittedRecord = (
    idx: number,
    op: ParsedOperation
  ): ExecutedActionRecord | null => {
    if (!params.idempotencyPrefix) return null;
    const hit = db
      .prepare(`SELECT target_section, record_id FROM action_idempotency WHERE action_key = ?`)
      .get(`${params.idempotencyPrefix}::${idx}`) as
      | { target_section: ActionTargetSection; record_id: number }
      | undefined;
    if (!hit) return null;
    const tableMap: Record<ActionTargetSection, string> = {
      expenses: 'expenses',
      reminders: 'reminders',
      grocery: 'groceries',
      money_lent: 'money_lent',
      thoughts: 'thoughts',
    };
    const tbl = tableMap[hit.target_section];
    if (!tbl) return null;
    const row = db.prepare(`SELECT * FROM ${tbl} WHERE id = ?`).get(hit.record_id) as
      | Record<string, unknown>
      | undefined;
    if (!row) return null;
    const label = String(row.item ?? row.title ?? row.person ?? row.content ?? op.item ?? op.title ?? 'Item');
    const summary =
      typeof row.amount === 'number'
        ? `${label} (${formatCurrencyForSummary(String(row.currency || params.defaultCurrency))} ${Number(row.amount).toFixed(2)})`
        : label;
    return {
      id: `act-${params.assistantMessageId}-${idx}`,
      actionType: op.type,
      targetSection: hit.target_section,
      recordId: hit.record_id,
      summary,
      editableFields: {
        ...(typeof row.item === 'string' ? { item: row.item } : {}),
        ...(typeof row.title === 'string' ? { title: row.title } : {}),
        ...(typeof row.person === 'string' ? { person: row.person } : {}),
        ...(typeof row.content === 'string' ? { content: row.content } : {}),
        ...(typeof row.amount === 'number' ? { amount: row.amount } : {}),
        ...(typeof row.currency === 'string' ? { currency: row.currency } : {}),
        ...(typeof row.category === 'string' ? { category: row.category } : {}),
        ...(typeof row.date === 'string' ? { date: row.date } : {}),
        ...(typeof row.due_at === 'string' ? { due_at: row.due_at } : {}),
      },
    };
  };

  const runTx = db.transaction(() => {
    for (let idx = 0; idx < params.operations.length; idx++) {
      const op = params.operations[idx];
      const existingCommitted = getCommittedRecord(idx, op);
      if (existingCommitted) {
        executed.push(existingCommitted);
        continue;
      }

      if (op.type === 'expense_add' && op.item && op.amount) {
        const currency = (op.currency || params.defaultCurrency || 'INR').toUpperCase();
        const category = normalizeExpenseUiCategory(op.category, op.item);
        const date = validateAndNormalizeDate(op.date, today);
        const expenseTime =
          op.expense_time?.trim() || localNow.toISOString().slice(11, 16);
        const unitQty =
          typeof op.unitQuantity === 'number' && Number.isFinite(op.unitQuantity) && op.unitQuantity > 0
            ? op.unitQuantity
            : null;
        const unitStr = typeof op.unit === 'string' ? op.unit.trim() : '';
        const unitPricePaise =
          op.priceMode !== 'total'
            ? typeof op.unitPricePaise === 'number' &&
              Number.isFinite(op.unitPricePaise) &&
              op.unitPricePaise > 0
              ? Math.round(op.unitPricePaise)
              : typeof op.unitPrice === 'number' &&
                Number.isFinite(op.unitPrice) &&
                op.unitPrice > 0
              ? Math.round(op.unitPrice * 100)
              : null
            : null;
        const unitPriceVal =
          unitPricePaise !== null ? Number((unitPricePaise / 100).toFixed(2)) : null;
        const priceMode: PriceMode = op.priceMode ?? (unitPricePaise ? 'unit' : 'total');
        const fallbackAmountPaise = Number.isFinite(Number(op.amount))
          ? Math.round(Number(op.amount) * 100)
          : 0;
        const amountPaise =
          priceMode === 'unit' && unitPricePaise && unitQty
            ? Math.round(unitQty * unitPricePaise)
            : typeof op.amountPaise === 'number' && Number.isFinite(op.amountPaise)
            ? Math.round(op.amountPaise)
            : fallbackAmountPaise;
        const amountVal = Number((amountPaise / 100).toFixed(2));
        const canonicalItem =
          op.canonicalItem ??
          (op.item.trim() === 'Unspecified' ? '' : op.item.trim().toLowerCase());
        const recentCutoff = new Date(nowDate.getTime() - 15000).toISOString();
        const duplicateExpense = db
          .prepare(
            `SELECT id, item, amount, currency, category, date, quantity, unit, unit_price, price_mode FROM expenses
             WHERE COALESCE(message_id, 0) != ?
               AND LOWER(TRIM(item)) = LOWER(TRIM(?))
               AND ABS(amount - ?) < 0.01
               AND date = ?
               AND created_at >= ?
             ORDER BY id DESC LIMIT 1`
          )
          .get(params.assistantMessageId, op.item.trim(), amountVal, date, recentCutoff) as
          | {
              id: number;
              item: string;
              amount: number;
              currency: string;
              category: string;
              date: string;
              quantity: number | null;
              unit: string | null;
              unit_price: number | null;
              price_mode: PriceMode | null;
            }
          | undefined;

        if (duplicateExpense) {
          checkAndRecordIdempotency(idx, 'expenses', duplicateExpense.id);
          executed.push({
            id: `act-${params.assistantMessageId}-${idx}`,
            actionType: 'expense_add',
            targetSection: 'expenses',
            recordId: duplicateExpense.id,
            summary: `${duplicateExpense.item} (${formatCurrencyForSummary(duplicateExpense.currency)} ${Number(duplicateExpense.amount).toFixed(2)})`,
            editableFields: {
              item: duplicateExpense.item,
              amount: Number(duplicateExpense.amount),
              currency: duplicateExpense.currency,
              category: duplicateExpense.category,
              date: duplicateExpense.date,
              unitQuantity: duplicateExpense.quantity,
              unit: duplicateExpense.unit || undefined,
              unitPrice: duplicateExpense.unit_price,
              priceMode: duplicateExpense.price_mode || undefined,
            },
          });
          continue;
        }

        const info = db
          .prepare(
            `INSERT INTO expenses (conversation_id, message_id, item, canonical_item, amount, amount_paise, unit_price, unit_price_paise, price_mode, currency, category, quantity, unit, date, expense_time, notes, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
          )
          .run(
            params.conversationId ?? null,
            params.assistantMessageId ?? null,
            op.item.trim(),
            canonicalItem || '',
            amountVal,
            amountPaise,
            unitPriceVal,
            unitPricePaise,
            priceMode || 'total',
            currency,
            category,
            unitQty,
            unitStr,
            date,
            expenseTime,
            op.notes?.trim() || '',
            now,
            now
          );
        const recordId = Number(info.lastInsertRowid);
        checkAndRecordIdempotency(idx, 'expenses', recordId);
        const summary = `${op.item.trim()} (${formatCurrencyForSummary(currency)} ${amountVal.toFixed(2)})`;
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
            amount: amountVal,
            currency,
            category,
            date,
            unitQuantity: unitQty,
            unit: unitStr || undefined,
            unitPrice: unitPriceVal,
            priceMode,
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
            unit_price: number | null;
            unit_price_paise: number | null;
            price_mode: PriceMode | null;
            quantity: number | null;
            unit: string | null;
            currency: string;
            category: string;
            date: string;
          };
          const nextItem = op.item?.trim() || existing.item;
          const nextCanon = op.canonicalItem?.trim() || existing.canonical_item || nextItem.toLowerCase();
          const nextQty =
            typeof op.unitQuantity === 'number' && Number.isFinite(op.unitQuantity) && op.unitQuantity > 0
              ? op.unitQuantity
              : existing.quantity;
          const nextUnit = op.unit !== undefined ? op.unit.trim() : existing.unit || '';
          const nextPriceMode: PriceMode = op.priceMode ?? existing.price_mode ?? 'total';
          const nextUnitPricePaise =
            nextPriceMode === 'total'
              ? null
              : typeof op.unitPricePaise === 'number' && op.unitPricePaise > 0
              ? Math.round(op.unitPricePaise)
              : typeof op.unitPrice === 'number' && Number.isFinite(op.unitPrice) && op.unitPrice > 0
              ? Math.round(op.unitPrice * 100)
              : existing.unit_price_paise;
          const nextUnitPrice = nextUnitPricePaise ? Number((nextUnitPricePaise / 100).toFixed(2)) : null;
          const nextPaise =
            nextPriceMode === 'unit' && nextUnitPricePaise && nextQty
              ? Math.round(nextQty * nextUnitPricePaise)
              : typeof op.amountPaise === 'number' && op.amountPaise > 0
              ? op.amountPaise
              : typeof op.amount === 'number' && op.amount > 0
              ? Math.round(Number(op.amount) * 100)
              : existing.amount_paise ?? Math.round(existing.amount * 100);
          const nextAmount = Number((nextPaise / 100).toFixed(2));
          const nextCurrency = (op.currency || existing.currency).toUpperCase();
          const nextCat = op.category?.trim()
            ? normalizeExpenseUiCategory(op.category, nextItem)
            : normalizeExpenseUiCategory(existing.category, nextItem);
          const nextDate = validateAndNormalizeDate(op.date, existing.date);
          db.prepare(
            `UPDATE expenses SET item = ?, canonical_item = ?, amount = ?, amount_paise = ?, unit_price = ?, unit_price_paise = ?, price_mode = ?, quantity = ?, unit = ?, currency = ?, category = ?, date = ?, updated_at = ? WHERE id = ?`
          ).run(
            nextItem,
            nextCanon,
            nextAmount,
            nextPaise,
            nextUnitPrice,
            nextUnitPricePaise,
            nextPriceMode,
            nextQty,
            nextUnit,
            nextCurrency,
            nextCat,
            nextDate,
            now,
            id
          );
          checkAndRecordIdempotency(idx, 'expenses', id);
          const summary = `Updated: ${nextItem} (${formatCurrencyForSummary(nextCurrency)} ${nextAmount.toFixed(2)})`;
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
              unitQuantity: nextQty,
              unit: nextUnit || undefined,
              unitPrice: nextUnitPrice,
              priceMode: nextPriceMode,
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
          recordSyncTombstone('expenses', id);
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
        const isAllDayInt = op.isAllDay ? 1 : 0;

        // Duplicate prevention: match upcoming reminder with same title within ±90 seconds
        const duplicate = db
          .prepare(
            `SELECT id, title, due_at, is_all_day FROM reminders
             WHERE status = 'upcoming'
               AND LOWER(TRIM(title)) = LOWER(TRIM(?))
               AND ABS((julianday(due_at) - julianday(?)) * 86400.0) <= 90.0
             ORDER BY id DESC LIMIT 1`
          )
          .get(cleanTitle, dueIso) as
          | { id: number; title: string; due_at: string; is_all_day?: number }
          | undefined;

        if (duplicate) {
          checkAndRecordIdempotency(idx, 'reminders', duplicate.id);
          executed.push({
            id: `act-${params.assistantMessageId}-${idx}`,
            actionType: 'reminder_add',
            targetSection: 'reminders',
            recordId: duplicate.id,
            summary: `${duplicate.title} (already scheduled)`,
            editableFields: {
              title: duplicate.title,
              due_at: duplicate.due_at,
              is_all_day: Boolean(duplicate.is_all_day),
            },
          });
        } else {
          const info = db
            .prepare(
              `INSERT INTO reminders (conversation_id, message_id, title, due_at, is_all_day, timezone, timezone_offset_minutes, status, source, created_at, updated_at)
               VALUES (?, ?, ?, ?, ?, ?, ?, 'upcoming', ?, ?, ?)`
            )
            .run(
              params.conversationId ?? null,
              params.assistantMessageId ?? null,
              cleanTitle,
              dueIso,
              isAllDayInt,
              params.timezone || 'UTC',
              Number.isFinite(params.timezoneOffsetMinutes) ? params.timezoneOffsetMinutes : 0,
              params.source || 'text',
              now,
              now
            );
          const recordId = Number(info.lastInsertRowid);
          checkAndRecordIdempotency(idx, 'reminders', recordId);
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
              is_all_day: Boolean(op.isAllDay),
            },
          });
        }
      } else if (op.type === 'reminder_update') {
        const id = findRecordId('reminders', op.targetId, op.matchQuery || op.title);
        if (id) {
          const existing = db
            .prepare(`SELECT title, due_at, is_all_day FROM reminders WHERE id = ?`)
            .get(id) as {
            title: string;
            due_at: string;
            is_all_day?: number;
          };
          const nextTitle = op.title?.trim() || existing.title;
          const nextDue = validateAndNormalizeDueAt(op.due_at, existing.due_at);
          const nextAllDay =
            op.isAllDay !== undefined ? (op.isAllDay ? 1 : 0) : (existing.is_all_day ?? 0);
          db.prepare(
            `UPDATE reminders SET title = ?, due_at = ?, is_all_day = ?, notified_at = NULL, updated_at = ? WHERE id = ?`
          ).run(nextTitle, nextDue, nextAllDay, now, id);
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
            editableFields: { title: nextTitle, due_at: nextDue, is_all_day: Boolean(nextAllDay) },
          });
        }
      } else if (op.type === 'reminder_delete') {
        const id = findRecordId('reminders', op.targetId, op.matchQuery || op.title);
        if (id) {
          const existing = db.prepare(`SELECT title FROM reminders WHERE id = ?`).get(id) as {
            title: string;
          };
          db.prepare(`DELETE FROM reminders WHERE id = ?`).run(id);
          recordSyncTombstone('reminders', id);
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
        const existingGrocery = db
          .prepare(
            `SELECT id, item, quantity, needed_date, category FROM groceries
             WHERE completed = 0 AND LOWER(TRIM(item)) = LOWER(TRIM(?))
             ORDER BY id DESC LIMIT 1`
          )
          .get(op.item.trim()) as
          | { id: number; item: string; quantity: string; needed_date: string | null; category: string }
          | undefined;

        if (existingGrocery) {
          const nextQty = qty || existingGrocery.quantity;
          const nextNeeded = neededDate || existingGrocery.needed_date;
          if (nextQty !== existingGrocery.quantity || nextNeeded !== existingGrocery.needed_date) {
            db.prepare(
              `UPDATE groceries SET quantity = ?, needed_date = ?, updated_at = ? WHERE id = ?`
            ).run(nextQty, nextNeeded, now, existingGrocery.id);
          }
          checkAndRecordIdempotency(idx, 'grocery', existingGrocery.id);
          const summary = nextQty ? `${existingGrocery.item} (${nextQty})` : existingGrocery.item;
          executed.push({
            id: `act-${params.assistantMessageId}-${idx}`,
            actionType: 'grocery_add',
            targetSection: 'grocery',
            recordId: existingGrocery.id,
            summary,
            editableFields: {
              item: existingGrocery.item,
              quantity: nextQty,
              needed_date: nextNeeded || undefined,
              category: existingGrocery.category || category,
            },
          });
          continue;
        }

        const info = db
          .prepare(
            `INSERT INTO groceries (conversation_id, message_id, item, canonical_item, quantity, quantity_value, unit, needed_date, category, completed, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)`
          )
          .run(
            params.conversationId ?? null,
            params.assistantMessageId ?? null,
            op.item.trim(),
            canonicalItem || '',
            qty,
            typeof op.quantityValue === 'number' && Number.isFinite(op.quantityValue)
              ? op.quantityValue
              : null,
            typeof op.unit === 'string' ? op.unit.trim() : '',
            neededDate ?? null,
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
          const existing = db
            .prepare(`SELECT item, quantity, needed_date FROM groceries WHERE id = ?`)
            .get(id) as {
            item: string;
            quantity: string;
            needed_date: string | null;
          };
          const nextItem = op.item?.trim() || existing.item;
          const nextQty = op.quantity !== undefined ? op.quantity.trim() : existing.quantity;
          const nextNeededDate =
            op.needed_date !== undefined ? op.needed_date : existing.needed_date;
          db.prepare(
            `UPDATE groceries SET item = ?, quantity = ?, needed_date = ?, updated_at = ? WHERE id = ?`
          ).run(nextItem, nextQty, nextNeededDate, now, id);
          const summaryParts = [nextItem];
          if (nextQty) summaryParts.push(`(${nextQty})`);
          if (nextNeededDate) summaryParts.push(`for ${nextNeededDate}`);
          const summary = `Updated: ${summaryParts.join(' ')}`;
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
            editableFields: {
              item: nextItem,
              quantity: nextQty,
              ...(nextNeededDate ? { needed_date: nextNeededDate } : {}),
            },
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
          recordSyncTombstone('groceries', match.id);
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
        const recentCutoff = new Date(nowDate.getTime() - 15000).toISOString();
        const duplicateLent = db
          .prepare(
            `SELECT id, person, amount, currency, date FROM money_lent
             WHERE COALESCE(message_id, 0) != ?
               AND LOWER(TRIM(person)) = LOWER(TRIM(?))
               AND ABS(amount - ?) < 0.01
               AND date = ?
               AND created_at >= ?
             ORDER BY id DESC LIMIT 1`
          )
          .get(params.assistantMessageId, op.person.trim(), Number(op.amount), date, recentCutoff) as
          | { id: number; person: string; amount: number; currency: string; date: string }
          | undefined;

        if (duplicateLent) {
          checkAndRecordIdempotency(idx, 'money_lent', duplicateLent.id);
          executed.push({
            id: `act-${params.assistantMessageId}-${idx}`,
            actionType: 'money_lent_add',
            targetSection: 'money_lent',
            recordId: duplicateLent.id,
            summary: `${duplicateLent.person} (${formatCurrencyForSummary(duplicateLent.currency)} ${Number(duplicateLent.amount).toFixed(2)})`,
            editableFields: {
              person: duplicateLent.person,
              amount: Number(duplicateLent.amount),
              currency: duplicateLent.currency,
              date: duplicateLent.date,
            },
          });
          continue;
        }

        const info = db
          .prepare(
            `INSERT INTO money_lent (conversation_id, message_id, person, amount, amount_paise, currency, date, status, note, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?, ?)`
          )
          .run(
            params.conversationId ?? null,
            params.assistantMessageId ?? null,
            op.person.trim(),
            Number(op.amount),
            Number.isFinite(amountPaise) ? amountPaise : Math.round(Number(op.amount) * 100),
            currency,
            date,
            op.notes?.trim() || '',
            now,
            now
          );
        const recordId = Number(info.lastInsertRowid);
        checkAndRecordIdempotency(idx, 'money_lent', recordId);
        const summary = `${op.person.trim()} (${formatCurrencyForSummary(currency)} ${Number(op.amount).toFixed(2)})`;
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
          const nextAmountPaise = Math.round(nextAmount * 100);
          const nextCurrency = (op.currency || existing.currency).toUpperCase();
          const nextDate = validateAndNormalizeDate(op.date, existing.date);
          db.prepare(
            `UPDATE money_lent SET person = ?, amount = ?, amount_paise = ?, currency = ?, date = ?, updated_at = ? WHERE id = ?`
          ).run(nextPerson, nextAmount, nextAmountPaise, nextCurrency, nextDate, now, id);
          const summary = `Updated: ${nextPerson} (${formatCurrencyForSummary(nextCurrency)} ${nextAmount.toFixed(2)})`;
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
          recordSyncTombstone('money_lent', id);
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
          const summary = `Settled: ${match.person} (${formatCurrencyForSummary(match.currency)} ${Number(match.amount).toFixed(2)})`;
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
        const cleanContent = op.content.trim();
        const recentCutoff = new Date(nowDate.getTime() - 15000).toISOString();
        const duplicateThought = db
          .prepare(
            `SELECT id, content, topic FROM thoughts
             WHERE COALESCE(message_id, 0) != ?
               AND LOWER(TRIM(content)) = LOWER(TRIM(?))
               AND created_at >= ?
             ORDER BY id DESC LIMIT 1`
          )
          .get(params.assistantMessageId, cleanContent, recentCutoff) as
          | { id: number; content: string; topic: string }
          | undefined;

        if (duplicateThought) {
          checkAndRecordIdempotency(idx, 'thoughts', duplicateThought.id);
          executed.push({
            id: `act-${params.assistantMessageId}-${idx}`,
            actionType: 'thought_add',
            targetSection: 'thoughts',
            recordId: duplicateThought.id,
            summary: duplicateThought.content,
            editableFields: {
              content: duplicateThought.content,
              topic: duplicateThought.topic,
            },
          });
          continue;
        }

        const info = db
          .prepare(
            `INSERT INTO thoughts (conversation_id, message_id, content, topic, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?)`
          )
          .run(
            params.conversationId ?? null,
            params.assistantMessageId ?? null,
            cleanContent,
            topic,
            now,
            now
          );
        const recordId = Number(info.lastInsertRowid);
        checkAndRecordIdempotency(idx, 'thoughts', recordId);
        const summary = cleanContent;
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
            content: cleanContent,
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
          recordSyncTombstone('thoughts', id);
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

  invalidateWorkspaceContextCache();
  invalidateWorkspaceSnapshotCache();

  for (const r of scheduledReminders) {
    scheduleReminderNotification(r.id, r.dueAt);
  }

  verifyExecutedRecordsInDb(executed);

  return executed;
}

function verifyExecutedRecordsInDb(executed: ExecutedActionRecord[]): void {
  const tableMap: Record<ActionTargetSection, string> = {
    expenses: 'expenses',
    reminders: 'reminders',
    grocery: 'groceries',
    money_lent: 'money_lent',
    thoughts: 'thoughts',
  };

  for (const act of executed) {
    if (act.actionType.endsWith('_delete') || act.actionType === 'grocery_remove') {
      continue;
    }
    const table = tableMap[act.targetSection];
    if (!table || !Number.isFinite(act.recordId) || act.recordId <= 0) {
      throw new Error('Could not verify saved record after processing.');
    }
    const row = db.prepare(`SELECT id FROM ${table} WHERE id = ?`).get(act.recordId) as
      | { id: number }
      | undefined;
    if (!row) {
      throw new Error(`Verification failed for saved ${act.targetSection.replace('_', ' ')} item.`);
    }
    if (act.actionType === 'reminder_add' || act.actionType === 'reminder_update') {
      const sched = db
        .prepare(`SELECT id FROM notification_schedules WHERE reminder_id = ? LIMIT 1`)
        .get(act.recordId) as { id: number } | undefined;
      if (!sched) {
        throw new Error('Verification failed while scheduling reminder notification.');
      }
    }
  }
}

function areExecutedRecordsInDb(executed: ExecutedActionRecord[]): boolean {
  try {
    verifyExecutedRecordsInDb(executed);
    return true;
  } catch {
    return false;
  }
}

function buildWorkspaceUpdatesForActions(executed: ExecutedActionRecord[]): WorkspaceUpdates | undefined {
  if (!Array.isArray(executed) || executed.length === 0) return undefined;
  const sections = new Set(executed.map((a) => a.targetSection));
  const updates: WorkspaceUpdates = {};
  if (sections.has('expenses')) updates.expenses = listExpenses();
  if (sections.has('reminders')) updates.reminders = listReminders();
  if (sections.has('grocery')) updates.groceries = listGroceries();
  if (sections.has('money_lent')) updates.moneyLent = listMoneyLent();
  if (sections.has('thoughts')) updates.thoughts = listThoughts();
  return Object.keys(updates).length > 0 ? updates : undefined;
}

const GENERIC_GREETING_REPLY_RE =
  /^(?:hi|hello|hey)[\s!.,-]*(?:tell me|i can help|what would you like|you can tell me|how can i help|ask me|whenever you are ready).*(?:expense|reminder|grocery|calculation|ready)/i;

function isDisallowedGenericGreeting(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed) return false;
  return (
    GENERIC_GREETING_REPLY_RE.test(trimmed) ||
    /tell me an expense,\s*reminder,\s*grocery item,\s*or calculation whenever you are ready/i.test(
      trimmed
    )
  );
}

function buildConfirmedReplyText(params: {
  executedActions: ExecutedActionRecord[];
  defaultCurrency: string;
  geminiReply: string;
  language: AppLanguage;
  mathEquation?: string | null;
  needsClarification?: boolean;
  clarificationQuestion?: string | null;
  rawUserText?: string;
  allowGreeting?: boolean;
}): string {
  const {
    executedActions,
    geminiReply,
    language,
    mathEquation,
    needsClarification,
    clarificationQuestion,
    rawUserText,
    allowGreeting,
  } = params;
  const sanitizedModelReply =
    !allowGreeting && isDisallowedGenericGreeting(geminiReply) ? '' : geminiReply;

  if (needsClarification) {
    const q =
      (clarificationQuestion || '').trim() ||
      (rawUserText
        ? `I heard "${rawUserText}", could you clarify which expense, reminder, grocery item, or person you meant?`
        : 'Could you share a bit more detail so I save that accurately?');
    if (executedActions.length === 1 && executedActions[0].actionType === 'expense_add') {
      const label = executedActions[0].editableFields.item || 'Expense';
      return `${label} expense saved. ${q}`;
    }
    if (executedActions.length > 0) {
      return `Saved ${executedActions.length} ${executedActions.length === 1 ? 'update' : 'updates'}. ${q}`;
    }
    return q;
  }
  if (executedActions.length === 0) {
    if (sanitizedModelReply && sanitizedModelReply.trim()) return sanitizedModelReply.trim();
    if (mathEquation) return `Result: ${mathEquation}`;
    return rawUserText
      ? `I heard "${rawUserText}", but I wasn't sure which action to save. Should I log it as an expense, reminder, grocery item, money lent, or thought?`
      : 'Could you share a bit more detail about what you would like to log or ask?';
  }

  if (language !== 'English' && language !== 'Hinglish' && sanitizedModelReply) {
    return sanitizedModelReply;
  }

  const count = executedActions.length;
  const header = `Done. ${count} ${count === 1 ? 'update' : 'updates'} saved.`;
  const highlights: string[] = [];

  if (mathEquation) {
    highlights.push(`Calculation: ${mathEquation}.`);
  }

  for (const act of executedActions) {
    if (act.actionType === 'expense_add') {
      highlights.push(`Expense: ${act.summary}.`);
    } else if (act.actionType === 'reminder_add') {
      highlights.push(`Reminder: ${act.summary}.`);
    } else if (act.actionType === 'grocery_add') {
      highlights.push(`Grocery: ${act.summary}.`);
    } else if (act.actionType === 'money_lent_add') {
      highlights.push(`Money lent: ${act.summary}.`);
    } else if (act.actionType === 'thought_add') {
      highlights.push(`Thought saved.`);
    } else if (act.summary) {
      highlights.push(`${act.summary}.`);
    }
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

  const hints: Array<RecentConversationActionHint & { sortTime: string }> = [];
  const seenKeys = new Set<string>();
  const pushHint = (h: RecentConversationActionHint & { sortTime: string }) => {
    const key = `${h.section}:${h.id}`;
    if (seenKeys.has(key)) return;
    seenKeys.add(key);
    hints.push(h);
  };

  const expRows = db
    .prepare(
      `SELECT id, item, amount_paise, amount, date, COALESCE(updated_at, created_at) AS sort_time FROM expenses
       WHERE conversation_id = ?
       ORDER BY id DESC LIMIT 5`
    )
    .all(conversationId) as Array<{
    id: number;
    item: string;
    amount_paise: number | null;
    amount: number;
    date: string;
    sort_time: string;
  }>;

  for (const r of expRows) {
    pushHint({
      id: r.id,
      section: 'expenses',
      label: r.item,
      amountPaise: r.amount_paise ?? Math.round((r.amount || 0) * 100),
      date: r.date,
      sortTime: r.sort_time,
    });
  }

  const lentRows = db
    .prepare(
      `SELECT id, person, amount_paise, amount, date, COALESCE(updated_at, created_at) AS sort_time FROM money_lent
       WHERE conversation_id = ?
       ORDER BY id DESC LIMIT 4`
    )
    .all(conversationId) as Array<{
    id: number;
    person: string;
    amount_paise: number | null;
    amount: number;
    date: string;
    sort_time: string;
  }>;

  for (const r of lentRows) {
    pushHint({
      id: r.id,
      section: 'money_lent',
      label: r.person,
      amountPaise: r.amount_paise ?? Math.round((r.amount || 0) * 100),
      date: r.date,
      sortTime: r.sort_time,
    });
  }

  const grocRows = db
    .prepare(
      `SELECT id, item, COALESCE(updated_at, created_at) AS sort_time FROM groceries
       WHERE conversation_id = ?
       ORDER BY id DESC LIMIT 4`
    )
    .all(conversationId) as Array<{ id: number; item: string; sort_time: string }>;

  for (const r of grocRows) {
    pushHint({
      id: r.id,
      section: 'grocery',
      label: r.item,
      sortTime: r.sort_time,
    });
  }

  const remRows = db
    .prepare(
      `SELECT id, title, due_at, COALESCE(updated_at, created_at) AS sort_time FROM reminders
       WHERE conversation_id = ?
       ORDER BY id DESC LIMIT 4`
    )
    .all(conversationId) as Array<{ id: number; title: string; due_at: string; sort_time: string }>;

  for (const r of remRows) {
    pushHint({
      id: r.id,
      section: 'reminders',
      label: r.title,
      dueAt: r.due_at,
      sortTime: r.sort_time,
    });
  }

  // Also check recognized_intents in this conversation in case duplicate-guard reused an existing row
  const intentRows = db
    .prepare(
      `SELECT intent_type, entities_json, created_at
       FROM recognized_intents
       WHERE conversation_id = ? AND intent_type != 'unknown_or_clarify'
       ORDER BY id DESC LIMIT 6`
    )
    .all(conversationId) as Array<{
    intent_type: string;
    entities_json: string;
    created_at: string;
  }>;

  for (const ir of intentRows) {
    try {
      const ent = JSON.parse(ir.entities_json || '{}') as Record<string, unknown>;
      if (ir.intent_type === 'lend_money' || ir.intent_type === 'money_lent_add' || ir.intent_type === 'money_lent_update') {
        const person = typeof ent.person === 'string' ? ent.person.trim() : '';
        if (person) {
          const row = db
            .prepare(`SELECT id, person, amount_paise, amount, date FROM money_lent WHERE LOWER(person) = LOWER(?) ORDER BY id DESC LIMIT 1`)
            .get(person) as { id: number; person: string; amount_paise: number | null; amount: number; date: string } | undefined;
          if (row) {
            pushHint({
              id: row.id,
              section: 'money_lent',
              label: row.person,
              amountPaise: row.amount_paise ?? Math.round((row.amount || 0) * 100),
              date: row.date,
              sortTime: ir.created_at,
            });
          }
        }
      } else if (ir.intent_type === 'add_grocery_item' || ir.intent_type === 'grocery_add') {
        const item = typeof (ent.item_name ?? ent.item) === 'string' ? String(ent.item_name ?? ent.item).trim() : '';
        if (item) {
          const row = db
            .prepare(`SELECT id, item FROM groceries WHERE LOWER(item) = LOWER(?) ORDER BY id DESC LIMIT 1`)
            .get(item) as { id: number; item: string } | undefined;
          if (row) {
            pushHint({
              id: row.id,
              section: 'grocery',
              label: row.item,
              sortTime: ir.created_at,
            });
          }
        }
      } else if (ir.intent_type === 'create_reminder' || ir.intent_type === 'reminder_add') {
        const title = typeof ent.title === 'string' ? ent.title.trim() : '';
        if (title) {
          const row = db
            .prepare(`SELECT id, title, due_at FROM reminders WHERE LOWER(title) = LOWER(?) ORDER BY id DESC LIMIT 1`)
            .get(title) as { id: number; title: string; due_at: string } | undefined;
          if (row) {
            pushHint({
              id: row.id,
              section: 'reminders',
              label: row.title,
              dueAt: row.due_at,
              sortTime: ir.created_at,
            });
          }
        }
      } else if (ir.intent_type === 'record_expense' || ir.intent_type === 'expense_add' || ir.intent_type === 'update_expense') {
        const item = typeof (ent.item_name ?? ent.item) === 'string' ? String(ent.item_name ?? ent.item).trim() : '';
        if (item) {
          const row = db
            .prepare(`SELECT id, item, amount_paise, amount, date FROM expenses WHERE LOWER(item) = LOWER(?) ORDER BY id DESC LIMIT 1`)
            .get(item) as { id: number; item: string; amount_paise: number | null; amount: number; date: string } | undefined;
          if (row) {
            pushHint({
              id: row.id,
              section: 'expenses',
              label: row.item,
              amountPaise: row.amount_paise ?? Math.round((row.amount || 0) * 100),
              date: row.date,
              sortTime: ir.created_at,
            });
          }
        }
      }
    } catch {
      // ignore malformed JSON
    }
  }

  hints.sort((a, b) => (a.sortTime < b.sortTime ? 1 : a.sortTime > b.sortTime ? -1 : b.id - a.id));
  return hints.map(({ sortTime: _sortTime, ...rest }) => rest);
}

function getPendingClarificationForConversation(
  conversationId: number | null
): PendingClarificationHint | null {
  if (!conversationId) return null;
  const lastMsg = db
    .prepare(
      `SELECT id, role, needs_clarification, clarification_question
       FROM messages
       WHERE conversation_id = ?
       ORDER BY id DESC LIMIT 1`
    )
    .get(conversationId) as
    | {
        id: number;
        role: string;
        needs_clarification: number;
        clarification_question: string | null;
      }
    | undefined;

  if (!lastMsg || lastMsg.role !== 'assistant' || !lastMsg.needs_clarification) {
    return null;
  }

  let intentRow = db
    .prepare(
      `SELECT intent_type, entities_json
       FROM recognized_intents
       WHERE message_id = ?
         AND (intent_type = 'unknown_or_clarify'
              OR entities_json LIKE '%"price_mode":"missing"%'
              OR entities_json LIKE '%"price_mode":"ambiguous"%')
       ORDER BY id DESC LIMIT 1`
    )
    .get(lastMsg.id) as { intent_type: string; entities_json: string } | undefined;

  if (intentRow && (!intentRow.entities_json || intentRow.entities_json === '{}')) {
    const earlierRow = db
      .prepare(
        `SELECT intent_type, entities_json
         FROM recognized_intents
         WHERE conversation_id = ? AND intent_type = 'unknown_or_clarify' AND entities_json != '{}'
         ORDER BY id DESC LIMIT 1`
      )
      .get(conversationId) as { intent_type: string; entities_json: string } | undefined;
    if (earlierRow) intentRow = earlierRow;
  }

  if (!intentRow) return null;

  try {
    const entities = JSON.parse(intentRow.entities_json || '{}') as Record<string, unknown>;
    const priceModeVal =
      entities.price_mode === 'unit' ||
      entities.price_mode === 'total' ||
      entities.price_mode === 'ambiguous' ||
      entities.price_mode === 'missing'
        ? (entities.price_mode as PendingClarificationHint['priceMode'])
        : null;
    return {
      intentType: intentRow.intent_type,
      amountPaise: typeof entities.amount_paise === 'number' ? entities.amount_paise : null,
      currency: typeof entities.currency === 'string' ? entities.currency : null,
      person: typeof entities.person === 'string' ? entities.person : null,
      dueAtLocal: typeof entities.due_at_local === 'string' ? entities.due_at_local : null,
      relativeMinutes:
        typeof entities.relative_minutes === 'number' ? entities.relative_minutes : null,
      title: typeof entities.title === 'string' ? entities.title : null,
      itemName: typeof entities.item_name === 'string' ? entities.item_name : null,
      canonicalItem: typeof entities.canonical_item === 'string' ? entities.canonical_item : null,
      category:
        typeof entities.category === 'string'
          ? (entities.category as PendingClarificationHint['category'])
          : null,
      quantity: typeof entities.quantity === 'number' ? entities.quantity : null,
      unit: typeof entities.unit === 'string' ? entities.unit : null,
      priceMode: priceModeVal,
      candidateAmountPaise:
        priceModeVal === 'ambiguous' && typeof entities.unit_price_paise === 'number'
          ? entities.unit_price_paise
          : null,
      question: lastMsg.clarification_question,
    };
  } catch {
    return null;
  }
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

  // Avoid catching genuine add commands like "Spent 120 on metro" or "Who? No, Rajeyo 500"
  if (/\d+/.test(lower) && !/\b(?:today|week|month|all|total)\b/i.test(lower)) return null;

  if (/\b(?:lent|owes|owe|udhaar|udhar|wapas|loan|money lent|pending)\b/i.test(lower)) {
    const rows = db
      .prepare(`SELECT person, amount, currency FROM money_lent WHERE status = 'pending' ORDER BY id DESC LIMIT 10`)
      .all() as Array<{ person: string; amount: number; currency: string }>;
    const total = rows.reduce((s, r) => s + Number(r.amount || 0), 0);
    const replyText =
      rows.length === 0
        ? 'No pending money lent records right now.'
        : `Pending money lent totals ${formatCurrencyForSummary(defaultCurrency)} ${total.toFixed(2)}: ${rows
            .map((r) => `${r.person} (${formatCurrencyForSummary(r.currency)} ${Number(r.amount).toFixed(0)})`)
            .join(', ')}.`;
    return {
      ruleLabel: 'query_money_lent',
      parsed: {
        transcript: rawText,
        reasoning: 'Queried pending money lent balance from saved records.',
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
        reasoning: 'Queried active grocery items from saved records.',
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
        reasoning: 'Queried upcoming reminders from saved records.',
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
        : `Total recorded expenses across ${row.cnt} entries: ${formatCurrencyForSummary(defaultCurrency)} ${Number(row.total).toFixed(2)}.`;
    return {
      ruleLabel: 'query_expenses',
      parsed: {
        transcript: rawText,
        reasoning: 'Computed expense total from saved records.',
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
  pendingClarification?: PendingClarificationHint | null;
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

  // B) Repayment cue ("Rajeyo ne 500 wapas de diye", "Rajeyo repaid")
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
          replyText: `Mark ${match.person} (${formatCurrencyForSummary(match.currency)} ${Number(match.amount).toFixed(2)}) as repaid?`,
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

  // C) Full v2 segmented parser pass (runs BEFORE generic correction fallback so inline corrections & money_lent updates preserve exact semantics)
  const v2Retry = parseUtteranceV2Deterministically({
    rawText: raw,
    kb: params.kb,
    defaultCurrency: params.defaultCurrency,
    todayYmd: params.todayYmd,
    localTimeHm: params.localTimeHm,
    timezoneOffsetMinutes: params.timezoneOffsetMinutes,
    language: params.language,
    recentActions: params.recentActions,
    pendingClarification: params.pendingClarification,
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

  // D) Cross-turn record update / correction ("Actually coffee was 150 not 120", "Auto ka kiraya 40 nahi 45 tha")
  if (
    (params.kb.hasCorrectionCue || /\b(?:update|change|instead|nahi|not)\b/i.test(raw)) &&
    !/\b(?:plus|minus|jod|jodo|ghata|ghatao|multiply|divide)\b|[+\-*/=]/i.test(raw)
  ) {
    const numbers = [
      ...params.kb.numberNormalizedText.matchAll(
        /(?<![\p{L}\p{M}\p{N}])(\d+(?:\.\d+)?)(?![\p{L}\p{M}\p{N}])/gu
      ),
    ].map((m) => Number(m[1]));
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
      ? numbers[numbers.length - 1]
      : null;

    const hasTransferVerb = /\b(?:diye|diya|given|gave|udhaar|udhar|lent|loaned)\b/i.test(raw);
    if (newAmount && Number.isFinite(newAmount) && newAmount > 0 && !hasTransferVerb) {
      const lowerRaw = raw.toLowerCase();
      const recentLentFromConv = params.recentActions?.find((a) => a.section === 'money_lent');
      const recentExpFromConv = params.recentActions?.find(
        (a) => a.section === 'expenses' && lowerRaw.includes(a.label.toLowerCase())
      ) || params.recentActions?.find((a) => a.section === 'expenses');

      if (recentLentFromConv && (!recentExpFromConv || lowerRaw.includes(recentLentFromConv.label.toLowerCase()))) {
        return {
          ruleLabel: 'kb_correction_lent_update',
          parsed: {
            transcript: raw,
            reasoning: `Updated existing "${recentLentFromConv.label}" money lent record in place to ${newAmount}.`,
            needsClarification: false,
            clarificationQuestion: '',
            replyText: `Update ${recentLentFromConv.label} to ${formatCurrencyForSummary(params.defaultCurrency)} ${newAmount.toFixed(2)}?`,
            conversationTitle: `Updated ${recentLentFromConv.label}`,
            operations: [
              {
                type: 'money_lent_update',
                targetId: recentLentFromConv.id,
                person: recentLentFromConv.label,
                amount: newAmount,
                amountPaise: Math.round(newAmount * 100),
              },
            ],
            v2Output: {
              actions: [
                {
                  intent: 'lend_money',
                  entities: {
                    person: recentLentFromConv.label,
                    amount_paise: Math.round(newAmount * 100),
                    currency: params.defaultCurrency,
                    target_record_id: String(recentLentFromConv.id),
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

      const recentExpenses = db
        .prepare(`SELECT id, item, amount FROM expenses ORDER BY id DESC LIMIT 6`)
        .all() as Array<{ id: number; item: string; amount: number }>;
      const namedMatch = recentExpenses.find((e) => lowerRaw.includes(e.item.toLowerCase()));
      const matchedExp = recentExpFromConv
        ? { id: recentExpFromConv.id, item: recentExpFromConv.label, amount: (recentExpFromConv.amountPaise || 0) / 100 }
        : namedMatch;
      if (matchedExp) {
        return {
          ruleLabel: 'kb_correction_update',
          parsed: {
            transcript: raw,
            reasoning: `Updated existing "${matchedExp.item}" record in place to ${newAmount} without duplicating.`,
            needsClarification: false,
            clarificationQuestion: '',
            replyText: `Update ${matchedExp.item} to ${formatCurrencyForSummary(params.defaultCurrency)} ${newAmount.toFixed(2)}?`,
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

  // E) Ambiguity guardrail ("Rajeyo 500")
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

  // F) Offline phone/contact/info note fallback (never treat phone/OTP/address notes as expense or math)
  const hasPhoneOrContactNoteCue =
    /(?:\+\d{1,3}[\s.-]?)?\b\d{8,15}\b|(?:\+\d{1,3}[\s.-]?)?\d{3,5}[\s.-]\d{4,6}/.test(raw) ||
    /^(?:note|thought|idea|remember)\b/i.test(raw);
  const hasActionVerbCue =
    /\b(?:spent|paid|kharch|liya|liye|bought|udhaar|udhar|lent|repaid|wapas|remind|reminder|yaad\s*dila|grocery|tamatar|aloo|potato|milk|bread|kg|gram)\b/i.test(
      raw
    );
  if (hasPhoneOrContactNoteCue && !hasActionVerbCue) {
    return {
      ruleLabel: 'offline_thought_note',
      parsed: {
        transcript: raw,
        reasoning: 'Saved contact/informational note to Thoughts without treating digits as expense or calculation.',
        needsClarification: false,
        clarificationQuestion: '',
        replyText: `Saved note: ${raw}`,
        conversationTitle: raw.slice(0, 36),
        operations: [{ type: 'thought_add', content: raw, topic: 'Notes' }],
        v2Output: {
          actions: [
            {
              intent: 'save_thought',
              entities: { content: raw },
              source_span: raw,
              confidence: 0.9,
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

export async function processAssistantCommand(params: {
  text?: string;
  audioBase64?: string;
  audioMimeType?: string;
  attachments?: AssistantAttachmentInput[];
  validatedAttachmentsOverride?: ValidatedAttachment[];
  existingConversationId?: number | null;
  existingUserMessageId?: number | null;
  onStageChange?: (stage: { status: BackgroundJobStatus; label: string; progress: number }) => void;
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
  const rawAttachments = Array.isArray(params.attachments) ? params.attachments : [];
  let validatedAttachments: ValidatedAttachment[] = [];
  if (params.validatedAttachmentsOverride && params.validatedAttachmentsOverride.length > 0) {
    validatedAttachments = params.validatedAttachmentsOverride;
  } else if (rawAttachments.length > 0) {
    validatedAttachments = validateAndInspectAttachments(rawAttachments);
  }
  const hasAttachments = validatedAttachments.length > 0;
  if (hasAttachments) {
    params.onStageChange?.({
      status: 'reading',
      label: `Reading ${validatedAttachments.map((a) => a.name).join(', ')}…`,
      progress: 32,
    });
  }
  let passAudioToParser = false;
  let transcriptionMs = 0;
  let intentParsingMs = 0;
  let modelUsed = 'deterministic';
  const hasGeminiKey = hasConfiguredGeminiApiKey();
  const activeUserKey = resolveActiveUserKey();

  if (effectiveText) {
    processSteps.push({
      content: `Read ${params.source} message`,
      status: 'completed',
    });
  } else if (params.audioBase64 && params.audioMimeType) {
    if (!hasGeminiKey) {
      throw new Error(
        'Voice transcription service is unavailable because GEMINI_API_KEY is missing in Settings > Secrets.'
      );
    }
    const txResult = await transcribeAudioWithGemini({
      audioBase64: params.audioBase64,
      audioMimeType: params.audioMimeType,
      language: activeLanguage,
    });
    transcriptionMs = txResult.transcriptionMs;
    if (!txResult.transcript) {
      throw new Error('Could not detect clear speech in the audio recording. Please try again.');
    }
    effectiveText = txResult.transcript;
    processSteps.push({
      content: 'Transcribed voice recording',
      status: 'completed',
    });
  }

  let conversationId = params.existingConversationId ?? params.conversationId ?? null;
  let existingUserMessageId = params.existingUserMessageId ?? 0;
  if (conversationId) {
    const convExists = db
      .prepare(`SELECT id FROM conversations WHERE id = ?`)
      .get(conversationId) as { id: number } | undefined;
    if (!convExists) {
      conversationId = null;
      existingUserMessageId = 0;
    }
  }

  let attachmentsToAnalyze: ValidatedAttachment[] = validatedAttachments;
  const duplicateHits: Array<{
    attachment: ValidatedAttachment;
    record: NonNullable<ReturnType<typeof findActiveDuplicateDocument>>;
  }> = [];

  if (hasAttachments) {
    processSteps.push({
      content: `Validated ${validatedAttachments.length} file(s): ${validatedAttachments.map((a) => a.name).join(', ')}`,
      status: 'completed',
    });

    const forceReprocess = /\b(?:reprocess|re-run|rerun|again|force|dobara|phir se)\b/i.test(
      effectiveText
    );
    if (!forceReprocess) {
      const freshFiles: ValidatedAttachment[] = [];
      for (const att of validatedAttachments) {
        const existingDoc = findActiveDuplicateDocument(activeUserKey, att.sha256);
        if (existingDoc) {
          duplicateHits.push({ attachment: att, record: existingDoc });
        } else {
          freshFiles.push(att);
        }
      }
      attachmentsToAnalyze = freshFiles;
    }

    if (attachmentsToAnalyze.length === 0 && duplicateHits.length > 0 && !effectiveText) {
      if (!conversationId) {
        const convTitle = duplicateHits[0].attachment.name.slice(0, 40) || 'Document';
        const info = db
          .prepare(
            `INSERT INTO conversations (title, language, created_at, updated_at) VALUES (?, ?, ?, ?)`
          )
          .run(convTitle, activeLanguage, now, now);
        conversationId = Number(info.lastInsertRowid);
      } else {
        db.prepare(`UPDATE conversations SET updated_at = ? WHERE id = ?`).run(now, conversationId);
      }

      const attachmentTag = `[Attached: ${validatedAttachments.map((a) => a.name).join(', ')}]`;
      let userMessageId = existingUserMessageId;
      if (!userMessageId) {
        const dupMsg = db
          .prepare(
            `INSERT INTO messages (conversation_id, role, source, raw_text, transcript_language, needs_clarification, clarification_question, actions_json, trace_steps_json, document_status, created_at)
             VALUES (?, 'user', ?, ?, ?, 0, NULL, '[]', '[]', 'completed', ?)`
          )
          .run(conversationId, params.source, attachmentTag, activeLanguage, now);
        userMessageId = Number(dupMsg.lastInsertRowid);
      }

      const summaryParts = duplicateHits.map((d) =>
        d.record.actions.length > 0
          ? `${d.attachment.name}: ${d.record.actions.map((a) => a.summary).join('; ')}`
          : `${d.attachment.name} (already analyzed)`
      );
      const dupReply = `Already processed this document earlier — no duplicate entries were created. ${summaryParts.join(' ')}`;
      const dupSteps: ProcessTraceStep[] = [
        { content: 'Verified file integrity and checked existing documents', status: 'completed' },
        { content: 'Matched previously processed file; skipped duplicate saves', status: 'completed' },
      ];
      const thinkingMs = Math.max(12, Date.now() - startedAt);
      const asstInfo = db
        .prepare(
          `INSERT INTO messages (conversation_id, role, source, raw_text, transcript_language, needs_clarification, clarification_question, actions_json, trace_steps_json, reasoning, thinking_ms, review_items_json, document_status, created_at)
           VALUES (?, 'assistant', ?, ?, ?, 0, NULL, '[]', ?, ?, ?, '[]', 'completed', ?)`
        )
        .run(
          conversationId,
          params.source,
          dupReply,
          activeLanguage,
          JSON.stringify(dupSteps),
          'Detected identical file hash with active saved records; prevented duplicate entries.',
          thinkingMs,
          now
        );
      const assistantMessageId = Number(asstInfo.lastInsertRowid);
      const dupResponse: ProcessCommandResponse = {
        conversationId,
        userMessageId,
        assistantMessageId,
        transcript: attachmentTag,
        replyText: dupReply,
        needsClarification: false,
        clarificationQuestion: null,
        actions: [],
        processSteps: dupSteps,
        reasoning: 'Detected identical file hash with active saved records; prevented duplicate entries.',
        thinkingMs,
        documentStatus: 'completed',
        reviewItems: [],
        duplicateDocument: true,
      };
      if (cleanIdempotencyKey) {
        db.prepare(
          `INSERT OR REPLACE INTO idempotency_keys (key, response_json, created_at) VALUES (?, ?, ?)`
        ).run(cleanIdempotencyKey, JSON.stringify(dupResponse), now);
        pruneOldIdempotencyKeys();
      }
      return dupResponse;
    }

    if (attachmentsToAnalyze.length > 0 && !hasGeminiKey) {
      throw new Error(
        'Document understanding is unavailable because GEMINI_API_KEY is missing in Settings > Secrets.'
      );
    }

    if (duplicateHits.length > 0 && attachmentsToAnalyze.length > 0) {
      processSteps.push({
        content: `Skipped ${duplicateHits.length} duplicate file(s); analyzing ${attachmentsToAnalyze.length} new file(s)`,
        status: 'completed',
      });
    }
  }
  const isStandaloneDocumentTurn = hasAttachments && !effectiveText;
  const recentActionHints = isStandaloneDocumentTurn
    ? []
    : getRecentActionHintsForConversation(conversationId);
  const pendingClarification = isStandaloneDocumentTurn
    ? null
    : getPendingClarificationForConversation(conversationId);
  const knowledgeContext = effectiveText
    ? retrieveKnowledgeContext(effectiveText, activeLanguage)
    : undefined;
  const learningMemoryHints = effectiveText
    ? retrieveRelevantLearningMemory({
        queryText: effectiveText,
        userKey: activeUserKey,
        limit: 6,
      })
    : [];

  if (learningMemoryHints.length > 0) {
    processSteps.push({
      content: `Loaded ${learningMemoryHints.length} personalized memory pattern(s)`,
      status: 'completed',
    });
  }

  let recentContext = '';
  let conversationContextCacheHit = false;
  if (conversationId && !isStandaloneDocumentTurn) {
    const ctx = getRecentConversationContext(conversationId);
    recentContext = ctx.contextText;
    conversationContextCacheHit = ctx.cacheHit;
  }

  let snapshotCacheHit = false;
  let geminiContextCacheHit = false;
  const validationWarnings: string[] = [];

  const preCalc =
    !passAudioToParser && !hasAttachments && effectiveText
      ? parseLiveUtteranceDeterministically(effectiveText)
      : null;

  // Handle voice/text confirmation or discard of an active pending preview in this conversation
  if (!hasAttachments && effectiveText && conversationId && !pendingClarification) {
    const latestPendingMsg = db
      .prepare(
        `SELECT id, review_items_json, review_status, needs_clarification
         FROM messages
         WHERE conversation_id = ? AND role = 'assistant'
         ORDER BY id DESC LIMIT 1`
      )
      .get(conversationId) as
      | {
          id: number;
          review_items_json: string;
          review_status: PendingReviewStatus | null;
          needs_clarification: number;
        }
      | undefined;

    if (latestPendingMsg && latestPendingMsg.review_status === 'pending' && !latestPendingMsg.needs_clarification) {
      let pendingDraftList: ReviewActionDraft[] = [];
      try {
        pendingDraftList = JSON.parse(latestPendingMsg.review_items_json || '[]') as ReviewActionDraft[];
      } catch {
        pendingDraftList = [];
      }
      const readyPendingDrafts = pendingDraftList.filter((d) => !d.needsClarification);
      const allPendingReady =
        readyPendingDrafts.length > 0 && readyPendingDrafts.length === pendingDraftList.length;

      const CONFIRM_PENDING_VOICE_RE =
        /^(?:confirm(?:\s+(?:it|all|please|and\s+save|kar\s*do|karo))?|save(?:\s+(?:it|all|please|kar\s*do|karo))?|add(?:\s+(?:it|all|them|kar\s*do|karo))?|yes(?:\s+(?:confirm|save(?:\s+it)?|add(?:\s+it)?|please|do\s+it|kar\s*do))?|haan(?:\s+(?:confirm|save|add)?(?:\s*kar\s*do|\s*karo)?)?|ha(?:\s+(?:confirm|save|kar\s*do))?|ji\s+haan|ok(?:ay)?\s+(?:confirm|save(?:\s+it)?|add(?:\s+it)?|kar\s*do)|theek\s+hai(?:\s+(?:confirm|save|add))?(?:\s*kar\s*do|\s*karo)?|kar\s*do|go\s+ahead|done)[!. ]*$/i;
      const DISCARD_PENDING_VOICE_RE =
        /^(?:discard(?:\s+(?:it|all))?|cancel(?:\s+(?:it|all))?|mat\s+(?:save|add)\s*(?:karo|karna)?|rehne\s+do|nahi(?:\s+(?:save|confirm))?|no(?:\s+(?:thanks|cancel|discard|don'?t\s+save))?|don'?t\s+save)[!. ]*$/i;

      if (allPendingReady && CONFIRM_PENDING_VOICE_RE.test(effectiveText)) {
        const confirmed = confirmReviewedDocumentActions({
          messageId: latestPendingMsg.id,
          conversationId,
          approvedItems: readyPendingDrafts,
          language: activeLanguage,
          timezone: activeTimezone,
          timezoneOffsetMinutes: activeOffsetMin,
          idempotencyKey: cleanIdempotencyKey ? `voice-confirm:${cleanIdempotencyKey}` : undefined,
        });

        let userMessageId = existingUserMessageId;
        if (!userMessageId) {
          const uInfo = db
            .prepare(
              `INSERT INTO messages (conversation_id, role, source, raw_text, transcript_language, needs_clarification, clarification_question, actions_json, trace_steps_json, created_at)
               VALUES (?, 'user', ?, ?, ?, 0, NULL, '[]', '[]', ?)`
            )
            .run(conversationId, params.source, effectiveText, activeLanguage, now);
          userMessageId = Number(uInfo.lastInsertRowid);
        }

        const thinkingMs = Math.max(10, Date.now() - startedAt);
        const confirmSteps: ProcessTraceStep[] = [
          { content: `Confirmed ${confirmed.actions.length} pending item(s) via ${params.source}`, status: 'completed' },
          { content: 'Verified saved database record(s)', status: 'completed' },
        ];
        const aInfo = db
          .prepare(
            `INSERT INTO messages (conversation_id, role, source, raw_text, transcript_language, needs_clarification, clarification_question, actions_json, trace_steps_json, reasoning, thinking_ms, review_items_json, review_status, created_at)
             VALUES (?, 'assistant', ?, ?, ?, 0, NULL, ?, ?, ?, ?, '[]', 'confirmed', ?)`
          )
          .run(
            conversationId,
            params.source,
            confirmed.replyText,
            activeLanguage,
            JSON.stringify(confirmed.actions),
            JSON.stringify(confirmSteps),
            'Executed pending actions after explicit confirmation and verified records in SQLite.',
            thinkingMs,
            now
          );
        const assistantMessageId = Number(aInfo.lastInsertRowid);
        appendConversationContextCache(conversationId, [
          { role: 'user', raw_text: effectiveText, actions_json: '[]' },
          { role: 'assistant', raw_text: confirmed.replyText, actions_json: JSON.stringify(confirmed.actions) },
        ]);

        const confirmResp: ProcessCommandResponse = {
          conversationId,
          userMessageId,
          assistantMessageId,
          transcript: effectiveText,
          replyText: confirmed.replyText,
          needsClarification: false,
          clarificationQuestion: null,
          actions: confirmed.actions,
          ...(confirmed.workspaceUpdates ? { workspaceUpdates: confirmed.workspaceUpdates } : {}),
          processSteps: confirmSteps,
          reasoning: 'Executed pending actions after explicit confirmation and verified records in SQLite.',
          thinkingMs,
          reviewStatus: 'confirmed',
        };
        if (cleanIdempotencyKey) {
          db.prepare(
            `INSERT OR REPLACE INTO idempotency_keys (key, response_json, created_at) VALUES (?, ?, ?)`
          ).run(cleanIdempotencyKey, JSON.stringify(confirmResp), now);
          pruneOldIdempotencyKeys();
        }
        return confirmResp;
      }

      if (pendingDraftList.length > 0 && DISCARD_PENDING_VOICE_RE.test(effectiveText)) {
        const discarded = discardPendingDraftActions({
          messageId: latestPendingMsg.id,
          conversationId,
        });
        let userMessageId = existingUserMessageId;
        if (!userMessageId) {
          const uInfo = db
            .prepare(
              `INSERT INTO messages (conversation_id, role, source, raw_text, transcript_language, needs_clarification, clarification_question, actions_json, trace_steps_json, created_at)
               VALUES (?, 'user', ?, ?, ?, 0, NULL, '[]', '[]', ?)`
            )
            .run(conversationId, params.source, effectiveText, activeLanguage, now);
          userMessageId = Number(uInfo.lastInsertRowid);
        }
        const thinkingMs = Math.max(10, Date.now() - startedAt);
        const discardSteps: ProcessTraceStep[] = [
          { content: 'Discarded pending preview items without saving', status: 'completed' },
        ];
        const aInfo = db
          .prepare(
            `INSERT INTO messages (conversation_id, role, source, raw_text, transcript_language, needs_clarification, clarification_question, actions_json, trace_steps_json, reasoning, thinking_ms, review_items_json, review_status, created_at)
             VALUES (?, 'assistant', ?, ?, ?, 0, NULL, '[]', ?, ?, ?, '[]', 'discarded', ?)`
          )
          .run(
            conversationId,
            params.source,
            discarded.replyText,
            activeLanguage,
            JSON.stringify(discardSteps),
            'Discarded pending items on user request.',
            thinkingMs,
            now
          );
        const assistantMessageId = Number(aInfo.lastInsertRowid);
        const discardResp: ProcessCommandResponse = {
          conversationId,
          userMessageId,
          assistantMessageId,
          transcript: effectiveText,
          replyText: discarded.replyText,
          needsClarification: false,
          clarificationQuestion: null,
          actions: [],
          processSteps: discardSteps,
          reasoning: 'Discarded pending items on user request.',
          thinkingMs,
          reviewStatus: 'discarded',
        };
        if (cleanIdempotencyKey) {
          db.prepare(
            `INSERT OR REPLACE INTO idempotency_keys (key, response_json, created_at) VALUES (?, ?, ?)`
          ).run(cleanIdempotencyKey, JSON.stringify(discardResp), now);
          pruneOldIdempotencyKeys();
        }
        return discardResp;
      }
    }
  }

  const currencyOnlyMatch =
    !passAudioToParser && !hasAttachments && effectiveText && knowledgeContext
      ? tryDeterministicCurrencyQuery(knowledgeContext.numberNormalizedText, defaultCurrency)
      : null;

  const isPureOpeningGreeting =
    !hasAttachments &&
    Boolean(effectiveText) &&
    !conversationId &&
    !pendingClarification &&
    !recentContext &&
    /^(?:hi|hello|hey|namaste|hii+|good\s+(?:morning|afternoon|evening))[!. ]*$/i.test(
      effectiveText
    );

  const isFollowUpGreeting =
    !hasAttachments &&
    Boolean(effectiveText) &&
    Boolean(conversationId || recentContext) &&
    !pendingClarification &&
    /^(?:hi|hello|hey|namaste|hii+|good\s+(?:morning|afternoon|evening))[!. ]*$/i.test(
      effectiveText
    );

  const isSmallTalkQuestion =
    !hasAttachments &&
    Boolean(effectiveText) &&
    !pendingClarification &&
    /^(?:how\s+are\s+you|who\s+are\s+you|what\s+can\s+you\s+do|kaise\s+ho|kya\s+haal\s+hai|kya\s+kar\s+sakte\s+ho|help)[?!. ]*$/i.test(
      effectiveText
    );

  const isPendingClarificationAck =
    !hasAttachments &&
    Boolean(effectiveText) &&
    Boolean(pendingClarification) &&
    /^(?:ok|okay|theek\s+hai|thik\s+hai|achha|accha|haan|yes|sure|alright)[!. ]*$/i.test(
      effectiveText
    );

  const isStandaloneAckOrThanks =
    !hasAttachments &&
    Boolean(effectiveText) &&
    !pendingClarification &&
    /^(?:thanks?|thank\s+you|shukriya|dhanyawad|ok|okay|theek\s+hai|thik\s+hai|achha|accha|cool|got\s+it|bye|good\s+night)[!. ]*$/i.test(
      effectiveText
    );

  const FAST_MATH_BLOCK_RE =
    /\b(expense|spent|spend|kharch|kharida|liya|li|liye|laya|layi|bought|paid|pay|rupaye|rupees|rs|inr|usd|eur|lent|udhaar|udhar|borrow|diya|diye|dena|lena|lenge|repaid|settled|wapas|remind|reminder|yaad|kal|tomorrow|today|aaj|baje|alarm|am|pm|schedule|lagana|laga|karna|grocery|groceries|list|milk|doodh|bread|sabzi|egg|eggs|chai|coffee|aloo|pyaz|tamatar|matar|dawai|medicine|petrol|ticket|kiraya|auto|cab|uber|ola|chocolate|roti|daal|chawal|aata|ata|sugar|cheeni|namak|paneer|curd|dahi|butter|kilo|kg|gram|gm|ltr|litre|packet|pack|thought|note|idea|baat|likh|rakhna|total|how much|kitna|kitne|what|kaun|kya|change|edit|update|delete|remove|cancel|hata|badal|fix|typo|convert|phone|mobile|number|contact|date|birthday|otp|pin)\b/i;

  const looksLikePhoneOrDateInput =
    Boolean(effectiveText) &&
    /(?:\+\d{1,3}[\s.-]?)?\b\d{8,15}\b|(?:\+\d{1,3}[\s.-]?)?\d{3,5}[\s.-]\d{4,6}|\b(?:\d{4}[-/]\d{1,2}[-/]\d{1,2}|\d{1,2}[-/]\d{1,2}[-/]\d{2,4})\b/.test(
      effectiveText
    );

  const useFastMathPath = Boolean(
    !hasAttachments &&
      !currencyOnlyMatch &&
      !looksLikePhoneOrDateInput &&
      preCalc &&
      preCalc.mathSteps.length >= 1 &&
      preCalc.mathEquation !== null &&
      preCalc.items.length === 0 &&
      preCalc.mathResultPaise !== null &&
      !FAST_MATH_BLOCK_RE.test(effectiveText)
  );

  // Fast deterministic parser for crystal-clear unambiguous commands, inline corrections, and contextual follow-ups
  const runDeterministicUtteranceMatch = (minConfidence = 0.85) => {
    if (
      passAudioToParser ||
      hasAttachments ||
      currencyOnlyMatch ||
      useFastMathPath ||
      !effectiveText ||
      !knowledgeContext
    ) {
      return null;
    }
    const candidate = parseUtteranceV2Deterministically({
      rawText: effectiveText,
      kb: knowledgeContext,
      defaultCurrency,
      todayYmd: localTodayYmd,
      localTimeHm,
      timezoneOffsetMinutes: activeOffsetMin,
      nowMs: startedAt,
      language: activeLanguage,
      recentActions: recentActionHints,
      pendingClarification,
    });
    if (
      candidate &&
      candidate.v2Output.actions.length > 0 &&
      candidate.v2Output.actions.every((a) => a.confidence >= minConfidence)
    ) {
      return candidate;
    }
    return null;
  };

  const deterministicPrecheck =
    !hasAttachments &&
    !isPureOpeningGreeting &&
    !isFollowUpGreeting &&
    !isSmallTalkQuestion &&
    !isPendingClarificationAck &&
    !isStandaloneAckOrThanks &&
    !looksLikePhoneOrDateInput
      ? runDeterministicUtteranceMatch(hasGeminiKey ? 0.91 : 0.85)
      : null;

  const isSafeDeterministicFastPath = Boolean(
    deterministicPrecheck &&
      (!hasGeminiKey ||
        (!deterministicPrecheck.needsClarification && deterministicPrecheck.operations.length > 0) ||
        (deterministicPrecheck.needsClarification &&
          /^(?:v2_unknown_or_clarify|v2_multi_action_segmented|v2_followup_|inline_correction|lend_clarify|remind)/i.test(
            deterministicPrecheck.ruleLabel
          )))
  );

  const fastDeterministicMatch = isSafeDeterministicFastPath ? deterministicPrecheck : null;

  const isMathRequest = Boolean(
    useFastMathPath ||
      fastDeterministicMatch?.v2Output.actions.some((a) => a.intent === 'calculate')
  );

  // Check if current incremental math references prior calculation_entries in this conversation ("Isme 20 aur jod do...")
  let accumulatedCalcOverride: { equation: string; resultPaise: number } | null = null;
  if (
    isMathRequest &&
    conversationId &&
    preCalc &&
    preCalc.mathSteps.length === 1 &&
    preCalc.mathSteps[0].label === '__incremental__' &&
    /\b(?:isme|issme|usme)\b/i.test(effectiveText)
  ) {
    const priorRows = db
      .prepare(
        `SELECT id, operator, amount_paise FROM calculation_entries
         WHERE conversation_id = ? AND is_expense = 0
         ORDER BY id ASC`
      )
      .all(conversationId) as Array<{ id: number; operator: string; amount_paise: number }>;

    if (priorRows.length > 0) {
      const priorSteps = priorRows.map((r) => ({
        id: `prior-${r.id}`,
        operator: (r.operator as '+' | '-' | '*' | '/') || '+',
        amountPaise: r.amount_paise,
        amount: r.amount_paise / 100,
      }));
      const priorEval = evaluateCalcSteps(priorSteps);
      if (priorEval.resultPaise !== null) {
        const merged = evaluateCalcSteps([
          {
            id: 'prior-base',
            operator: '+',
            amountPaise: priorEval.resultPaise,
            amount: priorEval.resultPaise / 100,
          },
          {
            ...preCalc.mathSteps[0],
            label: undefined,
          },
        ]);
        if (merged.equation && merged.resultPaise !== null) {
          accumulatedCalcOverride = {
            equation: merged.equation,
            resultPaise: merged.resultPaise,
          };
        }
      }
    }
  }

  const runOfflineKbFallback = () =>
    !passAudioToParser && !currencyOnlyMatch && !useFastMathPath && effectiveText && knowledgeContext
      ? tryKnowledgeBaseMultiOrCorrectionFallback({
          rawText: effectiveText,
          kb: knowledgeContext,
          defaultCurrency,
          todayYmd: localTodayYmd,
          localTimeHm,
          timezoneOffsetMinutes: activeOffsetMin,
          language: activeLanguage,
          recentActions: recentActionHints,
          pendingClarification,
        })
      : null;

  const offlineFallbackMatch =
    !hasGeminiKey && !fastDeterministicMatch ? runOfflineKbFallback() : null;

  const buildClarificationFallbackPayload = (reasonNote: string): GeminiParsedPayload => {
    const question = `I heard "${effectiveText}", could you clarify whether this is an expense, reminder, grocery item, money lent, or note?`;
    validationWarnings.push(reasonNote);
    return {
      transcript: effectiveText,
      reasoning: reasonNote,
      needsClarification: true,
      clarificationQuestion: question,
      replyText: question,
      conversationTitle: effectiveText.slice(0, 40) || 'Clarification',
      operations: [],
      v2Output: {
        actions: [
          {
            intent: 'unknown_or_clarify',
            entities: {},
            source_span: effectiveText,
            confidence: 0.4,
            needs_clarification: true,
            clarification_question: question,
          },
        ],
        needs_clarification: true,
        clarification_question: question,
      },
    };
  };

  let parsed: GeminiParsedPayload;
  let fastMathEquationOverride: string | null =
    accumulatedCalcOverride?.equation ?? fastDeterministicMatch?.mathEquation ?? null;
  const intentStartedAt = Date.now();

  if (currencyOnlyMatch) {
    intentParsingMs = Math.max(1, Date.now() - intentStartedAt);
    modelUsed = 'deterministic-currency';
    processSteps.push({
      content: 'Converted currency deterministically',
      status: 'completed',
    });
    parsed = currencyOnlyMatch;
  } else if (useFastMathPath && preCalc && preCalc.mathResultPaise !== null) {
    intentParsingMs = Math.max(1, Date.now() - intentStartedAt);
    modelUsed = 'deterministic-calculator';
    const resultPaise = accumulatedCalcOverride?.resultPaise ?? preCalc.mathResultPaise;
    const formattedResult = formatPaiseAmount(resultPaise);
    const equation = accumulatedCalcOverride?.equation || preCalc.mathEquation || formattedResult;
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
  } else if (isPureOpeningGreeting) {
    intentParsingMs = Math.max(1, Date.now() - intentStartedAt);
    modelUsed = 'conversational-greeting';
    parsed = {
      transcript: effectiveText,
      reasoning: 'New conversation greeting with no action requested.',
      needsClarification: false,
      clarificationQuestion: '',
      replyText:
        'Hi! Ready whenever you want to log an expense, reminder, grocery item, money lent, or calculation.',
      conversationTitle: 'Greeting',
      operations: [],
      v2Output: {
        actions: [
          {
            intent: 'general_chat',
            entities: {},
            source_span: effectiveText,
            confidence: 0.96,
            needs_clarification: false,
            clarification_question: null,
          },
        ],
        needs_clarification: false,
        clarification_question: null,
      },
    };
  } else if (isFollowUpGreeting) {
    intentParsingMs = Math.max(1, Date.now() - intentStartedAt);
    modelUsed = 'conversational-followup';
    parsed = {
      transcript: effectiveText,
      reasoning: 'Mid-conversation greeting; keeping active conversation context without repeating onboarding prompt.',
      needsClarification: false,
      clarificationQuestion: '',
      replyText: 'Yes, I am listening — go ahead.',
      conversationTitle: 'Conversation',
      operations: [],
      v2Output: {
        actions: [
          {
            intent: 'general_chat',
            entities: {},
            source_span: effectiveText,
            confidence: 0.95,
            needs_clarification: false,
            clarification_question: null,
          },
        ],
        needs_clarification: false,
        clarification_question: null,
      },
    };
  } else if (isSmallTalkQuestion) {
    intentParsingMs = Math.max(1, Date.now() - intentStartedAt);
    modelUsed = 'conversational-chat';
    parsed = {
      transcript: effectiveText,
      reasoning: 'Conversational question with no workspace mutation required.',
      needsClarification: false,
      clarificationQuestion: '',
      replyText:
        'Doing well! Go ahead whenever you want to track an expense, reminder, grocery item, lending note, or quick math.',
      conversationTitle: 'Conversation',
      operations: [],
      v2Output: {
        actions: [
          {
            intent: 'general_chat',
            entities: {},
            source_span: effectiveText,
            confidence: 0.95,
            needs_clarification: false,
            clarification_question: null,
          },
        ],
        needs_clarification: false,
        clarification_question: null,
      },
    };
  } else if (isPendingClarificationAck && pendingClarification) {
    intentParsingMs = Math.max(1, Date.now() - intentStartedAt);
    modelUsed = 'pending-clarification-ack';
    const rePromptQuestion =
      pendingClarification.question?.trim() || 'Could you please clarify the missing detail?';
    parsed = {
      transcript: effectiveText,
      reasoning: 'User acknowledged pending clarification; re-prompting for the missing detail.',
      needsClarification: true,
      clarificationQuestion: rePromptQuestion,
      replyText: `Got it — ${rePromptQuestion}`,
      conversationTitle: 'Clarification',
      operations: [],
      v2Output: {
        actions: [
          {
            intent: 'unknown_or_clarify',
            entities: {
              ...(pendingClarification.amountPaise
                ? { amount_paise: pendingClarification.amountPaise }
                : {}),
              ...(pendingClarification.currency
                ? { currency: pendingClarification.currency }
                : {}),
              ...(pendingClarification.person ? { person: pendingClarification.person } : {}),
              ...(pendingClarification.dueAtLocal
                ? { due_at_local: pendingClarification.dueAtLocal }
                : {}),
              ...(typeof pendingClarification.relativeMinutes === 'number'
                ? { relative_minutes: pendingClarification.relativeMinutes }
                : {}),
              ...(pendingClarification.title ? { title: pendingClarification.title } : {}),
            },
            source_span: effectiveText,
            confidence: 0.9,
            needs_clarification: true,
            clarification_question: rePromptQuestion,
          },
        ],
        needs_clarification: true,
        clarification_question: rePromptQuestion,
      },
    };
  } else if (isStandaloneAckOrThanks) {
    intentParsingMs = Math.max(1, Date.now() - intentStartedAt);
    modelUsed = 'conversational-ack';
    const isThanks = /\b(?:thanks?|thank\s+you|shukriya|dhanyawad)\b/i.test(effectiveText);
    const isBye = /\b(?:bye|good\s+night)\b/i.test(effectiveText);
    parsed = {
      transcript: effectiveText,
      reasoning: 'Short conversational acknowledgment with no database mutation requested.',
      needsClarification: false,
      clarificationQuestion: '',
      replyText: isThanks
        ? "You're welcome! Let me know whenever you want to add or check something."
        : isBye
        ? 'Take care! Your updates and reminders are saved.'
        : 'Got it. Let me know whenever you want to log or ask anything else.',
      conversationTitle: 'Conversation',
      operations: [],
      v2Output: {
        actions: [
          {
            intent: 'general_chat',
            entities: {},
            source_span: effectiveText,
            confidence: 0.95,
            needs_clarification: false,
            clarification_question: null,
          },
        ],
        needs_clarification: false,
        clarification_question: null,
      },
    };
  } else if (fastDeterministicMatch) {
    intentParsingMs = Math.max(1, Date.now() - intentStartedAt);
    modelUsed = 'deterministic-fastpath';
    processSteps.push({
      content: `Segmented ${fastDeterministicMatch.v2Output.actions.length} action(s) (${fastDeterministicMatch.ruleLabel})`,
      status: 'completed',
    });
    parsed = {
      transcript: fastDeterministicMatch.transcript,
      reasoning: fastDeterministicMatch.reasoning,
      needsClarification: fastDeterministicMatch.needsClarification,
      clarificationQuestion: fastDeterministicMatch.clarificationQuestion,
      replyText:
        accumulatedCalcOverride?.equation || fastDeterministicMatch.replyText,
      conversationTitle: fastDeterministicMatch.conversationTitle,
      operations: fastDeterministicMatch.operations,
      v2Output: fastDeterministicMatch.v2Output,
    };
  } else if (hasGeminiKey) {
    const snap = isStandaloneDocumentTurn
      ? { snapshot: '', cacheHit: false }
      : getWorkspaceSnapshotWithCache(defaultCurrency);
    snapshotCacheHit = snap.cacheHit;
    modelUsed = hasAttachments ? getConfiguredDocumentModel() : getConfiguredIntentModel();
    if (hasAttachments) {
      params.onStageChange?.({
        status: 'understanding',
        label: 'Understanding document layout, dates, amounts & categories…',
        progress: 58,
      });
    }

    try {
      const geminiResult = await understandConversationWithGemini({
        text: effectiveText,
        audioBase64: passAudioToParser ? params.audioBase64 : undefined,
        audioMimeType: passAudioToParser ? params.audioMimeType : undefined,
        attachments: attachmentsToAnalyze.length > 0 ? attachmentsToAnalyze : undefined,
        source: params.source,
        conversationId,
        language: activeLanguage,
        currency: defaultCurrency,
        recentContext,
        workspaceSnapshot: snap.snapshot,
        knowledgeContext,
        learningMemoryHints,
        timezone: activeTimezone,
        timezoneOffsetMinutes: activeOffsetMin,
      });
      intentParsingMs = geminiResult.intentParsingMs;
      modelUsed = geminiResult.modelUsed;
      geminiContextCacheHit = Boolean(geminiResult.contextCacheHit);
      parsed = {
        transcript: geminiResult.transcript,
        reasoning: sanitizeUserFacingText(geminiResult.reasoning),
        needsClarification: geminiResult.needsClarification,
        clarificationQuestion: sanitizeUserFacingText(geminiResult.clarificationQuestion),
        replyText: sanitizeUserFacingText(geminiResult.replyText),
        conversationTitle: geminiResult.conversationTitle,
        operations:
          geminiResult.documentQuality === 'unreadable' ||
          geminiResult.documentQuality === 'no_actionable_content'
            ? []
            : geminiResult.operations,
        v2Output: geminiResult.v2Output,
        structuredActions: geminiResult.structuredActions,
        modelUsed: geminiResult.modelUsed,
        intentParsingMs: geminiResult.intentParsingMs,
        documentQuality: geminiResult.documentQuality,
        documentSummary: geminiResult.documentSummary,
        documentStatus: geminiResult.documentStatus,
        reviewItems: geminiResult.reviewItems,
      };

      // Guard against model returning a generic greeting loop or empty fallback instead of intent routing
      if (
        !hasAttachments &&
        parsed.operations.length === 0 &&
        (isDisallowedGenericGreeting(parsed.replyText) ||
          (!parsed.needsClarification &&
            parsed.v2Output.actions.every(
              (a) => a.intent === 'unknown_or_clarify' || a.intent === 'general_chat'
            )))
      ) {
        const rescuedDet = runDeterministicUtteranceMatch(0.8);
        const rescuedKb = !rescuedDet ? runOfflineKbFallback() : null;
        if (rescuedDet) {
          validationWarnings.push('Rescued generic/empty Gemini response via deterministic parser.');
          modelUsed = `${modelUsed}+deterministic-rescue`;
          parsed = {
            transcript: rescuedDet.transcript,
            reasoning: rescuedDet.reasoning,
            needsClarification: rescuedDet.needsClarification,
            clarificationQuestion: rescuedDet.clarificationQuestion,
            replyText: rescuedDet.replyText,
            conversationTitle: rescuedDet.conversationTitle,
            operations: rescuedDet.operations,
            v2Output: rescuedDet.v2Output,
          };
        } else if (rescuedKb) {
          validationWarnings.push('Rescued generic/empty Gemini response via offline KB fallback.');
          modelUsed = `${modelUsed}+kb-rescue`;
          parsed = rescuedKb.parsed;
        } else if (isDisallowedGenericGreeting(parsed.replyText) || !parsed.replyText.trim()) {
          parsed = buildClarificationFallbackPayload(
            'Replaced disallowed generic greeting from model with transcript-preserving clarification.'
          );
        }
      }

      processSteps.push({
        content:
          parsed.reasoning ||
          `Understood ${parsed.v2Output.actions.length} structured action(s)`,
        status: 'completed',
      });
    } catch (geminiErr: unknown) {
      const msg = geminiErr instanceof Error ? geminiErr.message : String(geminiErr);
      if (hasAttachments) {
        console.error('[Document Understanding Error]', msg);
        intentParsingMs = Math.max(1, Date.now() - intentStartedAt);
        modelUsed = 'document-error';
        const safeErr = sanitizeUserFacingText(msg);
        parsed = {
          transcript: effectiveText || `[Attached: ${validatedAttachments.map((a) => a.name).join(', ')}]`,
          reasoning: 'Could not read the uploaded file reliably.',
          needsClarification: false,
          clarificationQuestion: '',
          replyText: safeErr || 'Could not read the uploaded file clearly. Please try uploading a clearer image or PDF.',
          conversationTitle: validatedAttachments[0]?.name?.slice(0, 40) || 'Document',
          operations: [],
          v2Output: {
            actions: [],
            needs_clarification: false,
            clarification_question: null,
          },
          documentQuality: 'unreadable',
          documentStatus: 'failed',
          reviewItems: [],
        };
        processSteps.push({
          content: 'Document analysis could not complete cleanly',
          status: 'completed',
        });
      } else {
        const rescuedDeterministic = runDeterministicUtteranceMatch(0.8);
        const rescuedKbFallback = !rescuedDeterministic ? runOfflineKbFallback() : null;
        if (rescuedDeterministic) {
          console.warn('[Intent Fallback] Using deterministic parser due to:', msg);
          intentParsingMs = Math.max(1, Date.now() - intentStartedAt);
          modelUsed = 'deterministic-fallback';
          processSteps.push({
            content: `Segmented ${rescuedDeterministic.v2Output.actions.length} action(s) (${rescuedDeterministic.ruleLabel})`,
            status: 'completed',
          });
          parsed = {
            transcript: rescuedDeterministic.transcript,
            reasoning: rescuedDeterministic.reasoning,
            needsClarification: rescuedDeterministic.needsClarification,
            clarificationQuestion: rescuedDeterministic.clarificationQuestion,
            replyText:
              accumulatedCalcOverride?.equation || rescuedDeterministic.replyText,
            conversationTitle: rescuedDeterministic.conversationTitle,
            operations: rescuedDeterministic.operations,
            v2Output: rescuedDeterministic.v2Output,
          };
        } else if (rescuedKbFallback) {
          console.warn('[Intent Fallback] Using offline KB fallback due to:', msg);
          intentParsingMs = Math.max(1, Date.now() - intentStartedAt);
          modelUsed = 'offline-kb-fallback';
          processSteps.push({
            content: `Matched offline rule (${rescuedKbFallback.ruleLabel})`,
            status: 'completed',
          });
          parsed = rescuedKbFallback.parsed;
        } else {
          console.error('[Intent Failure] Preserving transcript & asking clarification:', msg);
          intentParsingMs = Math.max(1, Date.now() - intentStartedAt);
          modelUsed = 'clarify-fallback';
          parsed = buildClarificationFallbackPayload(
            `Intent parsing fallback after error: ${sanitizeUserFacingText(msg)}`
          );
          processSteps.push({
            content: 'Preserved transcript and asked for clarification after parser failure',
            status: 'completed',
          });
        }
      }
    }
  } else if (offlineFallbackMatch) {
    intentParsingMs = Math.max(1, Date.now() - intentStartedAt);
    modelUsed = 'offline-kb-fallback';
    processSteps.push({
      content: `Matched offline rule (${offlineFallbackMatch.ruleLabel})`,
      status: 'completed',
    });
    parsed = offlineFallbackMatch.parsed;
  } else {
    intentParsingMs = Math.max(1, Date.now() - intentStartedAt);
    modelUsed = 'clarify-fallback';
    parsed = buildClarificationFallbackPayload(
      'Utterance did not match a deterministic rule and the smart understanding key is unavailable; preserved transcript for clarification.'
    );
    processSteps.push({
      content: 'Preserved transcript and asked for clarification',
      status: 'completed',
    });
  }

  const persistStartedAt = Date.now();
  if (hasAttachments) {
    params.onStageChange?.({
      status: 'processing',
      label: 'Preparing categorized action preview…',
      progress: 85,
    });
  }
  const safeOperations = sanitizeOperations(parsed.operations, localTodayYmd);
  const prebuiltReviewItems = Array.isArray(parsed.reviewItems) ? parsed.reviewItems : [];
  const pendingDrafts = operationsToPendingDrafts({
    operations: safeOperations,
    existingReviewItems: prebuiltReviewItems,
    defaultCurrency,
    todayYmd: localTodayYmd,
    timezoneOffsetMinutes: activeOffsetMin,
    v2Actions: parsed.v2Output?.actions,
    prefixId: `draft-${conversationId || 'new'}-${Date.now()}`,
  });
  const computedDocStatus: DocumentProcessingStatus | undefined = hasAttachments
    ? parsed.documentStatus ||
      (parsed.documentQuality === 'unreadable'
        ? 'failed'
        : pendingDrafts.length > 0
        ? 'needs_review'
        : 'completed')
    : undefined;

  // Rule 17: Keep valid items alongside any uncertain item that needs clarification
  const hasFlaggedPending = pendingDrafts.some((d) => d.needsClarification);
  const needsClarification = Boolean(
    parsed.needsClarification || parsed.v2Output?.needs_clarification || hasFlaggedPending
  );
  const clarificationQuestion = needsClarification
    ? parsed.clarificationQuestion ||
      parsed.v2Output?.clarification_question ||
      pendingDrafts.find((d) => d.needsClarification)?.reason ||
      parsed.replyText ||
      'Could you please clarify?'
    : null;

  if (!conversationId) {
    const convTitle =
      parsed.conversationTitle ||
      (effectiveText || parsed.transcript || validatedAttachments[0]?.name || '').slice(0, 40) ||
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

  const attachmentTag = hasAttachments
    ? `[Attached: ${validatedAttachments.map((a) => a.name).join(', ')}]`
    : '';
  const finalUserTranscript =
    [effectiveText || (!hasAttachments ? parsed.transcript : ''), attachmentTag]
      .filter(Boolean)
      .join('\n') || parsed.transcript || '';
  const deterministicCalc = preCalc || parseLiveUtteranceDeterministically(finalUserTranscript);

  let userMessageId = existingUserMessageId;
  if (!userMessageId) {
    const userMsgInfo = db
      .prepare(
        `INSERT INTO messages (conversation_id, role, source, raw_text, transcript_language, needs_clarification, clarification_question, actions_json, trace_steps_json, created_at)
         VALUES (?, 'user', ?, ?, ?, 0, NULL, '[]', '[]', ?)`
      )
      .run(conversationId, params.source, finalUserTranscript, activeLanguage, now);
    userMessageId = Number(userMsgInfo.lastInsertRowid);
  }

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

  // Strict confirmation-before-save: NEVER write expenses, groceries, reminders, money_lent, or thoughts before explicit user confirmation.
  const executedActions: ExecutedActionRecord[] = [];
  const reviewStatus: PendingReviewStatus | null =
    pendingDrafts.length > 0 ? 'pending' : null;

  if (pendingDrafts.length > 0) {
    for (const draft of pendingDrafts) {
      processSteps.push({
        content: `Prepared preview (${draft.targetSection.replace('_', ' ')}): ${draft.label || 'Needs details'}`,
        status: 'completed',
      });
    }
  } else if (!useFastMathPath) {
    processSteps.push({
      content: needsClarification
        ? 'Requested clarification before preparing action'
        : deterministicCalc.mathSteps.length > 0 && deterministicCalc.mathEquation
        ? `Calculated ${deterministicCalc.mathEquation}`
        : 'Prepared direct conversational response',
      status: 'completed',
    });
  }

  // Persist structured v2 intent tracking & pure math steps (do NOT log is_expense=1 before user confirmation)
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

    if (!needsClarification && deterministicCalc.mathSteps.length > 0) {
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
    }
  });
  recordIntentAndCalcTx();

  let replyText = '';
  if (pendingDrafts.length > 0) {
    replyText = sanitizeUserFacingText(
      buildPendingPreviewReplyText(pendingDrafts, {
        clarificationQuestion,
        defaultCurrency,
        timezoneOffsetMinutes: activeOffsetMin,
      })
    );
  } else {
    const rawReplyText =
      hasAttachments && parsed.replyText && parsed.replyText.trim()
        ? parsed.replyText.trim()
        : buildConfirmedReplyText({
            executedActions: [],
            defaultCurrency,
            geminiReply: parsed.replyText,
            language: activeLanguage,
            mathEquation:
              fastMathEquationOverride ||
              (deterministicCalc.mathSteps.length > 0 ? deterministicCalc.mathEquation : null),
            needsClarification,
            clarificationQuestion,
            rawUserText: finalUserTranscript,
            allowGreeting: isPureOpeningGreeting,
          });
    replyText = sanitizeUserFacingText(rawReplyText);
  }

  const thinkingMs = Math.max(15, Date.now() - startedAt);
  const actionPersistenceMs = Math.max(1, Date.now() - persistStartedAt);
  const pendingBreakdown =
    pendingDrafts.length > 0
      ? pendingDrafts
          .map((d) => `${d.targetSection.replace('_', ' ')}: ${d.label || 'Needs details'}`)
          .join('; ')
      : '';
  const rawFinalReasoning =
    parsed.reasoning && pendingBreakdown
      ? `${parsed.reasoning}\n\nStaged for confirmation: ${pendingBreakdown}.`
      : parsed.reasoning ||
        (pendingBreakdown
          ? `Prepared ${pendingDrafts.length} pending item(s) for confirmation: ${pendingBreakdown}.`
          : `Answered directly using your current ${formatCurrencyForSummary(defaultCurrency)} workspace snapshot.`);
  const finalReasoning = sanitizeUserFacingText(rawFinalReasoning);
  const sanitizedSteps = processSteps.map((st) => ({
    ...st,
    content: sanitizeUserFacingText(st.content),
  }));

  db.prepare(
    `UPDATE messages
     SET raw_text = ?, actions_json = '[]', trace_steps_json = ?, reasoning = ?, thinking_ms = ?, needs_clarification = ?, clarification_question = ?, review_items_json = ?, review_status = ?, document_status = ?
     WHERE id = ?`
  ).run(
    replyText,
    JSON.stringify(sanitizedSteps),
    finalReasoning,
    thinkingMs,
    needsClarification ? 1 : 0,
    clarificationQuestion,
    JSON.stringify(pendingDrafts),
    reviewStatus,
    computedDocStatus ?? null,
    assistantMessageId
  );

  if (attachmentsToAnalyze.length > 0 && computedDocStatus !== 'failed') {
    for (const att of attachmentsToAnalyze) {
      saveProcessedDocumentMetadata({
        userKey: activeUserKey,
        fileHash: att.sha256,
        fileName: att.name,
        mimeType: att.mimeType,
        fileSize: att.sizeBytes,
        conversationId,
        messageId: assistantMessageId,
        status: computedDocStatus || 'completed',
        actions: [],
      });
    }
  }

  appendConversationContextCache(conversationId, [
    { role: 'user', raw_text: finalUserTranscript, actions_json: '[]' },
    { role: 'assistant', raw_text: replyText, actions_json: '[]' },
  ]);

  const timings = {
    transcriptionMs,
    intentParsingMs,
    actionPersistenceMs,
    totalMs: thinkingMs,
    cacheHits: {
      conversationContext: conversationContextCacheHit,
      workspaceSnapshot: snapshotCacheHit,
      geminiContext: geminiContextCacheHit,
      learningMemoryHits: learningMemoryHints.length,
    },
  };

  const allValidationErrors = [
    ...validationWarnings,
    ...(needsClarification && clarificationQuestion ? [clarificationQuestion] : []),
  ];

  logIntelligencePipelineRun({
    turnId: cleanIdempotencyKey || `turn-${conversationId}-${assistantMessageId}`,
    userKey: activeUserKey,
    source: params.source,
    transcript: finalUserTranscript,
    detectedIntents: (parsed.v2Output?.actions || []).map((a) => ({
      intent: a.intent,
      confidence: a.confidence,
      needs_clarification: a.needs_clarification,
    })),
    extractedEntities: (parsed.v2Output?.actions || []).map((a) => a.entities),
    validationErrors: allValidationErrors,
    executionResults: pendingDrafts.map((d) => ({
      status: 'pending_confirmation',
      actionType: d.actionType,
      targetSection: d.targetSection,
      label: d.label,
    })),
    memoryHitsCount: learningMemoryHints.length,
    modelUsed,
    latencyMs: thinkingMs,
  });

  console.info('[SuniO Pipeline]', {
    source: params.source,
    model: modelUsed,
    memoryHits: learningMemoryHints.length,
    ...timings,
    pendingCount: pendingDrafts.length,
  });

  const workspaceUpdates =
    executedActions.length > 0 ? buildWorkspaceUpdatesForActions(executedActions) : undefined;

  const responsePayload: ProcessCommandResponse = {
    conversationId,
    userMessageId,
    assistantMessageId,
    transcript: finalUserTranscript,
    replyText,
    needsClarification,
    clarificationQuestion,
    actions: executedActions,
    ...(workspaceUpdates ? { workspaceUpdates } : {}),
    v2Actions: parsed.v2Output?.actions,
    structuredActions: parsed.structuredActions,
    processSteps: sanitizedSteps,
    reasoning: finalReasoning,
    thinkingMs,
    timings,
    documentStatus: computedDocStatus,
    reviewItems: pendingDrafts.length > 0 ? pendingDrafts : undefined,
    reviewStatus,
  };

  if (cleanIdempotencyKey) {
    db.prepare(
      `INSERT OR REPLACE INTO idempotency_keys (key, response_json, created_at) VALUES (?, ?, ?)`
    ).run(cleanIdempotencyKey, JSON.stringify(responsePayload), now);
    pruneOldIdempotencyKeys();
  }

  return responsePayload;
}

function operationsToPendingDrafts(params: {
  operations: ParsedOperation[];
  existingReviewItems?: ReviewActionDraft[];
  defaultCurrency: string;
  todayYmd: string;
  timezoneOffsetMinutes: number;
  v2Actions?: SunioV2ParserOutput['actions'];
  prefixId: string;
}): ReviewActionDraft[] {
  const drafts: ReviewActionDraft[] = [];
  const defaultCur = (params.defaultCurrency || 'INR').toUpperCase();

  for (let i = 0; i < params.operations.length; i++) {
    const op = params.operations[i];
    const id = `${params.prefixId}-${i}`;

    if (op.type === 'expense_add') {
      drafts.push({
        id,
        actionType: 'expense_add',
        targetSection: 'expenses',
        label: (op.item || '').trim(),
        amount: op.amount ?? null,
        unitQuantity: op.unitQuantity ?? null,
        unit: op.unit ?? null,
        unitPrice: op.unitPrice ?? null,
        priceMode: op.priceMode ?? (op.unitPrice ? 'unit' : 'total'),
        currency: (op.currency || defaultCur).toUpperCase(),
        category: normalizeExpenseUiCategory(op.category, op.item),
        date: validateAndNormalizeDate(op.date, params.todayYmd),
        content: op.notes?.trim() || null,
        confidence: 0.95,
      });
    } else if (op.type === 'expense_update') {
      drafts.push({
        id,
        actionType: 'expense_update',
        targetSection: 'expenses',
        label: (op.item || op.matchQuery || 'Expense').trim(),
        targetId: op.targetId ?? null,
        matchQuery: op.matchQuery ?? op.item ?? null,
        amount: op.amount ?? null,
        unitQuantity: op.unitQuantity ?? null,
        unit: op.unit ?? null,
        unitPrice: op.unitPrice ?? null,
        priceMode: op.priceMode ?? undefined,
        currency: (op.currency || defaultCur).toUpperCase(),
        category: op.category?.trim()
          ? normalizeExpenseUiCategory(op.category, op.item || op.matchQuery)
          : undefined,
        date: op.date ? validateAndNormalizeDate(op.date, params.todayYmd) : null,
        confidence: 0.92,
      });
    } else if (op.type === 'expense_delete') {
      drafts.push({
        id,
        actionType: 'expense_delete',
        targetSection: 'expenses',
        label: (op.item || op.matchQuery || 'Expense').trim(),
        targetId: op.targetId ?? null,
        matchQuery: op.matchQuery ?? op.item ?? null,
        confidence: 0.92,
      });
    } else if (op.type === 'reminder_add') {
      drafts.push({
        id,
        actionType: 'reminder_add',
        targetSection: 'reminders',
        label: (op.title || '').trim(),
        dueAt: op.due_at || null,
        isAllDay: Boolean(op.isAllDay),
        confidence: 0.95,
      });
    } else if (op.type === 'reminder_update') {
      drafts.push({
        id,
        actionType: 'reminder_update',
        targetSection: 'reminders',
        label: (op.title || op.matchQuery || 'Reminder').trim(),
        targetId: op.targetId ?? null,
        matchQuery: op.matchQuery ?? op.title ?? null,
        dueAt: op.due_at || null,
        isAllDay: op.isAllDay,
        confidence: 0.92,
      });
    } else if (op.type === 'reminder_delete' || op.type === 'reminder_complete') {
      drafts.push({
        id,
        actionType: op.type,
        targetSection: 'reminders',
        label: (op.title || op.matchQuery || 'Reminder').trim(),
        targetId: op.targetId ?? null,
        matchQuery: op.matchQuery ?? op.title ?? null,
        confidence: 0.92,
      });
    } else if (op.type === 'grocery_add') {
      drafts.push({
        id,
        actionType: 'grocery_add',
        targetSection: 'grocery',
        label: (op.item || '').trim(),
        quantity: op.quantity?.trim() || '',
        category: op.category?.trim() || 'Groceries',
        date: op.needed_date ? validateAndNormalizeDate(op.needed_date, params.todayYmd) : null,
        confidence: 0.95,
      });
    } else if (op.type === 'grocery_update') {
      drafts.push({
        id,
        actionType: 'grocery_update',
        targetSection: 'grocery',
        label: (op.item || op.matchQuery || 'Grocery item').trim(),
        targetId: op.targetId ?? null,
        matchQuery: op.matchQuery ?? op.item ?? null,
        quantity: op.quantity?.trim() ?? '',
        date: op.needed_date ?? null,
        confidence: 0.92,
      });
    } else if (op.type === 'grocery_remove' || op.type === 'grocery_complete') {
      drafts.push({
        id,
        actionType: op.type,
        targetSection: 'grocery',
        label: (op.item || op.matchQuery || 'Grocery item').trim(),
        targetId: op.targetId ?? null,
        matchQuery: op.matchQuery ?? op.item ?? null,
        confidence: 0.92,
      });
    } else if (op.type === 'money_lent_add') {
      drafts.push({
        id,
        actionType: 'money_lent_add',
        targetSection: 'money_lent',
        label: (op.person || '').trim(),
        person: (op.person || '').trim(),
        amount: op.amount ?? null,
        currency: (op.currency || defaultCur).toUpperCase(),
        date: validateAndNormalizeDate(op.date, params.todayYmd),
        content: op.notes?.trim() || null,
        confidence: 0.95,
      });
    } else if (op.type === 'money_lent_update') {
      drafts.push({
        id,
        actionType: 'money_lent_update',
        targetSection: 'money_lent',
        label: (op.person || op.matchQuery || 'Money Lent').trim(),
        person: (op.person || op.matchQuery || '').trim() || undefined,
        targetId: op.targetId ?? null,
        matchQuery: op.matchQuery ?? op.person ?? null,
        amount: op.amount ?? null,
        currency: (op.currency || defaultCur).toUpperCase(),
        date: op.date ? validateAndNormalizeDate(op.date, params.todayYmd) : null,
        confidence: 0.92,
      });
    } else if (op.type === 'money_lent_repaid' || op.type === 'money_lent_delete') {
      drafts.push({
        id,
        actionType: op.type,
        targetSection: 'money_lent',
        label: (op.person || op.matchQuery || 'Money Lent').trim(),
        person: (op.person || op.matchQuery || '').trim() || undefined,
        targetId: op.targetId ?? null,
        matchQuery: op.matchQuery ?? op.person ?? null,
        confidence: 0.92,
      });
    } else if (op.type === 'thought_add') {
      drafts.push({
        id,
        actionType: 'thought_add',
        targetSection: 'thoughts',
        label: (op.content || '').trim(),
        content: (op.content || '').trim(),
        topic: op.topic?.trim() || 'General',
        confidence: 0.95,
      });
    } else if (op.type === 'thought_update' || op.type === 'thought_delete') {
      drafts.push({
        id,
        actionType: op.type,
        targetSection: 'thoughts',
        label: (op.content || op.matchQuery || 'Thought').trim(),
        content: op.content?.trim() || null,
        topic: op.topic?.trim() || undefined,
        targetId: op.targetId ?? null,
        matchQuery: op.matchQuery ?? op.content ?? null,
        confidence: 0.92,
      });
    }
  }

  // Merge existing review items (e.g. from document extraction or incomplete items) without duplicating
  if (params.existingReviewItems && params.existingReviewItems.length > 0) {
    for (const item of params.existingReviewItems) {
      const dup = drafts.some(
        (d) =>
          d.actionType === item.actionType &&
          d.label.toLowerCase() === (item.label || '').trim().toLowerCase() &&
          (d.amount ?? null) === (item.amount ?? null)
      );
      if (!dup) {
        drafts.push({
          ...item,
          id: item.id || `${params.prefixId}-r-${drafts.length}`,
        });
      }
    }
  }

  // Also capture partial/incomplete deterministic v2 clarify actions if not already represented
  if (params.v2Actions && params.v2Actions.length > 0) {
    for (let i = 0; i < params.v2Actions.length; i++) {
      const act = params.v2Actions[i];
      if (!act.needs_clarification) continue;
      const e = act.entities || {};
      const hasPartialEntity = Boolean(
        e.item_name || e.title || e.person || e.due_at_local || typeof e.amount_paise === 'number'
      );
      if (!hasPartialEntity) continue;

      const labelGuess = (e.title || e.item_name || e.person || '').trim();
      const alreadyPresent = drafts.some(
        (d) =>
          (labelGuess && d.label.toLowerCase() === labelGuess.toLowerCase()) ||
          (d.needsClarification && d.reason === act.clarification_question)
      );
      if (alreadyPresent) continue;

      const amt = typeof e.amount_paise === 'number' ? Number((e.amount_paise / 100).toFixed(2)) : null;
      if (e.due_at_local || /\b(?:remind|reminder|yaad)\b/i.test(act.source_span || '')) {
        drafts.push({
          id: `${params.prefixId}-c-${i}`,
          actionType: 'reminder_add',
          targetSection: 'reminders',
          label: e.title || '',
          dueAt: e.due_at_local || null,
          confidence: act.confidence ?? 0.65,
          reason: act.clarification_question || 'Please add reminder title/time before saving.',
          needsClarification: true,
          missingFields: [!e.title ? 'title' : '', !e.due_at_local ? 'due_at' : ''].filter(Boolean),
        });
      } else if (e.person && /\b(?:lent|udhaar|udhar|diye|diya)\b/i.test(act.source_span || '')) {
        drafts.push({
          id: `${params.prefixId}-c-${i}`,
          actionType: 'money_lent_add',
          targetSection: 'money_lent',
          label: e.person,
          person: e.person,
          amount: amt,
          currency: (e.currency || defaultCur).toUpperCase(),
          date: params.todayYmd,
          confidence: act.confidence ?? 0.65,
          reason: act.clarification_question || 'Please enter the amount lent before saving.',
          needsClarification: true,
          missingFields: amt && amt > 0 ? [] : ['amount'],
        });
      } else if (e.item_name || (amt && amt > 0) || e.price_mode === 'missing' || e.price_mode === 'ambiguous') {
        const mode: PriceMode = e.price_mode ?? (amt ? 'total' : 'missing');
        const unitPriceVal =
          mode === 'unit' && typeof e.unit_price_paise === 'number' && e.unit_price_paise > 0
            ? Number((e.unit_price_paise / 100).toFixed(2))
            : null;
        const candidateAmtVal =
          mode === 'ambiguous' && typeof e.unit_price_paise === 'number' && e.unit_price_paise > 0
            ? Number((e.unit_price_paise / 100).toFixed(2))
            : null;
        drafts.push({
          id: `${params.prefixId}-c-${i}`,
          actionType: 'expense_add',
          targetSection: 'expenses',
          label: e.item_name || '',
          amount: amt,
          unitQuantity: typeof e.quantity === 'number' ? e.quantity : null,
          unit: e.unit ?? null,
          unitPrice: unitPriceVal,
          priceMode: mode,
          candidateAmount: candidateAmtVal,
          currency: (e.currency || defaultCur).toUpperCase(),
          category: normalizeExpenseUiCategory(e.category, e.item_name),
          date: params.todayYmd,
          confidence: act.confidence ?? 0.65,
          reason: act.clarification_question || 'Please complete missing details before saving.',
          needsClarification: true,
          missingFields: [
            !e.item_name ? 'item_name' : '',
            mode === 'ambiguous' ? 'price_mode' : !amt || amt <= 0 ? 'amount' : '',
          ].filter(Boolean),
        });
      }
    }
  }

  return drafts;
}

function buildPendingPreviewReplyText(
  drafts: ReviewActionDraft[],
  opts?: {
    clarificationQuestion?: string | null;
    defaultCurrency?: string;
    timezoneOffsetMinutes?: number;
  }
): string {
  const flaggedCount = drafts.filter((d) => d.needsClarification).length;
  const readyCount = drafts.length - flaggedCount;
  const baseLine =
    readyCount > 0 && flaggedCount > 0
      ? `I understood ${readyCount} ${readyCount === 1 ? 'item' : 'items'} and flagged ${flaggedCount} needing details. Review, edit, or confirm below before saving.`
      : flaggedCount > 0
      ? 'I found items that need missing details. Edit and complete them below before saving.'
      : `I understood ${drafts.length} ${drafts.length === 1 ? 'action' : 'actions'}. Review and tap Confirm when ready.`;

  if (opts?.clarificationQuestion && flaggedCount > 0) {
    return `${baseLine} ${opts.clarificationQuestion}`;
  }
  return baseLine;
}

function formatDueAtForSpeech(dueIso?: string | null, offsetMinutes = 0): string {
  if (!dueIso) return '';
  const ms = Date.parse(dueIso);
  if (Number.isNaN(ms)) return dueIso;
  const local = new Date(ms - offsetMinutes * 60 * 1000);
  return local.toISOString().slice(0, 16).replace('T', ' ');
}

function buildPendingSpeechPrompt(
  drafts: ReviewActionDraft[],
  offsetMinutes = 0,
  clarificationQuestion?: string | null
): string {
  if (drafts.length === 0) {
    return clarificationQuestion || 'Could you please clarify what you want me to track?';
  }
  const parts = drafts.slice(0, 5).map((d) => {
    const sym = formatCurrencySymbolForPreview(d.currency);
    if (d.targetSection === 'expenses') {
      const unitInfo =
        d.priceMode === 'unit' && d.unitQuantity && d.unitPrice
          ? ` (${d.unitQuantity} × ${sym}${d.unitPrice} = ${sym}${d.amount})`
          : d.unitQuantity && d.unit
          ? ` (${d.unitQuantity} ${d.unit})`
          : '';
      const amtStr =
        d.priceMode === 'unit' && d.unitQuantity && d.unitPrice
          ? unitInfo
          : typeof d.amount === 'number' && d.amount > 0
          ? `${unitInfo} ${sym}${d.amount}`
          : d.priceMode === 'ambiguous'
          ? ' (total or each needed)'
          : ' (amount needed)';
      return `Expense: ${d.label || 'item'}${amtStr}`;
    }
    if (d.targetSection === 'money_lent') {
      const amtStr = typeof d.amount === 'number' && d.amount > 0 ? ` ${sym}${d.amount}` : ' (amount needed)';
      return `Money lent: ${d.label || d.person || 'person'}${amtStr}`;
    }
    if (d.targetSection === 'grocery') {
      return `Grocery: ${d.label}${d.quantity ? ` (${d.quantity})` : ''}`;
    }
    if (d.targetSection === 'reminders') {
      const when = d.dueAt ? ` at ${formatDueAtForSpeech(d.dueAt, offsetMinutes)}` : '';
      return `Reminder: ${d.label || 'untitled'}${when}`;
    }
    return `Thought: ${d.label}`;
  });
  const suffix =
    drafts.some((d) => d.needsClarification) && clarificationQuestion
      ? ` ${clarificationQuestion}`
      : '';
  return `I understood: ${parts.join(', ')}. Nothing is saved yet — say Confirm or tap Confirm & Save to save it.${suffix}`;
}

function validateAndSanitizePendingDraft(
  draft: ReviewActionDraft,
  defaultCurrency: string,
  todayYmd: string,
  timezoneOffsetMinutes: number
): { sanitized: ReviewActionDraft; op?: ParsedOperation; error?: string } {
  const cleanLabel = (draft.label || draft.person || draft.content || '').trim();
  const missing: string[] = [];

  if (draft.actionType === 'expense_add') {
    const unitQty =
      typeof draft.unitQuantity === 'number' && Number.isFinite(draft.unitQuantity) && draft.unitQuantity > 0
        ? draft.unitQuantity
        : null;
    const unitStr = draft.unit?.trim() || null;
    const rawUnitPrice =
      typeof draft.unitPrice === 'number' && Number.isFinite(draft.unitPrice) && draft.unitPrice > 0
        ? Number(draft.unitPrice.toFixed(2))
        : null;
    const priceMode: PriceMode = draft.priceMode ?? (rawUnitPrice ? 'unit' : 'total');

    let computedAmount =
      typeof draft.amount === 'number' && Number.isFinite(draft.amount) && draft.amount > 0
        ? Number(draft.amount.toFixed(2))
        : NaN;
    let effectiveUnitPrice: number | null = rawUnitPrice;

    if (priceMode === 'unit' && unitQty && rawUnitPrice) {
      const unitPaise = Math.round(rawUnitPrice * 100);
      computedAmount = Number((Math.round(unitQty * unitPaise) / 100).toFixed(2));
    } else if (priceMode === 'total') {
      effectiveUnitPrice = null;
    }

    if (!cleanLabel) missing.push('item_name');
    if (priceMode === 'ambiguous') {
      missing.push('price_mode');
    } else if (!Number.isFinite(computedAmount) || computedAmount <= 0) {
      missing.push('amount');
    }
    const sanitized: ReviewActionDraft = {
      ...draft,
      label: cleanLabel,
      amount:
        priceMode === 'ambiguous' || !Number.isFinite(computedAmount) || computedAmount <= 0
          ? null
          : Number(computedAmount.toFixed(2)),
      unitQuantity: unitQty,
      unit: unitStr,
      unitPrice: priceMode === 'ambiguous' ? null : effectiveUnitPrice,
      priceMode,
      currency: (draft.currency || defaultCurrency).toUpperCase(),
      category: normalizeExpenseUiCategory(draft.category, cleanLabel),
      date: validateAndNormalizeDate(draft.date ?? undefined, todayYmd),
      needsClarification: missing.length > 0,
      missingFields: missing,
      reason:
        missing.length > 0
          ? missing.includes('price_mode')
            ? draft.reason || 'Choose whether this price is the total or per item.'
            : missing.includes('item_name') && missing.includes('amount')
            ? 'Please enter an item name and positive amount.'
            : missing.includes('item_name')
            ? 'Please enter an item name.'
            : `Please enter a valid positive amount for "${cleanLabel}".`
          : undefined,
    };
    if (missing.length > 0) {
      return { sanitized, error: sanitized.reason || 'Missing expense details.' };
    }
    const unitPricePaise =
      priceMode === 'unit' && effectiveUnitPrice ? Math.round(effectiveUnitPrice * 100) : undefined;
    const amountPaise =
      priceMode === 'unit' && unitPricePaise && unitQty
        ? Math.round(unitQty * unitPricePaise)
        : Math.round(sanitized.amount! * 100);
    return {
      sanitized,
      op: {
        type: 'expense_add',
        item: cleanLabel,
        amount: Number((amountPaise / 100).toFixed(2)),
        amountPaise,
        unitPrice: effectiveUnitPrice ?? undefined,
        unitPricePaise,
        priceMode,
        unitQuantity: unitQty ?? undefined,
        unit: unitStr ?? undefined,
        currency: sanitized.currency!,
        category: sanitized.category!,
        date: sanitized.date!,
        notes: draft.content?.trim() || undefined,
      },
    };
  }

  if (draft.actionType === 'expense_update') {
    const unitQty =
      typeof draft.unitQuantity === 'number' && Number.isFinite(draft.unitQuantity) && draft.unitQuantity > 0
        ? draft.unitQuantity
        : null;
    const unitStr = draft.unit?.trim() || null;
    const rawUnitPrice =
      typeof draft.unitPrice === 'number' && Number.isFinite(draft.unitPrice) && draft.unitPrice > 0
        ? Number(draft.unitPrice.toFixed(2))
        : null;
    const priceMode: PriceMode | undefined = draft.priceMode ?? undefined;
    let amount = draft.amount !== null && draft.amount !== undefined ? Number(draft.amount) : undefined;
    if (priceMode === 'unit' && unitQty && rawUnitPrice) {
      amount = Number((Math.round(unitQty * Math.round(rawUnitPrice * 100)) / 100).toFixed(2));
    }
    if (!cleanLabel && !draft.targetId && !draft.matchQuery) missing.push('item_name');
    if (amount !== undefined && (!Number.isFinite(amount) || amount <= 0)) missing.push('amount');
    const sanitized: ReviewActionDraft = {
      ...draft,
      label: cleanLabel,
      amount: amount ?? null,
      unitQuantity: unitQty,
      unit: unitStr,
      unitPrice: priceMode === 'total' ? null : rawUnitPrice,
      priceMode,
      needsClarification: missing.length > 0,
      missingFields: missing,
      reason: missing.length > 0 ? 'Provide a valid item and positive amount.' : undefined,
    };
    if (missing.length > 0) return { sanitized, error: sanitized.reason || 'Invalid expense update.' };
    const unitPricePaise =
      priceMode !== 'total' && rawUnitPrice ? Math.round(rawUnitPrice * 100) : undefined;
    return {
      sanitized,
      op: {
        type: 'expense_update',
        targetId: draft.targetId ?? undefined,
        matchQuery: draft.matchQuery ?? (cleanLabel || undefined),
        item: cleanLabel || undefined,
        amount,
        amountPaise: amount ? Math.round(amount * 100) : undefined,
        unitPrice: priceMode === 'total' ? undefined : rawUnitPrice ?? undefined,
        unitPricePaise,
        priceMode,
        unitQuantity: unitQty ?? undefined,
        unit: unitStr ?? undefined,
        currency: (draft.currency || defaultCurrency).toUpperCase(),
        category: draft.category?.trim()
          ? normalizeExpenseUiCategory(draft.category, cleanLabel || draft.matchQuery)
          : undefined,
        date: draft.date ? validateAndNormalizeDate(draft.date, todayYmd) : undefined,
      },
    };
  }

  if (draft.actionType === 'expense_delete') {
    const sanitized: ReviewActionDraft = { ...draft, label: cleanLabel, needsClarification: false, missingFields: [] };
    if (!cleanLabel && !draft.targetId && !draft.matchQuery) {
      return { sanitized: { ...sanitized, needsClarification: true }, error: 'Specify which expense to delete.' };
    }
    return {
      sanitized,
      op: {
        type: 'expense_delete',
        targetId: draft.targetId ?? undefined,
        matchQuery: draft.matchQuery ?? (cleanLabel || undefined),
        item: cleanLabel || undefined,
      },
    };
  }

  if (draft.actionType === 'grocery_add') {
    if (!cleanLabel) missing.push('item_name');
    const sanitized: ReviewActionDraft = {
      ...draft,
      label: cleanLabel,
      quantity: draft.quantity?.trim() || '',
      category: draft.category?.trim() || 'Groceries',
      date: draft.date ? validateAndNormalizeDate(draft.date, todayYmd) : null,
      needsClarification: missing.length > 0,
      missingFields: missing,
      reason: missing.length > 0 ? 'Please enter the grocery item name.' : undefined,
    };
    if (missing.length > 0) return { sanitized, error: sanitized.reason || 'Missing grocery item.' };
    return {
      sanitized,
      op: {
        type: 'grocery_add',
        item: cleanLabel,
        quantity: sanitized.quantity || '',
        needed_date: sanitized.date || undefined,
        category: sanitized.category || 'Groceries',
      },
    };
  }

  if (draft.actionType === 'grocery_update' || draft.actionType === 'grocery_remove' || draft.actionType === 'grocery_complete') {
    if (!cleanLabel && !draft.targetId && !draft.matchQuery) missing.push('item_name');
    const sanitized: ReviewActionDraft = {
      ...draft,
      label: cleanLabel,
      needsClarification: missing.length > 0,
      missingFields: missing,
      reason: missing.length > 0 ? 'Please specify the grocery item.' : undefined,
    };
    if (missing.length > 0) return { sanitized, error: sanitized.reason || 'Missing grocery item.' };
    return {
      sanitized,
      op:
        draft.actionType === 'grocery_update'
          ? {
              type: 'grocery_update',
              targetId: draft.targetId ?? undefined,
              matchQuery: draft.matchQuery ?? (cleanLabel || undefined),
              item: cleanLabel || undefined,
              quantity: draft.quantity?.trim(),
              needed_date: draft.date || undefined,
            }
          : {
              type: draft.actionType,
              targetId: draft.targetId ?? undefined,
              matchQuery: draft.matchQuery ?? (cleanLabel || undefined),
              item: cleanLabel || undefined,
            },
    };
  }

  if (draft.actionType === 'reminder_add' || draft.actionType === 'reminder_update') {
    if (!cleanLabel) missing.push('title');
    let dueIso = '';
    let isAllDay = Boolean(draft.isAllDay);
    const rawDate = (draft.dueAt || draft.date || '').trim();
    if (/^\d{4}-\d{2}-\d{2}$/.test(rawDate)) {
      isAllDay = true;
      const utcMs = Date.parse(`${rawDate}T09:00:00.000Z`);
      dueIso = new Date(utcMs + timezoneOffsetMinutes * 60 * 1000).toISOString();
    } else if (rawDate && !Number.isNaN(Date.parse(rawDate))) {
      dueIso = new Date(rawDate).toISOString();
    } else if (cleanLabel) {
      const smart = parseSmartReminderTime(rawDate || cleanLabel, timezoneOffsetMinutes);
      dueIso = smart || new Date(Date.now() + 3600000).toISOString();
    }
    const sanitized: ReviewActionDraft = {
      ...draft,
      label: cleanLabel,
      dueAt: dueIso || draft.dueAt || null,
      isAllDay,
      needsClarification: missing.length > 0,
      missingFields: missing,
      reason: missing.length > 0 ? 'Please enter what to remind you about.' : undefined,
    };
    if (missing.length > 0) return { sanitized, error: sanitized.reason || 'Missing reminder title.' };
    return {
      sanitized,
      op:
        draft.actionType === 'reminder_update'
          ? {
              type: 'reminder_update',
              targetId: draft.targetId ?? undefined,
              matchQuery: draft.matchQuery ?? cleanLabel,
              title: cleanLabel,
              due_at: dueIso || undefined,
              isAllDay,
            }
          : {
              type: 'reminder_add',
              title: cleanLabel,
              due_at: dueIso,
              isAllDay,
            },
    };
  }

  if (draft.actionType === 'reminder_complete' || draft.actionType === 'reminder_delete') {
    if (!cleanLabel && !draft.targetId && !draft.matchQuery) missing.push('title');
    const sanitized: ReviewActionDraft = {
      ...draft,
      label: cleanLabel,
      needsClarification: missing.length > 0,
      missingFields: missing,
    };
    if (missing.length > 0) return { sanitized, error: 'Please specify the reminder.' };
    return {
      sanitized,
      op: {
        type: draft.actionType,
        targetId: draft.targetId ?? undefined,
        matchQuery: draft.matchQuery ?? (cleanLabel || undefined),
        title: cleanLabel || undefined,
      },
    };
  }

  if (draft.actionType === 'money_lent_add') {
    const amount = Number(draft.amount);
    if (!cleanLabel) missing.push('person_name');
    if (!Number.isFinite(amount) || amount <= 0) missing.push('amount');
    const sanitized: ReviewActionDraft = {
      ...draft,
      label: cleanLabel,
      person: cleanLabel,
      amount: Number.isFinite(amount) && amount > 0 ? Number(amount.toFixed(2)) : null,
      currency: (draft.currency || defaultCurrency).toUpperCase(),
      date: validateAndNormalizeDate(draft.date ?? undefined, todayYmd),
      needsClarification: missing.length > 0,
      missingFields: missing,
      reason:
        missing.length > 0
          ? missing.includes('person_name')
            ? 'Please enter the person name.'
            : `Please enter a valid positive amount for "${cleanLabel}".`
          : undefined,
    };
    if (missing.length > 0) return { sanitized, error: sanitized.reason || 'Missing lending details.' };
    return {
      sanitized,
      op: {
        type: 'money_lent_add',
        person: cleanLabel,
        amount: sanitized.amount!,
        amountPaise: Math.round(sanitized.amount! * 100),
        currency: sanitized.currency!,
        date: sanitized.date!,
        notes: draft.content?.trim() || undefined,
      },
    };
  }

  if (draft.actionType === 'money_lent_update') {
    const amount = draft.amount !== null && draft.amount !== undefined ? Number(draft.amount) : undefined;
    if (!cleanLabel && !draft.targetId && !draft.matchQuery) missing.push('person_name');
    if (amount !== undefined && (!Number.isFinite(amount) || amount <= 0)) missing.push('amount');
    const sanitized: ReviewActionDraft = {
      ...draft,
      label: cleanLabel,
      person: cleanLabel,
      amount: amount ?? null,
      needsClarification: missing.length > 0,
      missingFields: missing,
    };
    if (missing.length > 0) return { sanitized, error: 'Provide a valid person and positive amount.' };
    return {
      sanitized,
      op: {
        type: 'money_lent_update',
        targetId: draft.targetId ?? undefined,
        matchQuery: draft.matchQuery ?? (cleanLabel || undefined),
        person: cleanLabel || undefined,
        amount,
        amountPaise: amount ? Math.round(amount * 100) : undefined,
        currency: (draft.currency || defaultCurrency).toUpperCase(),
        date: draft.date ? validateAndNormalizeDate(draft.date, todayYmd) : undefined,
      },
    };
  }

  if (draft.actionType === 'money_lent_repaid' || draft.actionType === 'money_lent_delete') {
    if (!cleanLabel && !draft.targetId && !draft.matchQuery) missing.push('person_name');
    const sanitized: ReviewActionDraft = {
      ...draft,
      label: cleanLabel,
      person: cleanLabel,
      needsClarification: missing.length > 0,
      missingFields: missing,
    };
    if (missing.length > 0) return { sanitized, error: 'Please specify the person.' };
    return {
      sanitized,
      op: {
        type: draft.actionType,
        targetId: draft.targetId ?? undefined,
        matchQuery: draft.matchQuery ?? (cleanLabel || undefined),
        person: cleanLabel || undefined,
      },
    };
  }

  if (draft.actionType === 'thought_add' || draft.actionType === 'thought_update' || draft.actionType === 'thought_delete') {
    const textVal = (draft.content || cleanLabel).trim();
    if (draft.actionType === 'thought_add' && !textVal) missing.push('content');
    const sanitized: ReviewActionDraft = {
      ...draft,
      label: textVal,
      content: textVal,
      topic: draft.topic?.trim() || 'General',
      needsClarification: missing.length > 0,
      missingFields: missing,
      reason: missing.length > 0 ? 'Please enter the thought content.' : undefined,
    };
    if (missing.length > 0) return { sanitized, error: 'Please enter the thought content.' };
    return {
      sanitized,
      op:
        draft.actionType === 'thought_add'
          ? { type: 'thought_add', content: textVal, topic: sanitized.topic || 'General' }
          : {
              type: draft.actionType,
              targetId: draft.targetId ?? undefined,
              matchQuery: draft.matchQuery ?? (textVal || undefined),
              content: textVal || undefined,
              topic: sanitized.topic || undefined,
            },
    };
  }

  return {
    sanitized: draft,
    error: `Unsupported pending action type: ${String(draft.actionType)}`,
  };
}

function recoverMissingReviewAssistantMessage(params: {
  messageId: number;
  conversationId?: number;
  language?: AppLanguage;
  pendingItems?: ReviewActionDraft[];
}): {
  id: number;
  conversation_id: number;
  source: ActionSource;
  raw_text: string;
  actions_json: string;
  review_status: PendingReviewStatus | null;
  confirm_results_json: string;
  transcript_language: AppLanguage;
} {
  const nowIso = new Date().toISOString();
  const profileForRecovery = getProfile();
  const recoveryLang = params.language || profileForRecovery.language || 'English';

  let targetConvId =
    typeof params.conversationId === 'number' &&
    Number.isInteger(params.conversationId) &&
    params.conversationId > 0
      ? params.conversationId
      : null;

  const firstLabel =
    (Array.isArray(params.pendingItems) && params.pendingItems[0]?.label) ||
    'SuniO Voice Action';

  if (targetConvId) {
    const convExists = db
      .prepare(`SELECT id FROM conversations WHERE id = ?`)
      .get(targetConvId) as { id: number } | undefined;
    if (!convExists) {
      db.prepare(
        `INSERT OR IGNORE INTO conversations (id, title, language, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?)`
      ).run(targetConvId, String(firstLabel).slice(0, 40), recoveryLang, nowIso, nowIso);
    }
  } else {
    const convInfo = db
      .prepare(
        `INSERT INTO conversations (title, language, created_at, updated_at)
         VALUES (?, ?, ?, ?)`
      )
      .run(String(firstLabel).slice(0, 40), recoveryLang, nowIso, nowIso);
    targetConvId = Number(convInfo.lastInsertRowid);
  }

  const existingCollision = db
    .prepare(`SELECT id FROM messages WHERE id = ?`)
    .get(params.messageId) as { id: number } | undefined;

  let recoveredMsgId = params.messageId;
  if (!existingCollision) {
    db.prepare(
      `INSERT INTO messages (
         id, conversation_id, role, source, raw_text, transcript_language,
         needs_clarification, clarification_question, actions_json, review_items_json,
         review_status, confirm_results_json, document_status, created_at
       ) VALUES (?, ?, 'assistant', 'voice', '', ?, 0, NULL, '[]', ?, 'pending', '[]', 'needs_review', ?)`
    ).run(
      params.messageId,
      targetConvId,
      recoveryLang,
      JSON.stringify(params.pendingItems || []),
      nowIso
    );
  } else {
    const inserted = db
      .prepare(
        `INSERT INTO messages (
           conversation_id, role, source, raw_text, transcript_language,
           needs_clarification, clarification_question, actions_json, review_items_json,
           review_status, confirm_results_json, document_status, created_at
         ) VALUES (?, 'assistant', 'voice', '', ?, 0, NULL, '[]', ?, 'pending', '[]', 'needs_review', ?)`
      )
      .run(targetConvId, recoveryLang, JSON.stringify(params.pendingItems || []), nowIso);
    recoveredMsgId = Number(inserted.lastInsertRowid);
  }

  return db
    .prepare(
      `SELECT id, conversation_id, source, raw_text, actions_json, review_status, confirm_results_json, transcript_language
       FROM messages
       WHERE id = ? AND role = 'assistant'`
    )
    .get(recoveredMsgId) as {
    id: number;
    conversation_id: number;
    source: ActionSource;
    raw_text: string;
    actions_json: string;
    review_status: PendingReviewStatus | null;
    confirm_results_json: string;
    transcript_language: AppLanguage;
  };
}

export function updatePendingDraftActions(params: {
  messageId: number;
  conversationId?: number;
  items: ReviewActionDraft[];
  timezone?: string;
  timezoneOffsetMinutes?: number;
}): {
  ok: boolean;
  conversationId: number;
  assistantMessageId: number;
  reviewItems: ReviewActionDraft[];
  replyText: string;
  needsClarification: boolean;
} {
  let msg = db
    .prepare(
      `SELECT id, conversation_id, review_status FROM messages WHERE id = ? AND role = 'assistant'`
    )
    .get(params.messageId) as
    | { id: number; conversation_id: number; review_status: PendingReviewStatus | null }
    | undefined;

  if (!msg && isServerlessRuntime()) {
    const recovered = recoverMissingReviewAssistantMessage({
      messageId: params.messageId,
      conversationId: params.conversationId,
      pendingItems: params.items,
    });
    msg = {
      id: recovered.id,
      conversation_id: recovered.conversation_id,
      review_status: recovered.review_status,
    };
  }

  if (!msg) {
    throw new Error('Pending action message was not found.');
  }
  if (msg.review_status === 'confirmed') {
    throw new Error('This action has already been confirmed and saved.');
  }
  if (msg.review_status === 'discarded') {
    throw new Error('This pending action was discarded and cannot be edited.');
  }

  const profile = getProfile();
  const defaultCurrency = profile.currency || 'INR';
  const tzCtx = resolveTimezoneContext({
    requestedTimezone: params.timezone,
    requestedOffsetMinutes: params.timezoneOffsetMinutes,
    profileTimezone: profile.timezone,
  });

  const sanitizedItems = params.items.map(
    (item) =>
      validateAndSanitizePendingDraft(
        item,
        defaultCurrency,
        tzCtx.todayYmd,
        tzCtx.timezoneOffsetMinutes
      ).sanitized
  );

  const hasClarification = sanitizedItems.some((it) => it.needsClarification);
  const firstClarifyReason = sanitizedItems.find((it) => it.needsClarification)?.reason || null;
  const replyText =
    sanitizedItems.length > 0
      ? buildPendingPreviewReplyText(sanitizedItems, {
          clarificationQuestion: firstClarifyReason,
          defaultCurrency,
          timezoneOffsetMinutes: tzCtx.timezoneOffsetMinutes,
        })
      : 'All pending items were removed. Tap Discard or send a new message.';

  db.prepare(
    `UPDATE messages
     SET review_items_json = ?, raw_text = ?, needs_clarification = ?, clarification_question = ?
     WHERE id = ?`
  ).run(
    JSON.stringify(sanitizedItems),
    replyText,
    hasClarification ? 1 : 0,
    firstClarifyReason,
    msg.id
  );

  invalidateConversationContextCache(msg.conversation_id);

  return {
    ok: true,
    conversationId: msg.conversation_id,
    assistantMessageId: msg.id,
    reviewItems: sanitizedItems,
    replyText,
    needsClarification: hasClarification,
  };
}

export function discardPendingDraftActions(params: {
  messageId: number;
  conversationId?: number;
}): {
  ok: boolean;
  conversationId: number;
  assistantMessageId: number;
  reviewStatus: PendingReviewStatus;
  replyText: string;
} {
  const msg = db
    .prepare(
      `SELECT id, conversation_id, review_status FROM messages WHERE id = ? AND role = 'assistant'`
    )
    .get(params.messageId) as
    | { id: number; conversation_id: number; review_status: PendingReviewStatus | null }
    | undefined;

  if (!msg) {
    if (isServerlessRuntime()) {
      return {
        ok: true,
        conversationId: params.conversationId || 0,
        assistantMessageId: params.messageId,
        reviewStatus: 'discarded',
        replyText: 'Discarded pending changes — nothing was saved.',
      };
    }
    throw new Error('Pending action message was not found.');
  }
  if (msg.review_status === 'confirmed') {
    throw new Error('Already confirmed items cannot be discarded.');
  }

  const replyText = 'Discarded pending changes — nothing was saved.';
  db.prepare(
    `UPDATE messages
     SET raw_text = ?, review_items_json = '[]', review_status = 'discarded', actions_json = '[]', confirm_results_json = '[]', document_status = 'discarded', needs_clarification = 0, clarification_question = NULL
     WHERE id = ?`
  ).run(replyText, msg.id);

  db.prepare(
    `UPDATE processed_documents SET status = 'discarded', actions_json = '[]' WHERE message_id = ?`
  ).run(msg.id);

  invalidateConversationContextCache(msg.conversation_id);

  return {
    ok: true,
    conversationId: msg.conversation_id,
    assistantMessageId: msg.id,
    reviewStatus: 'discarded',
    replyText,
  };
}

export function confirmReviewedDocumentActions(params: {
  messageId: number;
  conversationId?: number;
  approvedItems: ReviewActionDraft[];
  language?: AppLanguage;
  timezone?: string;
  timezoneOffsetMinutes?: number;
  idempotencyKey?: string;
}): {
  ok: boolean;
  alreadyConfirmed?: boolean;
  conversationId: number;
  assistantMessageId: number;
  actions: ExecutedActionRecord[];
  results: PendingConfirmResultItem[];
  savedCount: number;
  failedCount: number;
  replyText: string;
  documentStatus: DocumentProcessingStatus;
  reviewStatus: PendingReviewStatus;
  workspaceUpdates?: WorkspaceUpdates;
} {
  const cleanIdempotencyKey = params.idempotencyKey?.trim();
  if (cleanIdempotencyKey) {
    const existingIdem = db
      .prepare(`SELECT response_json FROM idempotency_keys WHERE key = ?`)
      .get(`confirm:${cleanIdempotencyKey}`) as { response_json: string } | undefined;
    if (existingIdem) {
      try {
        const cached = JSON.parse(existingIdem.response_json) as ReturnType<
          typeof confirmReviewedDocumentActions
        >;
        if (Array.isArray(cached.actions) && cached.actions.length > 0 && areExecutedRecordsInDb(cached.actions)) {
          return {
            ...cached,
            alreadyConfirmed: true,
            workspaceUpdates: buildWorkspaceUpdatesForActions(cached.actions),
          };
        }
      } catch {
        // Ignore malformed cache entry
      }
    }
  }

  let msg = db
    .prepare(
      `SELECT id, conversation_id, source, raw_text, actions_json, review_status, confirm_results_json, transcript_language
       FROM messages
       WHERE id = ? AND role = 'assistant'`
    )
    .get(params.messageId) as
    | {
        id: number;
        conversation_id: number;
        source: ActionSource;
        raw_text: string;
        actions_json: string;
        review_status: PendingReviewStatus | null;
        confirm_results_json: string;
        transcript_language: AppLanguage;
      }
    | undefined;

  if (!msg && isServerlessRuntime() && Array.isArray(params.approvedItems) && params.approvedItems.length > 0) {
    msg = recoverMissingReviewAssistantMessage({
      messageId: params.messageId,
      conversationId: params.conversationId,
      language: params.language,
      pendingItems: params.approvedItems,
    });
  }

  if (!msg) {
    throw new Error('Assistant message for review was not found.');
  }

  if (msg.review_status === 'discarded') {
    throw new Error('This pending action was discarded and cannot be saved.');
  }

  let existingActions: ExecutedActionRecord[] = [];
  try {
    existingActions = JSON.parse(msg.actions_json || '[]') as ExecutedActionRecord[];
  } catch {
    existingActions = [];
  }

  let existingResults: PendingConfirmResultItem[] = [];
  try {
    existingResults = JSON.parse(msg.confirm_results_json || '[]') as PendingConfirmResultItem[];
  } catch {
    existingResults = [];
  }

  const existingVerifiedInDb =
    msg.review_status === 'confirmed' &&
    existingActions.length > 0 &&
    areExecutedRecordsInDb(existingActions);

  if (existingVerifiedInDb) {
    return {
      ok: true,
      alreadyConfirmed: true,
      conversationId: msg.conversation_id,
      assistantMessageId: msg.id,
      actions: existingActions,
      results: existingResults,
      savedCount: existingActions.length,
      failedCount: existingResults.filter((r) => r.status === 'failed').length,
      replyText: msg.raw_text,
      documentStatus: 'completed',
      reviewStatus: 'confirmed',
      workspaceUpdates: buildWorkspaceUpdatesForActions(existingActions),
    };
  }

  // If message was previously marked confirmed without matching DB rows (e.g. cross-container recovery), clear stale action refs before re-saving
  if (msg.review_status === 'confirmed' && !existingVerifiedInDb) {
    existingActions = [];
  }

  if (!Array.isArray(params.approvedItems) || params.approvedItems.length === 0) {
    throw new Error('Select at least one valid item to confirm and save.');
  }

  const profile = getProfile();
  const defaultCurrency = profile.currency || 'INR';
  const activeLanguage = params.language || msg.transcript_language || profile.language || 'English';
  const tzCtx = resolveTimezoneContext({
    requestedTimezone: params.timezone,
    requestedOffsetMinutes: params.timezoneOffsetMinutes,
    profileTimezone: profile.timezone,
  });

  const validOps: Array<{ draft: ReviewActionDraft; op: ParsedOperation }> = [];
  const results: PendingConfirmResultItem[] = [];

  for (const draft of params.approvedItems) {
    const validated = validateAndSanitizePendingDraft(
      draft,
      defaultCurrency,
      tzCtx.todayYmd,
      tzCtx.timezoneOffsetMinutes
    );
    if (!validated.op || validated.error) {
      results.push({
        draftId: draft.id,
        status: 'failed',
        targetSection: draft.targetSection,
        label: validated.sanitized.label || 'Untitled item',
        summary: validated.sanitized.label || 'Invalid item',
        error: validated.error || 'Missing required information.',
      });
    } else {
      validOps.push({ draft: validated.sanitized, op: validated.op });
    }
  }

  const newlyExecuted: ExecutedActionRecord[] = [];
  for (let i = 0; i < validOps.length; i++) {
    const { draft, op } = validOps[i];
    try {
      const executedSingle = executeOperationsInTx({
        operations: [op],
        conversationId: msg.conversation_id,
        assistantMessageId: msg.id,
        source: msg.source === 'voice' ? 'voice' : 'text',
        defaultCurrency,
        timezone: tzCtx.timezone,
        timezoneOffsetMinutes: tzCtx.timezoneOffsetMinutes,
        rawInputText: msg.raw_text,
        idempotencyPrefix: `confirm:${msg.id}:${draft.id}`,
      });
      if (executedSingle.length === 0) {
        results.push({
          draftId: draft.id,
          status: 'failed',
          targetSection: draft.targetSection,
          label: draft.label || 'Item',
          summary: draft.label || 'Item',
          error: 'Target record could not be found or updated in the database.',
        });
      } else {
        const act = {
          ...executedSingle[0],
          id: `act-${msg.id}-${i}`,
        };
        newlyExecuted.push(act);
        results.push({
          draftId: draft.id,
          status: 'saved',
          targetSection: act.targetSection,
          label: draft.label || act.summary,
          summary: act.summary,
          action: act,
        });
      }
    } catch (err: unknown) {
      results.push({
        draftId: draft.id,
        status: 'failed',
        targetSection: draft.targetSection,
        label: draft.label || 'Item',
        summary: draft.label || 'Item',
        error: err instanceof Error ? err.message : 'Database save failed.',
      });
    }
  }

  const savedCount = newlyExecuted.length;
  const failedItems = results.filter((r) => r.status === 'failed');

  if (savedCount === 0 && failedItems.length > 0) {
    throw new Error(failedItems[0].error || 'Could not save any items. Please review and try again.');
  }
  if (savedCount === 0) {
    throw new Error('No records were saved to the database.');
  }

  // Explicitly verify every newly executed action exists in SQLite before marking confirmed
  verifyExecutedRecordsInDb(newlyExecuted);

  const mergedActions = [...existingActions, ...newlyExecuted];
  let confirmedText =
    newlyExecuted.length > 0
      ? buildConfirmedReplyText({
          executedActions: newlyExecuted,
          defaultCurrency,
          geminiReply: '',
          language: activeLanguage,
          rawUserText: msg.raw_text,
        })
      : 'No items were saved.';

  if (failedItems.length > 0 && newlyExecuted.length > 0) {
    confirmedText = `${confirmedText} ${failedItems.length} item(s) could not be saved: ${failedItems
      .map((f) => `${f.label} (${f.error || 'failed'})`)
      .join('; ')}.`;
  }

  db.prepare(
    `UPDATE messages
     SET raw_text = ?, actions_json = ?, review_items_json = '[]', review_status = 'confirmed', confirm_results_json = ?, document_status = 'completed', needs_clarification = 0, clarification_question = NULL
     WHERE id = ?`
  ).run(confirmedText, JSON.stringify(mergedActions), JSON.stringify(results), msg.id);

  db.prepare(
    `UPDATE processed_documents SET status = 'completed', actions_json = ? WHERE message_id = ?`
  ).run(JSON.stringify(mergedActions), msg.id);

  const activeUserKey = resolveActiveUserKey();
  for (const act of newlyExecuted) {
    const shorthand =
      (act.editableFields.item || act.editableFields.person || act.editableFields.title || '')
        .trim()
        .toLowerCase();
    recordConfirmedLearningMemory({
      userKey: activeUserKey,
      originalPhrase: act.summary,
      normalizedMeaning: act.summary,
      detectedIntent: act.actionType,
      extractedEntities: { ...act.editableFields, actionType: act.actionType },
      userShorthand: shorthand,
      languagePreference: activeLanguage,
      confirmedAction: act.summary,
      targetSection: act.targetSection,
      category: act.editableFields.category || '',
      confidenceScore: 0.95,
      isUserCorrection: false,
      isConfirmed: true,
    });
  }

  invalidateConversationContextCache(msg.conversation_id);
  invalidateWorkspaceContextCache();
  invalidateWorkspaceSnapshotCache();
  bumpSyncRevision();

  const workspaceUpdates = buildWorkspaceUpdatesForActions(mergedActions);

  const payload = {
    ok: true,
    alreadyConfirmed: false,
    conversationId: msg.conversation_id,
    assistantMessageId: msg.id,
    actions: mergedActions,
    results,
    savedCount,
    failedCount: failedItems.length,
    replyText: confirmedText,
    documentStatus: 'completed' as DocumentProcessingStatus,
    reviewStatus: 'confirmed' as PendingReviewStatus,
    ...(workspaceUpdates ? { workspaceUpdates } : {}),
  };

  if (cleanIdempotencyKey) {
    db.prepare(
      `INSERT OR REPLACE INTO idempotency_keys (key, response_json, created_at) VALUES (?, ?, ?)`
    ).run(`confirm:${cleanIdempotencyKey}`, JSON.stringify(payload), new Date().toISOString());
  }

  return payload;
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
    quantity?: string | number;
    unitQuantity?: number;
    unit?: string;
    unitPrice?: number;
    unit_price?: number;
    priceMode?: PriceMode;
    price_mode?: PriceMode;
    needed_date?: string;
    person?: string;
    content?: string;
    topic?: string;
  };
}): { updatedSummary: string; updatedFields: ExecutedActionRecord['editableFields'] } {
  const now = new Date().toISOString();
  let updatedSummary = '';
  const updatedFields: ExecutedActionRecord['editableFields'] = {};

  const runTx = db.transaction(() => {
    if (params.targetSection === 'expenses') {
      const existing = db.prepare(`SELECT * FROM expenses WHERE id = ?`).get(params.recordId) as
        | {
            item: string;
            amount: number;
            amount_paise: number | null;
            quantity: number | null;
            unit: string | null;
            unit_price: number | null;
            unit_price_paise: number | null;
            price_mode: PriceMode | null;
            currency: string;
            category: string;
            date: string;
          }
        | undefined;
      if (!existing) throw new Error('Expense record not found.');
      const nextItem = params.updates.item?.trim() || existing.item;
      const incomingQty =
        typeof params.updates.unitQuantity === 'number'
          ? params.updates.unitQuantity
          : typeof params.updates.quantity === 'number'
          ? params.updates.quantity
          : undefined;
      const nextQty =
        incomingQty !== undefined && Number.isFinite(incomingQty) && incomingQty > 0
          ? incomingQty
          : existing.quantity;
      const nextUnit =
        params.updates.unit !== undefined ? params.updates.unit.trim() : existing.unit || '';
      const nextPriceMode: PriceMode =
        params.updates.priceMode || params.updates.price_mode || existing.price_mode || 'total';
      const incomingUnitPrice = params.updates.unitPrice ?? params.updates.unit_price;
      const nextUnitPricePaise =
        nextPriceMode === 'total'
          ? null
          : typeof incomingUnitPrice === 'number' && Number.isFinite(incomingUnitPrice) && incomingUnitPrice > 0
          ? Math.round(incomingUnitPrice * 100)
          : existing.unit_price_paise;
      const nextUnitPrice = nextUnitPricePaise ? Number((nextUnitPricePaise / 100).toFixed(2)) : null;

      let nextPaise = existing.amount_paise ?? Math.round(existing.amount * 100);
      if (nextPriceMode === 'unit' && nextUnitPricePaise && nextQty) {
        nextPaise = Math.round(nextQty * nextUnitPricePaise);
      } else if (typeof params.updates.amount === 'number' && params.updates.amount > 0) {
        nextPaise = Math.round(params.updates.amount * 100);
      }
      const nextAmount = Number((nextPaise / 100).toFixed(2));
      const nextCurrency = params.updates.currency?.trim().toUpperCase() || existing.currency;
      const nextCategory = params.updates.category?.trim()
        ? normalizeExpenseUiCategory(params.updates.category, nextItem)
        : normalizeExpenseUiCategory(existing.category, nextItem);
      const nextDate = params.updates.date?.trim() || existing.date;

      db.prepare(
        `UPDATE expenses SET item = ?, amount = ?, amount_paise = ?, unit_price = ?, unit_price_paise = ?, price_mode = ?, quantity = ?, unit = ?, currency = ?, category = ?, date = ?, updated_at = ? WHERE id = ?`
      ).run(
        nextItem,
        nextAmount,
        nextPaise,
        nextUnitPrice,
        nextUnitPricePaise,
        nextPriceMode,
        nextQty,
        nextUnit,
        nextCurrency,
        nextCategory,
        nextDate,
        now,
        params.recordId
      );

      updatedSummary = `${nextItem} (${formatCurrencyForSummary(nextCurrency)} ${nextAmount.toFixed(2)})`;
      updatedFields.item = nextItem;
      updatedFields.amount = nextAmount;
      updatedFields.currency = nextCurrency;
      updatedFields.category = nextCategory;
      updatedFields.date = nextDate;
      updatedFields.unitQuantity = nextQty;
      updatedFields.unit = nextUnit || undefined;
      updatedFields.unitPrice = nextUnitPrice;
      updatedFields.priceMode = nextPriceMode;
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
        params.updates.quantity !== undefined ? String(params.updates.quantity).trim() : existing.quantity;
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

      updatedSummary = `${nextPerson} (${formatCurrencyForSummary(nextCurrency)} ${Number(nextAmount).toFixed(2)})`;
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

      recordCorrectionLearningMemory({
        originalPhrase: origTerm || params.targetSection,
        correctedSummary: updatedSummary,
        targetSection: params.targetSection,
        extractedEntities: updatedFields as Record<string, unknown>,
        userShorthand: vocabKey,
        category: updatedFields.category || undefined,
      });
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
  invalidateWorkspaceContextCache();
  invalidateWorkspaceSnapshotCache();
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
  reviewItems: ReviewActionDraft[];
  reviewStatus: PendingReviewStatus | null;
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
  const reviewItems = operationsToPendingDrafts({
    operations: safeOperations,
    defaultCurrency,
    todayYmd: tzCtx.todayYmd,
    timezoneOffsetMinutes: tzCtx.timezoneOffsetMinutes,
    prefixId: `live-${conversationId}-${assistantMessageId}`,
  });

  if (reviewItems.length > 0) {
    const insertIntent = db.prepare(
      `INSERT INTO recognized_intents (conversation_id, message_id, intent_type, entities_json, confidence, created_at)
       VALUES (?, ?, ?, ?, ?, ?)`
    );
    for (const draft of reviewItems) {
      insertIntent.run(
        conversationId,
        assistantMessageId,
        draft.actionType,
        JSON.stringify(draft),
        draft.confidence ?? 1.0,
        now
      );
    }
  }

  const reviewStatus: PendingReviewStatus | null = reviewItems.length > 0 ? 'pending' : null;
  const confirmationText =
    reviewItems.length > 0
      ? buildPendingPreviewReplyText(reviewItems, {
          defaultCurrency,
          timezoneOffsetMinutes: tzCtx.timezoneOffsetMinutes,
        })
      : params.replyText?.trim() || 'Could you please repeat what you want to save?';

  db.prepare(
    `UPDATE messages
     SET raw_text = ?, actions_json = '[]', review_items_json = ?, review_status = ?
     WHERE id = ?`
  ).run(confirmationText, JSON.stringify(reviewItems), reviewStatus, assistantMessageId);

  appendConversationContextCache(conversationId, [
    ...(params.userText?.trim()
      ? [{ role: 'user', raw_text: params.userText.trim(), actions_json: '[]' }]
      : []),
    {
      role: 'assistant',
      raw_text: confirmationText,
      actions_json: '[]',
    },
  ]);

  return {
    conversationId,
    assistantMessageId,
    executedActions: [],
    reviewItems,
    reviewStatus,
    confirmationText,
  };
}

export async function executeElevenLabsToolCommand(params: {
  toolName?: string;
  arguments?: Record<string, unknown>;
  transcript?: string;
  conversationId?: number | null;
  language?: AppLanguage;
  timezone?: string;
  timezoneOffsetMinutes?: number;
  idempotencyKey?: string;
}): Promise<{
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
}> {
  const args = params.arguments || {};
  const tool = (params.toolName || '').trim().toLowerCase();
  const profile = getProfile();
  const defaultCurrency = profile.currency || 'INR';
  const tzCtx = resolveTimezoneContext({
    requestedTimezone: params.timezone,
    requestedOffsetMinutes: params.timezoneOffsetMinutes,
    profileTimezone: profile.timezone,
  });

  const rawTranscript = (
    params.transcript ||
    (typeof args.transcript === 'string' ? args.transcript : '') ||
    (typeof args.text === 'string' ? args.text : '') ||
    (typeof args.command === 'string' ? args.command : '') ||
    (typeof args.utterance === 'string' ? args.utterance : '') ||
    (typeof args.query === 'string' ? args.query : '')
  ).trim();

  // 1) Workspace read tool from ElevenLabs agent
  if (tool === 'get_relevant_context' || tool === 'query_workspace') {
    const context = getRelevantContextFromDb({
      section: typeof args.section === 'string' ? args.section : 'all',
      searchQuery: typeof args.search_query === 'string' ? args.search_query : rawTranscript || undefined,
      conversationId: params.conversationId ?? null,
      limit: typeof args.limit === 'number' ? args.limit : 6,
      defaultCurrency,
    });
    if (rawTranscript && !args.section) {
      const processed = await processAssistantCommand({
        text: rawTranscript,
        source: 'voice',
        conversationId: params.conversationId ?? null,
        language: params.language,
        timezone: tzCtx.timezone,
        timezoneOffsetMinutes: tzCtx.timezoneOffsetMinutes,
        idempotencyKey: params.idempotencyKey,
      });
      const speechResponse =
        processed.reviewItems && processed.reviewItems.length > 0
          ? buildPendingSpeechPrompt(
              processed.reviewItems,
              tzCtx.timezoneOffsetMinutes,
              processed.clarificationQuestion
            )
          : processed.replyText;
      return {
        ok: true,
        conversationId: processed.conversationId,
        userMessageId: processed.userMessageId,
        assistantMessageId: processed.assistantMessageId,
        transcript: processed.transcript,
        replyText: processed.replyText,
        speechResponse,
        needsClarification: processed.needsClarification,
        clarificationQuestion: processed.clarificationQuestion,
        actions: processed.actions,
        reviewItems: processed.reviewItems,
        reviewStatus: processed.reviewStatus,
        v2Actions: processed.v2Actions,
        data: context,
        ...(processed.workspaceUpdates ? { workspaceUpdates: processed.workspaceUpdates } : {}),
        timings: processed.timings,
      };
    }

    const curLabel = formatCurrencyForSummary(defaultCurrency);
    const summaryReply = `Expense total: ${String(context.expenseTotal || `${curLabel} 0`)}. Pending lent: ${String(context.pendingLentTotal || `${curLabel} 0`)}.`;
    return {
      ok: true,
      conversationId: params.conversationId || 0,
      assistantMessageId: 0,
      transcript: rawTranscript || 'workspace_context',
      replyText: summaryReply,
      speechResponse: summaryReply,
      needsClarification: false,
      clarificationQuestion: null,
      actions: [],
      data: context,
    };
  }

  // 2) Structured direct tool invocation when ElevenLabs calls entity-level SuniO tools -> stage as pending preview (never auto-save)
  if (
    tool === 'create_expense' ||
    tool === 'create_reminder' ||
    tool === 'add_grocery_item' ||
    tool === 'record_money_lent' ||
    tool === 'record_repayment' ||
    tool === 'save_thought' ||
    tool === 'correct_existing_action'
  ) {
    const ops: ParsedOperation[] = [];
    if (tool === 'create_expense') {
      const qpr = rawTranscript
        ? resolveExpenseQuantityAndPrice(
            rawTranscript,
            typeof args.currency === 'string' ? args.currency : defaultCurrency,
            true
          )
        : null;
      if (qpr && (qpr.status === 'missing_price' || qpr.status === 'ambiguous_total_vs_each')) {
        const question =
          qpr.clarificationQuestion ||
          (qpr.status === 'ambiguous_total_vs_each'
            ? 'Was that price in total or per item?'
            : 'How much did you pay for that item?');
        return {
          ok: false,
          conversationId: params.conversationId || 0,
          assistantMessageId: 0,
          transcript: rawTranscript,
          replyText: question,
          speechResponse: question,
          needsClarification: true,
          clarificationQuestion: question,
          actions: [],
        };
      }
      const item =
        qpr?.itemName ||
        (typeof args.item_name === 'string'
          ? args.item_name.trim()
          : typeof args.item === 'string'
          ? args.item.trim()
          : '');
      let qtyVal =
        qpr?.quantity ??
        (typeof args.quantity === 'number' && Number.isFinite(args.quantity) && args.quantity > 0
          ? args.quantity
          : undefined);
      const unitStr =
        qpr?.unit ??
        (typeof args.unit === 'string' && args.unit.trim() ? args.unit.trim() : undefined);
      let unitPriceVal =
        qpr?.priceMode === 'unit' && qpr.unitPrice
          ? qpr.unitPrice
          : typeof args.unit_price === 'number' && Number.isFinite(args.unit_price) && args.unit_price > 0
          ? Number(args.unit_price.toFixed(2))
          : undefined;
      const priceMode: PriceMode =
        qpr?.status === 'resolved'
          ? qpr.priceMode
          : args.price_mode === 'unit' ||
            args.price_mode === 'total' ||
            args.price_mode === 'ambiguous' ||
            args.price_mode === 'missing'
          ? args.price_mode
          : unitPriceVal
          ? 'unit'
          : 'total';
      let amount =
        qpr?.status === 'resolved' && qpr.totalAmount
          ? qpr.totalAmount
          : Number(args.amount);
      if (priceMode === 'unit' && unitPriceVal && qtyVal) {
        amount = Number((Math.round(qtyVal * Math.round(unitPriceVal * 100)) / 100).toFixed(2));
      } else if (priceMode === 'total') {
        unitPriceVal = undefined;
      }
      const unitPricePaise = unitPriceVal ? Math.round(unitPriceVal * 100) : undefined;
      if (item && Number.isFinite(amount) && amount > 0) {
        ops.push({
          type: 'expense_add',
          item,
          canonicalItem: qpr?.canonicalItem || undefined,
          amount,
          amountPaise: Math.round(amount * 100),
          unitPrice: unitPriceVal,
          unitPricePaise,
          priceMode,
          unitQuantity: qtyVal,
          unit: unitStr,
          currency: typeof args.currency === 'string' ? args.currency.toUpperCase() : defaultCurrency,
          category: normalizeExpenseUiCategory(
            typeof args.category === 'string' ? args.category : undefined,
            item
          ),
          date: tzCtx.todayYmd,
          expense_time: tzCtx.localTimeHm,
        });
      }
    } else if (tool === 'create_reminder') {
      const title = typeof args.title === 'string' ? args.title.trim() : '';
      const dueRaw =
        (typeof args.scheduled_at === 'string' && args.scheduled_at) ||
        (typeof args.due_at === 'string' && args.due_at) ||
        '';
      const hasExplicitTz = /(?:Z|[+-]\d{2}:?\d{2})$/i.test(dueRaw.trim());
      const naiveIsoMatch = dueRaw
        .trim()
        .match(/^(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2})(?::(\d{2}))?$/);
      let resolvedDueIso: string | null = null;
      if (hasExplicitTz && !Number.isNaN(Date.parse(dueRaw))) {
        resolvedDueIso = new Date(dueRaw).toISOString();
      } else if (naiveIsoMatch) {
        const utcMs = Date.parse(
          `${naiveIsoMatch[1]}T${naiveIsoMatch[2]}:${naiveIsoMatch[3] || '00'}.000Z`
        );
        if (!Number.isNaN(utcMs)) {
          resolvedDueIso = new Date(utcMs + tzCtx.timezoneOffsetMinutes * 60 * 1000).toISOString();
        }
      }
      const smart = parseSmartReminderTime(dueRaw || rawTranscript || title, tzCtx.timezoneOffsetMinutes);
      if (title) {
        ops.push({
          type: 'reminder_add',
          title,
          due_at:
            resolvedDueIso ||
            smart ||
            (dueRaw && !Number.isNaN(Date.parse(dueRaw))
              ? new Date(dueRaw).toISOString()
              : new Date(Date.now() + 3600000).toISOString()),
        });
      }
    } else if (tool === 'add_grocery_item') {
      const item = typeof args.item_name === 'string' ? args.item_name.trim() : typeof args.item === 'string' ? args.item.trim() : '';
      const qtyNum = args.quantity !== undefined && args.quantity !== null ? String(args.quantity).trim() : '';
      const unitStr = typeof args.unit === 'string' ? args.unit.trim() : '';
      const qtyDisplay = qtyNum && unitStr ? `${qtyNum} ${unitStr}` : qtyNum || unitStr;
      if (item) {
        ops.push({
          type: 'grocery_add',
          item,
          quantity: qtyDisplay,
          quantityValue: typeof args.quantity === 'number' ? args.quantity : undefined,
          unit: unitStr || undefined,
          needed_date:
            typeof args.needed_on_local_date === 'string' ? args.needed_on_local_date : undefined,
          category: 'Groceries',
        });
      }
    } else if (tool === 'record_money_lent') {
      const person = typeof args.person_name === 'string' ? args.person_name.trim() : typeof args.person === 'string' ? args.person.trim() : '';
      const amount = Number(args.amount);
      if (person && Number.isFinite(amount) && amount > 0) {
        ops.push({
          type: 'money_lent_add',
          person,
          amount,
          amountPaise: Math.round(amount * 100),
          currency: typeof args.currency === 'string' ? args.currency.toUpperCase() : defaultCurrency,
          date: tzCtx.todayYmd,
        });
      }
    } else if (tool === 'record_repayment') {
      const person = typeof args.person_name === 'string' ? args.person_name.trim() : typeof args.person === 'string' ? args.person.trim() : '';
      if (person) {
        ops.push({
          type: 'money_lent_repaid',
          person,
          matchQuery: person,
        });
      }
    } else if (tool === 'save_thought') {
      const content = typeof args.content === 'string' ? args.content.trim() : typeof args.notes === 'string' ? args.notes.trim() : '';
      if (content) {
        ops.push({
          type: 'thought_add',
          content,
          topic: typeof args.topic === 'string' ? args.topic : 'General',
        });
      }
    }

    if (ops.length > 0) {
      const started = Date.now();
      const staged = executeLiveToolOperations({
        operations: ops,
        conversationId: params.conversationId ?? null,
        userText: rawTranscript || undefined,
        language: params.language,
        timezone: tzCtx.timezone,
        timezoneOffsetMinutes: tzCtx.timezoneOffsetMinutes,
      });
      const totalMs = Math.max(1, Date.now() - started);
      const speechResponse = buildPendingSpeechPrompt(
        staged.reviewItems,
        tzCtx.timezoneOffsetMinutes
      );
      return {
        ok: true,
        conversationId: staged.conversationId,
        assistantMessageId: staged.assistantMessageId,
        transcript: rawTranscript || staged.confirmationText,
        replyText: staged.confirmationText,
        speechResponse,
        needsClarification: false,
        clarificationQuestion: null,
        actions: [],
        reviewItems: staged.reviewItems,
        reviewStatus: staged.reviewStatus,
        timings: {
          transcriptionMs: 0,
          intentParsingMs: 0,
          actionPersistenceMs: totalMs,
          totalMs,
        },
      };
    }
  }

  // 2b) Explicit confirmation / discard tools when ElevenLabs confirms or discards pending actions
  if (
    (tool === 'confirm_pending_action' ||
      tool === 'confirm_pending_actions' ||
      tool === 'confirm_action' ||
      tool === 'discard_pending_action' ||
      tool === 'discard_pending_actions' ||
      tool === 'cancel_action') &&
    params.conversationId
  ) {
    const latestPendingMsg = db
      .prepare(
        `SELECT id, raw_text, actions_json, review_items_json, review_status, needs_clarification
         FROM messages
         WHERE conversation_id = ? AND role = 'assistant'
         ORDER BY id DESC LIMIT 1`
      )
      .get(params.conversationId) as
      | {
          id: number;
          raw_text: string;
          actions_json: string;
          review_items_json: string;
          review_status: PendingReviewStatus | null;
          needs_clarification: number;
        }
      | undefined;

    const isDiscardTool =
      tool === 'discard_pending_action' ||
      tool === 'discard_pending_actions' ||
      tool === 'cancel_action';

    if (latestPendingMsg && latestPendingMsg.review_status === 'confirmed' && !isDiscardTool) {
      let existingActions: ExecutedActionRecord[] = [];
      try {
        existingActions = JSON.parse(latestPendingMsg.actions_json || '[]') as ExecutedActionRecord[];
      } catch {
        existingActions = [];
      }
      if (existingActions.length > 0 && areExecutedRecordsInDb(existingActions)) {
        return {
          ok: true,
          conversationId: params.conversationId,
          assistantMessageId: latestPendingMsg.id,
          transcript: rawTranscript || 'Confirm pending action',
          replyText: latestPendingMsg.raw_text,
          speechResponse: latestPendingMsg.raw_text,
          needsClarification: false,
          clarificationQuestion: null,
          actions: existingActions,
          reviewItems: [],
          reviewStatus: 'confirmed',
          workspaceUpdates: buildWorkspaceUpdatesForActions(existingActions),
        };
      }
    }

    if (latestPendingMsg && latestPendingMsg.review_status === 'pending') {
      if (isDiscardTool) {
        const discarded = discardPendingDraftActions({
          messageId: latestPendingMsg.id,
          conversationId: params.conversationId,
        });
        return {
          ok: true,
          conversationId: discarded.conversationId,
          assistantMessageId: discarded.assistantMessageId,
          transcript: rawTranscript || 'Discard pending action',
          replyText: discarded.replyText,
          speechResponse: discarded.replyText,
          needsClarification: false,
          clarificationQuestion: null,
          actions: [],
          reviewItems: [],
          reviewStatus: 'discarded',
        };
      }

      let pendingDrafts: ReviewActionDraft[] = [];
      try {
        pendingDrafts = JSON.parse(latestPendingMsg.review_items_json || '[]') as ReviewActionDraft[];
      } catch {
        pendingDrafts = [];
      }
      const ready = pendingDrafts.filter((d) => !d.needsClarification);
      if (ready.length > 0) {
        const confirmed = confirmReviewedDocumentActions({
          messageId: latestPendingMsg.id,
          conversationId: params.conversationId,
          approvedItems: ready,
          language: params.language,
          timezone: tzCtx.timezone,
          timezoneOffsetMinutes: tzCtx.timezoneOffsetMinutes,
          idempotencyKey: params.idempotencyKey,
        });
        return {
          ok: true,
          conversationId: confirmed.conversationId,
          assistantMessageId: confirmed.assistantMessageId,
          transcript: rawTranscript || 'Confirm pending action',
          replyText: confirmed.replyText,
          speechResponse: confirmed.replyText,
          needsClarification: false,
          clarificationQuestion: null,
          actions: confirmed.actions,
          reviewItems: [],
          reviewStatus: confirmed.reviewStatus,
          ...(confirmed.workspaceUpdates ? { workspaceUpdates: confirmed.workspaceUpdates } : {}),
        };
      }
    } else if (!rawTranscript) {
      return {
        ok: false,
        conversationId: params.conversationId,
        assistantMessageId: 0,
        transcript: '',
        replyText: 'There is no pending action to confirm or discard.',
        speechResponse: 'There is no pending action waiting to be confirmed.',
        needsClarification: false,
        clarificationQuestion: null,
        actions: [],
      };
    }
  }

  // 3) Default / full NLP path: route any transcript/utterance through the unified SuniO backend action engine
  if (!rawTranscript) {
    return {
      ok: false,
      conversationId: params.conversationId || 0,
      assistantMessageId: 0,
      transcript: '',
      replyText: 'I did not receive a transcript or action details to process.',
      speechResponse: 'Could you please repeat that?',
      needsClarification: true,
      clarificationQuestion: 'Could you please repeat what you wanted me to do?',
      actions: [],
    };
  }

  const processed = await processAssistantCommand({
    text: rawTranscript,
    source: 'voice',
    conversationId: params.conversationId ?? null,
    language: params.language,
    timezone: tzCtx.timezone,
    timezoneOffsetMinutes: tzCtx.timezoneOffsetMinutes,
    idempotencyKey: params.idempotencyKey,
  });

  const speechResponse =
    processed.reviewItems && processed.reviewItems.length > 0
      ? buildPendingSpeechPrompt(
          processed.reviewItems,
          tzCtx.timezoneOffsetMinutes,
          processed.clarificationQuestion
        )
      : processed.replyText;

  return {
    ok: true,
    conversationId: processed.conversationId,
    userMessageId: processed.userMessageId,
    assistantMessageId: processed.assistantMessageId,
    transcript: processed.transcript,
    replyText: processed.replyText,
    speechResponse,
    needsClarification: processed.needsClarification,
    clarificationQuestion: processed.clarificationQuestion,
    actions: processed.actions,
    reviewItems: processed.reviewItems,
    reviewStatus: processed.reviewStatus,
    v2Actions: processed.v2Actions,
    ...(processed.workspaceUpdates ? { workspaceUpdates: processed.workspaceUpdates } : {}),
    timings: processed.timings,
  };
}
