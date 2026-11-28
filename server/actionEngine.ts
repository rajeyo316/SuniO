import { GoogleGenAI, ThinkingLevel, Type } from '@google/genai';
import { db, getProfile, pruneOldIdempotencyKeys } from './db.ts';
import { scheduleReminderNotification } from './notifications.ts';
import {
  formatPaiseAmount,
  parseLiveUtteranceDeterministically,
} from '../src/lib/liveCalculator.ts';
import type {
  ActionSource,
  ActionTargetSection,
  AppLanguage,
  ExecutedActionRecord,
  ProcessCommandResponse,
  ProcessTraceStep,
} from '../src/types.ts';

function getAiClient(): GoogleGenAI {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    throw new Error('GEMINI_API_KEY is missing in the server environment.');
  }
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
}

interface ParsedOperation {
  type:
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
  targetId?: number;
  matchQuery?: string;
  item?: string;
  amount?: number;
  unitPrice?: number;
  unitQuantity?: number;
  currency?: string;
  category?: string;
  date?: string;
  title?: string;
  due_at?: string;
  quantity?: string;
  person?: string;
  content?: string;
  topic?: string;
  notes?: string;
}

interface GeminiParsedPayload {
  transcript: string;
  reasoning: string;
  needsClarification: boolean;
  clarificationQuestion: string;
  replyText: string;
  conversationTitle: string;
  operations: ParsedOperation[];
}

const OPERATION_SCHEMA = {
  type: Type.OBJECT,
  properties: {
    transcript: {
      type: Type.STRING,
      description:
        'Clean verbatim transcript of the user input rendered in the requested app language script while preserving names, dates, and numbers.',
    },
    reasoning: {
      type: Type.STRING,
      description:
        'Concise 1-2 sentence explanation of the exact work performed for THIS request: items/amounts parsed, speech corrections resolved, math computed, or date/category routing. Never mention AI or model names.',
    },
    needsClarification: {
      type: Type.BOOLEAN,
      description:
        'Set true ONLY when genuinely doubtful or missing required details (e.g. "Aloo kharida" with no price, "Rahul 500" without lent/repaid/expense context, or vague edit with no target/value). Set false when intent & fields are clear.',
    },
    clarificationQuestion: {
      type: Type.STRING,
      description:
        'When needsClarification is true, one brief polite clarifying question in the selected language script; otherwise "".',
    },
    replyText: {
      type: Type.STRING,
      description:
        'Helpful, natural multi-turn chatbot response in the selected language script, including live math/totals when requested. Zero emojis.',
    },
    conversationTitle: {
      type: Type.STRING,
      description: 'Short 2-5 word summary title for this conversation in the selected language.',
    },
    operations: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        properties: {
          type: {
            type: Type.STRING,
            enum: [
              'expense_add',
              'expense_update',
              'expense_delete',
              'reminder_add',
              'reminder_complete',
              'reminder_update',
              'reminder_delete',
              'grocery_add',
              'grocery_remove',
              'grocery_complete',
              'grocery_update',
              'money_lent_add',
              'money_lent_repaid',
              'money_lent_update',
              'money_lent_delete',
              'thought_add',
              'thought_update',
              'thought_delete',
            ],
          },
          targetId: {
            type: Type.NUMBER,
            description: 'Exact database record ID from context when editing or deleting an existing item.',
          },
          matchQuery: {
            type: Type.STRING,
            description: 'Fallback keyword/name to locate an existing record if targetId is unknown.',
          },
          item: { type: Type.STRING },
          amount: { type: Type.NUMBER },
          unitPrice: {
            type: Type.NUMBER,
            description: 'Unit price when user specifies rate per item/kg/dozen (e.g. 30 per kg).',
          },
          unitQuantity: {
            type: Type.NUMBER,
            description: 'Numeric count/weight when paired with unitPrice (e.g. 2 kg at 30 per kg -> unitQuantity=2, unitPrice=30).',
          },
          currency: { type: Type.STRING },
          category: { type: Type.STRING },
          date: { type: Type.STRING },
          title: { type: Type.STRING },
          due_at: { type: Type.STRING },
          quantity: { type: Type.STRING },
          person: { type: Type.STRING },
          content: { type: Type.STRING },
          topic: { type: Type.STRING },
          notes: { type: Type.STRING },
        },
        required: ['type'],
      },
    },
  },
  required: [
    'transcript',
    'reasoning',
    'needsClarification',
    'clarificationQuestion',
    'replyText',
    'conversationTitle',
    'operations',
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

function buildWorkspaceSnapshot(defaultCurrency: string): string {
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

function isTransientAvailabilityError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  const status = (err as { status?: number }).status;
  return (
    status === 503 ||
    status === 429 ||
    msg.includes('503') ||
    msg.includes('UNAVAILABLE') ||
    msg.includes('high demand') ||
    msg.includes('RESOURCE_EXHAUSTED')
  );
}

function formatGeminiError(err: unknown): Error {
  const raw = err instanceof Error ? err.message : 'Unable to reach AI service.';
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

async function parseInputWithGemini(params: {
  text?: string;
  audioBase64?: string;
  audioMimeType?: string;
  source?: ActionSource;
  language: AppLanguage;
  currency: string;
  recentContext?: string;
  workspaceSnapshot: string;
  timezone?: string;
  timezoneOffsetMinutes?: number;
}): Promise<GeminiParsedPayload> {
  const ai = getAiClient();
  const now = new Date();
  const offsetMin = params.timezoneOffsetMinutes ?? 0;
  const localNow = new Date(now.getTime() - offsetMin * 60 * 1000);
  const todayDate = localNow.toISOString().slice(0, 10);
  const localClockStr = localNow.toISOString().slice(0, 19).replace('T', ' ');
  const nowIso = now.toISOString();
  const tzName = params.timezone || 'UTC';

  const systemInstruction = `You are AreyO, a fast personal assistant for daily tracking, calculations, reminders, and Q&A.
Clock: ${nowIso} UTC | Local: ${localClockStr} (${tzName}, offset ${offsetMin}m) | Today: ${todayDate} | Currency: ${params.currency}.

OPERATIONS:
- expense_add/update/delete: item, amount OR (unitQuantity + unitPrice), currency, category [Food & Dining, Transport, Groceries, Utilities, Shopping, Health, Entertainment, Other], date YYYY-MM-DD.
- reminder_add/complete/update/delete: title, due_at (ISO 8601 UTC from local time).
- grocery_add/remove/complete/update: item, quantity (split multiple items).
- money_lent_add/repaid/update/delete: person, amount, currency, date, notes.
- thought_add/update/delete: content, topic.
(For update/delete, pass targetId from snapshot/history or matchQuery.)

RULES:
1. EXECUTE IMMEDIATELY when intent & values are clear: set needsClarification=false. Auto-pick category silently—never ask user to pick a category.
2. ASK BEFORE DECIDING (needsClarification=true, operations=[]) ONLY if genuinely doubtful:
   - Spending or money lent with NO amount (e.g. "Aloo kharida", "Lent Rahul money") — unless clearly a grocery list add ("Need milk", "Add bread").
   - Ambiguous person + number (e.g. "Rahul 500" — ask if lent to Rahul, repaid by Rahul, or spent).
   - Ambiguous edit/delete (missing target or new value, e.g. "Change milk").
   - Unclear/noisy input or uncertain intent.
   Put one crisp clarifying question in clarificationQuestion and replyText.
3. SELF-CORRECTIONS & SPEECH: If user corrects mid-utterance ("30... actually 35", "nahi 20 minus"), emit ONLY the final corrected value/operation.
4. UNIT PRICE vs TOTAL: "2 kg 60 rs" -> amount=60. "2 kg at 30/kg" or "3 coffees 120 each" -> unitQuantity + unitPrice.
5. PURE MATH vs EXPENSES: Pure arithmetic ("100 + 50", "60 plus 30 minus 20") is calculation-only—answer in replyText and NEVER log as expense_add. In mixed prompts, answer math AND save real updates.
6. WHATSAPP/FORWARDED (${params.source === 'whatsapp' ? 'CURRENT SOURCE=WHATSAPP' : 'when forwarded'}): extract deadlines/events into reminder_add and facts into expenses/grocery/thoughts.
7. CONCISE OUTPUT: reasoning = 1 short specific sentence. replyText = 1-2 short natural sentences, zero emojis.
8. Language: ${getLanguageScriptRule(params.language)}`;

  const parts: Array<{ text: string } | { inlineData: { data: string; mimeType: string } }> = [
    { text: `Workspace: ${params.workspaceSnapshot}` },
  ];

  if (params.recentContext) {
    parts.push({ text: `History:\n${params.recentContext}` });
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
        ? `Audio attached + note "${params.text}". Transcribe and act.`
        : `Transcribe audio and act.`,
    });
  } else {
    parts.push({ text: `User: ${params.text || ''}` });
  }

  const attempts: Array<{ model: string; thinkingLevel: ThinkingLevel; delayMs: number }> = [
    { model: 'gemini-3.1-flash-lite', thinkingLevel: ThinkingLevel.MINIMAL, delayMs: 0 },
    { model: 'gemini-4-hydrogen', thinkingLevel: ThinkingLevel.LOW, delayMs: 150 },
  ];

  let responseText = '{}';
  let lastErr: unknown = null;

  for (const attempt of attempts) {
    if (attempt.delayMs > 0) {
      await sleep(attempt.delayMs);
    }
    try {
      const response = await withTimeout(
        ai.models.generateContent({
          model: attempt.model,
          contents: parts,
          config: {
            systemInstruction,
            responseMimeType: 'application/json',
            responseSchema: OPERATION_SCHEMA,
            thinkingConfig: { thinkingLevel: attempt.thinkingLevel },
          },
        }),
        8500
      );
      responseText = response.text || '{}';
      lastErr = null;
      break;
    } catch (err: unknown) {
      lastErr = err;
      if (!isTransientAvailabilityError(err)) {
        throw formatGeminiError(err);
      }
    }
  }

  if (lastErr) {
    throw formatGeminiError(lastErr);
  }

  const parsed = JSON.parse(responseText) as Partial<GeminiParsedPayload>;

  return {
    transcript: (parsed.transcript || params.text || '').trim(),
    reasoning: (parsed.reasoning || '').trim(),
    needsClarification: Boolean(parsed.needsClarification),
    clarificationQuestion: (parsed.clarificationQuestion || '').trim(),
    replyText: (parsed.replyText || '').trim(),
    conversationTitle: (parsed.conversationTitle || 'New conversation').trim(),
    operations: Array.isArray(parsed.operations) ? parsed.operations : [],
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

  const attempts = [0, 350];
  let lastErr: unknown = null;

  for (const delayMs of attempts) {
    if (delayMs > 0) await sleep(delayMs);
    try {
      const response = await ai.models.generateContent({
        model: 'gemini-3.5-transcribe',
        contents: { parts: [audioPart, { text: prompt }] },
      });
      return (response.text || '').trim();
    } catch (err: unknown) {
      lastErr = err;
      if (!isTransientAvailabilityError(err)) {
        throw formatGeminiError(err);
      }
    }
  }

  throw formatGeminiError(lastErr);
}

function sanitizeOperations(ops: ParsedOperation[]): ParsedOperation[] {
  const oneHourLaterIso = new Date(Date.now() + 60 * 60 * 1000).toISOString();
  const valid: ParsedOperation[] = [];
  for (const op of ops) {
    // Deterministic unitPrice * unitQuantity arithmetic in TypeScript
    if (
      typeof op.unitPrice === 'number' &&
      Number.isFinite(op.unitPrice) &&
      op.unitPrice > 0 &&
      typeof op.unitQuantity === 'number' &&
      Number.isFinite(op.unitQuantity) &&
      op.unitQuantity > 0
    ) {
      op.amount = Number((op.unitQuantity * op.unitPrice).toFixed(2));
    }

    if (op.type === 'expense_add') {
      if (!op.item?.trim()) op.item = 'Expense';
      if (typeof op.amount !== 'number' || !Number.isFinite(op.amount) || op.amount <= 0) {
        continue;
      }
      op.amount = Number(op.amount.toFixed(2));
    }
    if (op.type === 'money_lent_add') {
      if (!op.person?.trim() || typeof op.amount !== 'number' || !Number.isFinite(op.amount) || op.amount <= 0) {
        continue;
      }
      op.amount = Number(op.amount.toFixed(2));
    }
    if (op.type === 'reminder_add') {
      if (!op.title?.trim()) continue;
      if (!op.due_at || Number.isNaN(Date.parse(op.due_at))) {
        op.due_at = oneHourLaterIso;
      }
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

function executeOperationsInTx(params: {
  operations: ParsedOperation[];
  conversationId: number;
  assistantMessageId: number;
  source: ActionSource;
  defaultCurrency: string;
  timezone: string;
  timezoneOffsetMinutes: number;
}): ExecutedActionRecord[] {
  const now = new Date().toISOString();
  const today = now.slice(0, 10);
  const executed: ExecutedActionRecord[] = [];
  const scheduledReminders: Array<{ id: number; dueAt: string }> = [];

  const runTx = db.transaction(() => {
    for (let idx = 0; idx < params.operations.length; idx++) {
      const op = params.operations[idx];

      if (op.type === 'expense_add' && op.item && op.amount) {
        const currency = (op.currency || params.defaultCurrency || 'INR').toUpperCase();
        const category = op.category?.trim() || 'Other';
        const date = op.date?.trim() || today;
        const info = db
          .prepare(
            `INSERT INTO expenses (conversation_id, message_id, item, amount, currency, category, date, notes, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
          )
          .run(
            params.conversationId,
            params.assistantMessageId,
            op.item.trim(),
            Number(op.amount),
            currency,
            category,
            date,
            op.notes?.trim() || '',
            now,
            now
          );
        const recordId = Number(info.lastInsertRowid);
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
            amount: number;
            currency: string;
            category: string;
            date: string;
          };
          const nextItem = op.item?.trim() || existing.item;
          const nextAmount =
            typeof op.amount === 'number' && op.amount > 0 ? Number(op.amount) : existing.amount;
          const nextCurrency = (op.currency || existing.currency).toUpperCase();
          const nextCat = op.category?.trim() || existing.category;
          const nextDate = op.date?.trim() || existing.date;
          db.prepare(
            `UPDATE expenses SET item = ?, amount = ?, currency = ?, category = ?, date = ?, updated_at = ? WHERE id = ?`
          ).run(nextItem, nextAmount, nextCurrency, nextCat, nextDate, now, id);
          const summary = `Updated: ${nextItem} (${nextCurrency} ${nextAmount.toFixed(2)})`;
          db.prepare(
            `INSERT INTO activity_log (source, action_type, target_section, target_id, summary, created_at)
             VALUES (?, 'expense_update', 'expenses', ?, ?, ?)`
          ).run(params.source, id, summary, now);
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
        const dueIso = new Date(op.due_at).toISOString();
        const info = db
          .prepare(
            `INSERT INTO reminders (conversation_id, message_id, title, due_at, timezone, timezone_offset_minutes, status, source, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, 'upcoming', ?, ?, ?)`
          )
          .run(
            params.conversationId,
            params.assistantMessageId,
            op.title.trim(),
            dueIso,
            params.timezone,
            params.timezoneOffsetMinutes,
            params.source,
            now,
            now
          );
        const recordId = Number(info.lastInsertRowid);
        scheduledReminders.push({ id: recordId, dueAt: dueIso });
        const summary = `${op.title.trim()}`;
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
            title: op.title.trim(),
            due_at: dueIso,
          },
        });
      } else if (op.type === 'reminder_update') {
        const id = findRecordId('reminders', op.targetId, op.matchQuery || op.title);
        if (id) {
          const existing = db.prepare(`SELECT title, due_at FROM reminders WHERE id = ?`).get(id) as {
            title: string;
            due_at: string;
          };
          const nextTitle = op.title?.trim() || existing.title;
          const nextDue =
            op.due_at && !Number.isNaN(Date.parse(op.due_at))
              ? new Date(op.due_at).toISOString()
              : existing.due_at;
          db.prepare(
            `UPDATE reminders SET title = ?, due_at = ?, notified_at = NULL, updated_at = ? WHERE id = ?`
          ).run(nextTitle, nextDue, now, id);
          scheduledReminders.push({ id, dueAt: nextDue });
          const summary = `Updated: ${nextTitle}`;
          db.prepare(
            `INSERT INTO activity_log (source, action_type, target_section, target_id, summary, created_at)
             VALUES (?, 'reminder_update', 'reminders', ?, ?, ?)`
          ).run(params.source, id, summary, now);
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
        const info = db
          .prepare(
            `INSERT INTO groceries (conversation_id, message_id, item, quantity, completed, created_at, updated_at)
             VALUES (?, ?, ?, ?, 0, ?, ?)`
          )
          .run(params.conversationId, params.assistantMessageId, op.item.trim(), qty, now, now);
        const recordId = Number(info.lastInsertRowid);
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
        const info = db
          .prepare(
            `INSERT INTO money_lent (conversation_id, message_id, person, amount, currency, date, status, note, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, 'pending', ?, ?, ?)`
          )
          .run(
            params.conversationId,
            params.assistantMessageId,
            op.person.trim(),
            Number(op.amount),
            currency,
            date,
            op.notes?.trim() || '',
            now,
            now
          );
        const recordId = Number(info.lastInsertRowid);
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
          const nextDate = op.date?.trim() || existing.date;
          db.prepare(
            `UPDATE money_lent SET person = ?, amount = ?, currency = ?, date = ?, updated_at = ? WHERE id = ?`
          ).run(nextPerson, nextAmount, nextCurrency, nextDate, now, id);
          const summary = `Updated: ${nextPerson} (${nextCurrency} ${nextAmount.toFixed(2)})`;
          db.prepare(
            `INSERT INTO activity_log (source, action_type, target_section, target_id, summary, created_at)
             VALUES (?, 'money_lent_update', 'money_lent', ?, ?, ?)`
          ).run(params.source, id, summary, now);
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
  const activeTimezone = params.timezone || 'UTC';
  const activeOffsetMin =
    typeof params.timezoneOffsetMinutes === 'number' ? params.timezoneOffsetMinutes : 0;
  const now = new Date().toISOString();
  const processSteps: ProcessTraceStep[] = [];

  let effectiveText = params.text?.trim() || '';
  let passAudioToParser = false;

  if (effectiveText) {
    processSteps.push({
      content: `Read ${params.source} message`,
      status: 'completed',
    });
  } else if (params.audioBase64 && params.audioMimeType) {
    passAudioToParser = true;
    processSteps.push({
      content: 'Transcribed voice recording',
      status: 'completed',
    });
  }

  let conversationId = params.conversationId || null;
  const preCalc =
    !passAudioToParser && effectiveText ? parseLiveUtteranceDeterministically(effectiveText) : null;
  const FAST_MATH_BLOCK_RE =
    /\b(expense|spent|spend|kharch|kharida|liya|liye|bought|paid|pay|rupaye|rupees|rs|inr|usd|eur|lent|udhaar|udhar|borrow|diya|diye|repaid|settled|wapas|remind|reminder|yaad|kal|tomorrow|today|aaj|baje|alarm|am|pm|schedule|grocery|groceries|list|milk|doodh|bread|sabzi|egg|eggs|thought|note|idea|total|how much|kitna|kitne|what|kaun|kya|change|edit|update|delete|remove|cancel|hata|badal|fix|typo)\b/i;

  const useFastMathPath = Boolean(
    preCalc &&
      preCalc.mathSteps.length >= 2 &&
      preCalc.items.length === 0 &&
      preCalc.mathResultPaise !== null &&
      !FAST_MATH_BLOCK_RE.test(effectiveText)
  );

  let parsed: GeminiParsedPayload;

  if (useFastMathPath && preCalc && preCalc.mathResultPaise !== null) {
    const formattedResult = formatPaiseAmount(preCalc.mathResultPaise);
    const equation = preCalc.mathEquation || formattedResult;
    processSteps.push({
      content: `Evaluated calculation: ${equation}`,
      status: 'completed',
    });
    parsed = {
      transcript: effectiveText,
      reasoning: `Calculated ${preCalc.mathSteps.length} steps directly: ${equation}.`,
      needsClarification: false,
      clarificationQuestion: '',
      replyText: `${equation}`,
      conversationTitle: `Calc: ${formattedResult}`,
      operations: [],
    };
  } else {
    let recentContext = '';
    if (conversationId) {
      const prevMsgs = db
        .prepare(
          `SELECT role, raw_text, actions_json FROM messages WHERE conversation_id = ? ORDER BY id DESC LIMIT 5`
        )
        .all(conversationId) as Array<{ role: string; raw_text: string; actions_json: string }>;
      recentContext = prevMsgs
        .reverse()
        .map((m) => {
          const actNote =
            m.actions_json && m.actions_json !== '[]' ? ` [actions: ${m.actions_json}]` : '';
          return `${m.role}: ${m.raw_text}${actNote}`;
        })
        .join('\n');
    }

    const workspaceSnapshot = buildWorkspaceSnapshot(defaultCurrency);
    processSteps.push({
      content: 'Checked saved records & recent history',
      status: 'completed',
    });

    parsed = await parseInputWithGemini({
      text: effectiveText,
      audioBase64: passAudioToParser ? params.audioBase64 : undefined,
      audioMimeType: passAudioToParser ? params.audioMimeType : undefined,
      source: params.source,
      language: activeLanguage,
      currency: defaultCurrency,
      recentContext,
      workspaceSnapshot,
      timezone: activeTimezone,
      timezoneOffsetMinutes: activeOffsetMin,
    });

    processSteps.push({
      content: parsed.reasoning || 'Understood intent, corrections & categories',
      status: 'completed',
    });
  }

  const safeOperations = sanitizeOperations(parsed.operations);
  const needsClarification = Boolean(parsed.needsClarification && safeOperations.length === 0);
  const clarificationQuestion = needsClarification
    ? parsed.clarificationQuestion || parsed.replyText || 'Could you please clarify?'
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

  // Persist structured intent tracking & integer-paise calculation entries
  const recordIntentAndCalcTx = db.transaction(() => {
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
    } else if (deterministicCalc.mathSteps.length > 0 && !needsClarification) {
      db.prepare(
        `INSERT INTO recognized_intents (conversation_id, message_id, intent_type, entities_json, confidence, created_at)
         VALUES (?, ?, 'calculation', ?, 1.0, ?)`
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
    mathEquation: deterministicCalc.mathSteps.length > 0 ? deterministicCalc.mathEquation : null,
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

  const responsePayload: ProcessCommandResponse = {
    conversationId,
    userMessageId,
    assistantMessageId,
    transcript: finalUserTranscript,
    replyText,
    needsClarification,
    clarificationQuestion,
    actions: executedActions,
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
      const existing = db.prepare(`SELECT * FROM groceries WHERE id = ?`).get(params.recordId) as
        | { item: string; quantity: string }
        | undefined;
      if (!existing) throw new Error('Grocery record not found.');
      const nextItem = params.updates.item?.trim() || existing.item;
      const nextQty =
        params.updates.quantity !== undefined ? params.updates.quantity.trim() : existing.quantity;

      db.prepare(`UPDATE groceries SET item = ?, quantity = ?, updated_at = ? WHERE id = ?`).run(
        nextItem,
        nextQty,
        now,
        params.recordId
      );
      updatedSummary = nextQty ? `${nextItem} (${nextQty})` : nextItem;
      updatedFields.item = nextItem;
      updatedFields.quantity = nextQty;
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
