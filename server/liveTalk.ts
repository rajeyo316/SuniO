import type { Server as HttpServer, IncomingMessage } from 'http';
import type { Duplex } from 'stream';
import { URL } from 'url';
import {
  GoogleGenAI,
  Modality,
  Type,
  type FunctionDeclaration,
  type LiveServerMessage,
} from '@google/genai';
import { WebSocketServer, WebSocket } from 'ws';
import {
  db,
  getProfile,
} from './db.ts';
import {
  buildWorkspaceSnapshot,
  executeLiveToolOperations,
} from './actionEngine.ts';
import {
  SUNIO_TOOL_DECLARATIONS,
  getConfiguredGeminiApiKey,
  getRelevantContextFromDb,
  logAndFormatGeminiError,
} from './conversationIntelligence.ts';
import { resolveExpenseQuantityAndPrice, type PriceMode } from './quantityPriceResolver.ts';
import {
  resolveLocalDateTimeToIso,
  resolveTimezoneContext,
  type DeterministicOperation,
} from './deterministicParser.ts';
import { onDueReminderBroadcast } from './notifications.ts';
import type { AppLanguage } from '../src/types.ts';

const LIVE_PROVIDER = (process.env.SUNIO_LIVE_PROVIDER || 'gemini-live').trim();
const LIVE_MODEL = (process.env.SUNIO_LIVE_MODEL || 'gemini-3.8-live').trim();
const LIVE_TRANSCRIBE_MODEL = (
  process.env.SUNIO_TRANSCRIBE_LIVE_MODEL || 'gemini-3.5-transcribe-live'
).trim();

function createLiveAiClient(): GoogleGenAI {
  const apiKey = getConfiguredGeminiApiKey();
  if (!apiKey) {
    throw new Error(
      'GEMINI_API_KEY is missing. Add GEMINI_API_KEY in AI Studio Settings > Secrets to use Live Talk.'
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

function getLiveLanguageInstruction(language: AppLanguage): string {
  switch (language) {
    case 'Hindi':
      return 'Respond naturally in conversational Hindi (Devanagari in text transcripts). Preserve numbers, dates, and names cleanly.';
    case 'Hinglish':
      return 'Respond naturally in everyday Hinglish (casual Hindi-English mix, Roman script in transcripts). Understand Indian grocery names, rupee amounts, and casual speech effortlessly.';
    case 'Bengali':
      return 'Respond naturally in conversational Bengali (বাংলা script in transcripts).';
    case 'Telugu':
      return 'Respond naturally in conversational Telugu (తెలుగు script in transcripts).';
    case 'Kannada':
      return 'Respond naturally in conversational Kannada (ಕನ್ನಡ script in transcripts).';
    default:
      return 'Respond naturally in concise, warm conversational English while understanding Hinglish, Hindi, Bengali, Telugu, and Kannada terms seamlessly.';
  }
}

// Use the 7 unified Section 6 Gemini Function Declarations from conversationIntelligence.ts
const LIVE_TOOL_DECLARATIONS: FunctionDeclaration[] = SUNIO_TOOL_DECLARATIONS;

function sendJson(ws: WebSocket, payload: Record<string, unknown>): void {
  if (ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify(payload));
  }
}

function normalizeLiveScheduledAt(
  rawVal: unknown,
  offsetMin: number,
  existingDueAtIso?: string
): string | undefined {
  if (typeof rawVal !== 'string' || !rawVal.trim()) return undefined;
  const raw = rawVal.trim();
  const relMatch = raw.match(/^\+(\d+(?:\.\d+)?)\s*(m|min|mins|minute|minutes|h|hr|hrs|hour|hours)$/i);
  if (relMatch) {
    const val = Number(relMatch[1]);
    const mins = Math.max(1, Math.round(val * (/^h/i.test(relMatch[2]) ? 60 : 1)));
    return new Date(Date.now() + mins * 60 * 1000).toISOString();
  }
  if (/^\d{4}-\d{2}-\d{2}$/.test(raw) && existingDueAtIso && !Number.isNaN(Date.parse(existingDueAtIso))) {
    const exLocal = new Date(Date.parse(existingDueAtIso) - offsetMin * 60 * 1000);
    const hh = String(exLocal.getUTCHours()).padStart(2, '0');
    const mm = String(exLocal.getUTCMinutes()).padStart(2, '0');
    return resolveLocalDateTimeToIso(`${raw} ${hh}:${mm}`, offsetMin) || undefined;
  }
  const localMatch = raw.match(/^(\d{4}-\d{2}-\d{2})[T ](\d{2}):(\d{2})(?::(\d{2}))?$/);
  if (localMatch) {
    return resolveLocalDateTimeToIso(`${localMatch[1]} ${localMatch[2]}:${localMatch[3]}`, offsetMin) || undefined;
  }
  return raw;
}

async function handleLiveTalkConnection(ws: WebSocket, reqUrl: URL): Promise<void> {
  if (LIVE_PROVIDER !== 'gemini-live') {
    sendJson(ws, {
      type: 'error',
      message: `Unsupported live provider: ${LIVE_PROVIDER}`,
    });
    ws.close(1008, 'Unsupported live provider');
    return;
  }

  const profile = getProfile();
  const requestedLang = (reqUrl.searchParams.get('language') || profile.language) as AppLanguage;
  const requestedConvId = reqUrl.searchParams.get('conversationId');
  let activeConversationId = requestedConvId ? Number(requestedConvId) : null;
  if (activeConversationId !== null && !Number.isFinite(activeConversationId)) {
    activeConversationId = null;
  }
  const reqTz = reqUrl.searchParams.get('timezone') || undefined;
  const reqOffsetRaw = reqUrl.searchParams.get('timezoneOffsetMinutes');
  const reqOffset = reqOffsetRaw !== null ? Number(reqOffsetRaw) : undefined;

  const tzCtx = resolveTimezoneContext({
    requestedTimezone: reqTz,
    requestedOffsetMinutes: Number.isFinite(reqOffset) ? reqOffset : undefined,
    profileTimezone: profile.timezone,
  });

  const nowIso = new Date().toISOString();
  const snapshot = buildWorkspaceSnapshot(profile.currency || 'INR');
  const systemInstruction = `You are SuniO, a natural, warm, fast personal voice assistant in a real-time two-way conversation.
Current UTC time: ${nowIso}
User timezone: ${tzCtx.timezone} (local date: ${tzCtx.todayYmd}, local time: ${tzCtx.localTimeHm}, UTC offset minutes: ${tzCtx.timezoneOffsetMinutes})
Default currency: ${profile.currency || 'INR'}
Language preference: ${requestedLang}. ${getLiveLanguageInstruction(requestedLang)}

BEHAVIOR RULES:
1. Speak concisely (1-2 crisp sentences), like a helpful human assistant. Zero emojis or markdown formatting in spoken replies.
2. Understand the user's meaning, tense, and multiple intentions in one turn. You may call multiple tools in the same turn (e.g. create_expense + create_reminder + add_grocery_item + record_money_lent).
3. Tool calls stage a pending confirmation preview in the app and NEVER save directly until the user taps Confirm. Tell the user what you understood and ask them to confirm, edit, or discard in the app.
4. For mid-sentence corrections ("Milk 100 ka liya tha, nahi 120 ka tha"), call create_expense ONCE with the final corrected amount (120). For cross-turn changes/cancellations, call correct_existing_action.
5. For reminders, NEVER invent a missing title. If user says "kal subah 10 baje ka reminder laga dena" without stating what to remind about, do NOT call create_reminder—ask one brief follow-up question for the reminder title while staging any other clear items.
6. For grocery items, preserve exact user quantities ("1 kg", "0.5 kg") and leave quantity omitted when unspecified.
7. For personal notes/observations ("Ye baat yaad rakhna"), call save_thought—do not confuse them with timed reminders.
8. Ask a brief question ONLY when essential information is genuinely unclear.
9. For expenses, distinguish quantity, unit_price, and total amount (total = quantity * unit_price). Never treat a bare quantity like "ek milk" as 1 rupee; if price is missing or if multiple countable items have one price without "each"/"total" (e.g. "do chocolate 50 rupaye ki"), ask one brief clarification question before staging. For measure units like "1 litre milk 30 rupaye ka", treat 30 as the total amount without multiplying twice.

Current workspace snapshot: ${snapshot}`;

  let session: Awaited<ReturnType<GoogleGenAI['live']['connect']>> | null = null;
  let closed = false;
  let lastUserSpeechBuffer = '';

  try {
    const ai = createLiveAiClient();
    sendJson(ws, {
      type: 'status',
      status: 'connecting',
      provider: LIVE_PROVIDER,
      model: LIVE_MODEL,
    });

    session = await ai.live.connect({
      model: LIVE_MODEL,
      config: {
        responseModalities: [Modality.AUDIO],
        speechConfig: {
          voiceConfig: {
            prebuiltVoiceConfig: { voiceName: 'Zephyr' },
          },
        },
        systemInstruction,
        inputAudioTranscription: {},
        outputAudioTranscription: {},
        tools: [{ functionDeclarations: LIVE_TOOL_DECLARATIONS }],
      },
      callbacks: {
        onopen: () => {
          if (!closed) {
            sendJson(ws, { type: 'status', status: 'listening' });
          }
        },
        onmessage: (message: LiveServerMessage) => {
          if (closed) return;
          const serverContent = message.serverContent;
          if (serverContent) {
            if (serverContent.interrupted) {
              sendJson(ws, { type: 'interrupted' });
            }
            if (serverContent.inputTranscription?.text) {
              lastUserSpeechBuffer += serverContent.inputTranscription.text;
              sendJson(ws, {
                type: 'input_transcript',
                text: serverContent.inputTranscription.text,
              });
            }
            if (serverContent.outputTranscription?.text) {
              sendJson(ws, {
                type: 'output_transcript',
                text: serverContent.outputTranscription.text,
              });
            }
            const parts = serverContent.modelTurn?.parts || [];
            for (const part of parts) {
              if (part.inlineData?.data) {
                sendJson(ws, {
                  type: 'audio',
                  data: part.inlineData.data,
                  mimeType: part.inlineData.mimeType || 'audio/pcm;rate=24000',
                });
              }
            }
            if (serverContent.turnComplete) {
              lastUserSpeechBuffer = '';
              sendJson(ws, { type: 'turn_complete' });
            }
          }

          if (message.toolCall?.functionCalls && message.toolCall.functionCalls.length > 0 && session) {
            const functionResponses: Array<{
              id?: string;
              name?: string;
              response: Record<string, unknown>;
            }> = [];

            const writeOperations: DeterministicOperation[] = [];
            const writeCallIds: Array<{ id?: string; name?: string }> = [];

            for (const call of message.toolCall.functionCalls) {
              const args = (call.args || {}) as Record<string, unknown>;
              if (call.name === 'get_relevant_context') {
                const ctx = getRelevantContextFromDb({
                  section: typeof args.section === 'string' ? args.section : 'all',
                  searchQuery: typeof args.search_query === 'string' ? args.search_query : undefined,
                  conversationId: activeConversationId,
                  limit: typeof args.limit === 'number' ? args.limit : 6,
                  defaultCurrency: getProfile().currency || 'INR',
                });
                functionResponses.push({
                  id: call.id,
                  name: call.name,
                  response: ctx,
                });
              } else if (call.name === 'create_expense') {
                const expenseCallCount = message.toolCall.functionCalls.filter(
                  (fc) => fc.name === 'create_expense'
                ).length;
                const speechNorm = lastUserSpeechBuffer.trim();
                const qpr =
                  expenseCallCount === 1 && speechNorm
                    ? resolveExpenseQuantityAndPrice(
                        speechNorm,
                        typeof args.currency === 'string' ? args.currency : 'INR',
                        true
                      )
                    : null;

                let unitPriceVal =
                  typeof args.unit_price === 'number' && Number.isFinite(args.unit_price) && args.unit_price > 0
                    ? Number(args.unit_price.toFixed(2))
                    : undefined;
                let qtyVal =
                  typeof args.quantity === 'number' && Number.isFinite(args.quantity) && args.quantity > 0
                    ? args.quantity
                    : undefined;
                let unitStr = typeof args.unit === 'string' && args.unit.trim() ? args.unit.trim() : undefined;
                let priceMode: PriceMode | undefined =
                  args.price_mode === 'unit' ||
                  args.price_mode === 'total' ||
                  args.price_mode === 'ambiguous' ||
                  args.price_mode === 'missing'
                    ? args.price_mode
                    : undefined;
                let amountVal =
                  typeof args.amount === 'number' && Number.isFinite(args.amount) ? args.amount : 0;

                if (qpr && qpr.status === 'missing_price') {
                  functionResponses.push({
                    id: call.id,
                    name: call.name,
                    response: {
                      ok: false,
                      needsClarification: true,
                      question: qpr.clarificationQuestion || 'How much did that item cost?',
                    },
                  });
                  continue;
                }
                if (qpr && qpr.status === 'ambiguous_total_vs_each') {
                  functionResponses.push({
                    id: call.id,
                    name: call.name,
                    response: {
                      ok: false,
                      needsClarification: true,
                      question:
                        qpr.clarificationQuestion ||
                        'Was that the total price for all items or the price per item?',
                    },
                  });
                  continue;
                }
                if (qpr && qpr.status === 'resolved') {
                  qtyVal = qpr.quantity ?? qtyVal;
                  unitStr = qpr.unit ?? unitStr;
                  priceMode = qpr.priceMode;
                  if (qpr.priceMode === 'unit' && qpr.unitPrice && qpr.totalAmount) {
                    unitPriceVal = qpr.unitPrice;
                    amountVal = qpr.totalAmount;
                  } else if (qpr.totalAmount) {
                    amountVal = qpr.totalAmount;
                    unitPriceVal = undefined;
                  }
                } else if (priceMode === 'missing' || priceMode === 'ambiguous' || amountVal <= 0) {
                  functionResponses.push({
                    id: call.id,
                    name: call.name,
                    response: {
                      ok: false,
                      needsClarification: true,
                      question:
                        priceMode === 'ambiguous'
                          ? 'Was that price in total or per item?'
                          : 'How much did you pay for that item?',
                    },
                  });
                  continue;
                } else if (priceMode === 'unit' && unitPriceVal && qtyVal) {
                  amountVal = Number((Math.round(qtyVal * Math.round(unitPriceVal * 100)) / 100).toFixed(2));
                }

                const unitPricePaise = unitPriceVal ? Math.round(unitPriceVal * 100) : undefined;
                const amountPaise = Math.round(amountVal * 100);
                writeOperations.push({
                  type: 'expense_add',
                  item: qpr?.itemName || String(args.item_name || ''),
                  canonicalItem: qpr?.canonicalItem || undefined,
                  amount: Number((amountPaise / 100).toFixed(2)),
                  amountPaise,
                  unitPrice: unitPriceVal,
                  unitPricePaise,
                  priceMode: priceMode || (unitPriceVal ? 'unit' : 'total'),
                  currency: typeof args.currency === 'string' ? args.currency : undefined,
                  category: typeof args.category === 'string' ? args.category : undefined,
                  date: typeof args.date === 'string' ? args.date : undefined,
                  unitQuantity: qtyVal,
                  unit: unitStr,
                  notes: typeof args.notes === 'string' ? args.notes : undefined,
                });
                writeCallIds.push({ id: call.id, name: call.name });
              } else if (call.name === 'create_reminder') {
                writeOperations.push({
                  type: 'reminder_add',
                  title: String(args.title || ''),
                  due_at: normalizeLiveScheduledAt(args.scheduled_at, tzCtx.timezoneOffsetMinutes),
                });
                writeCallIds.push({ id: call.id, name: call.name });
              } else if (call.name === 'add_grocery_item') {
                const qty =
                  typeof args.quantity === 'number' && Number.isFinite(args.quantity)
                    ? typeof args.unit === 'string' && args.unit.trim()
                      ? `${args.quantity} ${args.unit.trim()}`
                      : String(args.quantity)
                    : '';
                writeOperations.push({
                  type: 'grocery_add',
                  item: String(args.item_name || ''),
                  quantity: qty,
                  needed_date: typeof args.needed_on_date === 'string' ? args.needed_on_date : undefined,
                  category: typeof args.category === 'string' ? args.category : 'Groceries',
                });
                writeCallIds.push({ id: call.id, name: call.name });
              } else if (call.name === 'record_money_lent') {
                writeOperations.push({
                  type: 'money_lent_add',
                  person: String(args.person_name || ''),
                  amount: Number(args.amount || 0),
                  currency: typeof args.currency === 'string' ? args.currency : undefined,
                  date: typeof args.date === 'string' ? args.date : undefined,
                  notes: typeof args.notes === 'string' ? args.notes : undefined,
                });
                writeCallIds.push({ id: call.id, name: call.name });
              } else if (call.name === 'save_thought') {
                writeOperations.push({
                  type: 'thought_add',
                  content: String(args.content || ''),
                  topic: typeof args.topic === 'string' ? args.topic : 'General',
                });
                writeCallIds.push({ id: call.id, name: call.name });
              } else if (call.name === 'correct_existing_action') {
                const sec = String(args.target_section || 'expenses');
                const opMode = String(args.operation || 'update');
                const targetId = typeof args.target_id === 'number' ? args.target_id : undefined;
                const matchQuery =
                  typeof args.match_query === 'string'
                    ? args.match_query
                    : typeof args.item_name === 'string'
                    ? args.item_name
                    : typeof args.title === 'string'
                    ? args.title
                    : typeof args.person_name === 'string'
                    ? args.person_name
                    : undefined;

                if (sec === 'expenses') {
                  let resolvedAmount = typeof args.amount === 'number' ? args.amount : undefined;
                  const delta = typeof args.delta_amount === 'number' && Number.isFinite(args.delta_amount) ? args.delta_amount : undefined;
                  if (opMode !== 'delete' && delta !== undefined && delta !== 0) {
                    const row = targetId
                      ? (db.prepare(`SELECT amount FROM expenses WHERE id = ?`).get(targetId) as { amount: number } | undefined)
                      : matchQuery
                      ? (db.prepare(`SELECT amount FROM expenses WHERE LOWER(item) LIKE LOWER(?) ORDER BY id DESC LIMIT 1`).get(`%${matchQuery}%`) as { amount: number } | undefined)
                      : (db.prepare(`SELECT amount FROM expenses ORDER BY id DESC LIMIT 1`).get() as { amount: number } | undefined);
                    if (row) {
                      resolvedAmount = Number(Math.max(0.01, row.amount + delta).toFixed(2));
                    }
                  }
                  writeOperations.push({
                    type: opMode === 'delete' ? 'expense_delete' : 'expense_update',
                    targetId,
                    matchQuery,
                    item: typeof args.item_name === 'string' ? args.item_name : undefined,
                    amount: resolvedAmount,
                  });
                } else if (sec === 'reminders') {
                  let existingDue: string | undefined;
                  if (opMode === 'update' && typeof args.scheduled_at === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(args.scheduled_at.trim())) {
                    const row = targetId
                      ? (db.prepare(`SELECT due_at FROM reminders WHERE id = ?`).get(targetId) as { due_at: string } | undefined)
                      : matchQuery
                      ? (db.prepare(`SELECT due_at FROM reminders WHERE LOWER(title) LIKE LOWER(?) ORDER BY id DESC LIMIT 1`).get(`%${matchQuery}%`) as { due_at: string } | undefined)
                      : (db.prepare(`SELECT due_at FROM reminders ORDER BY id DESC LIMIT 1`).get() as { due_at: string } | undefined);
                    existingDue = row?.due_at;
                  }
                  writeOperations.push({
                    type:
                      opMode === 'delete'
                        ? 'reminder_delete'
                        : opMode === 'complete'
                        ? 'reminder_complete'
                        : 'reminder_update',
                    targetId,
                    matchQuery,
                    title: typeof args.title === 'string' ? args.title : undefined,
                    due_at: normalizeLiveScheduledAt(args.scheduled_at, tzCtx.timezoneOffsetMinutes, existingDue),
                  });
                } else if (sec === 'grocery') {
                  writeOperations.push({
                    type:
                      opMode === 'delete'
                        ? 'grocery_remove'
                        : opMode === 'complete'
                        ? 'grocery_complete'
                        : 'grocery_update',
                    targetId,
                    matchQuery,
                    item: typeof args.item_name === 'string' ? args.item_name : undefined,
                  });
                } else if (sec === 'money_lent') {
                  let resolvedLentAmount = typeof args.amount === 'number' ? args.amount : undefined;
                  const delta = typeof args.delta_amount === 'number' && Number.isFinite(args.delta_amount) ? args.delta_amount : undefined;
                  if (opMode !== 'delete' && delta !== undefined && delta !== 0) {
                    const row = targetId
                      ? (db.prepare(`SELECT amount FROM money_lent WHERE id = ?`).get(targetId) as { amount: number } | undefined)
                      : matchQuery
                      ? (db.prepare(`SELECT amount FROM money_lent WHERE LOWER(person) LIKE LOWER(?) ORDER BY id DESC LIMIT 1`).get(`%${matchQuery}%`) as { amount: number } | undefined)
                      : (db.prepare(`SELECT amount FROM money_lent ORDER BY id DESC LIMIT 1`).get() as { amount: number } | undefined);
                    if (row) {
                      resolvedLentAmount = Number(Math.max(0.01, row.amount + delta).toFixed(2));
                    }
                  }
                  writeOperations.push({
                    type:
                      opMode === 'delete'
                        ? 'money_lent_delete'
                        : opMode === 'repaid'
                        ? 'money_lent_repaid'
                        : 'money_lent_update',
                    targetId,
                    matchQuery,
                    person: typeof args.person_name === 'string' ? args.person_name : undefined,
                    amount: resolvedLentAmount,
                  });
                } else if (sec === 'thoughts') {
                  writeOperations.push({
                    type: opMode === 'delete' ? 'thought_delete' : 'thought_update',
                    targetId,
                    matchQuery,
                    content: typeof args.content === 'string' ? args.content : undefined,
                  });
                }
                writeCallIds.push({ id: call.id, name: call.name });
              }
            }

            if (writeOperations.length > 0) {
              try {
                const staged = executeLiveToolOperations({
                  operations: writeOperations,
                  conversationId: activeConversationId,
                  userText: lastUserSpeechBuffer.trim(),
                  language: requestedLang,
                  timezone: tzCtx.timezone,
                  timezoneOffsetMinutes: tzCtx.timezoneOffsetMinutes,
                });
                activeConversationId = staged.conversationId;
                sendJson(ws, {
                  type: 'actions_pending',
                  conversationId: staged.conversationId,
                  assistantMessageId: staged.assistantMessageId,
                  reviewItems: staged.reviewItems,
                  reviewStatus: staged.reviewStatus,
                  confirmationText: staged.confirmationText,
                });
                for (let idx = 0; idx < writeCallIds.length; idx++) {
                  const wc = writeCallIds[idx];
                  const stagedDraft = staged.reviewItems[idx];
                  functionResponses.push({
                    id: wc.id,
                    name: wc.name,
                    response: {
                      ok: true,
                      pendingConfirmation: true,
                      pendingCount: staged.reviewItems.length,
                      item: stagedDraft
                        ? {
                            section: stagedDraft.targetSection,
                            label: stagedDraft.label,
                            amount: stagedDraft.amount ?? null,
                            quantity: stagedDraft.quantity ?? null,
                          }
                        : null,
                      confirmationText: staged.confirmationText,
                    },
                  });
                }
              } catch (err: unknown) {
                const msg = err instanceof Error ? err.message : 'Database commit failed';
                for (const wc of writeCallIds) {
                  functionResponses.push({
                    id: wc.id,
                    name: wc.name,
                    response: { ok: false, error: msg },
                  });
                }
              }
            }

            if (functionResponses.length > 0) {
              session.sendToolResponse({ functionResponses });
            }
          }
        },
        onerror: (err: unknown) => {
          const formatted = logAndFormatGeminiError('live_conversation', LIVE_MODEL, err);
          sendJson(ws, { type: 'error', message: formatted.message });
        },
        onclose: () => {
          if (!closed) {
            sendJson(ws, { type: 'status', status: 'disconnected' });
            ws.close();
          }
        },
      },
    });
  } catch (err: unknown) {
    const formatted = logAndFormatGeminiError('live_conversation', LIVE_MODEL, err);
    sendJson(ws, { type: 'error', message: formatted.message });
    ws.close(1011, formatted.message.slice(0, 120));
    return;
  }

  ws.on('message', (rawData) => {
    if (closed || !session) return;
    try {
      const msg = JSON.parse(rawData.toString()) as {
        type?: string;
        data?: string;
        text?: string;
      };
      if (msg.type === 'audio' && msg.data) {
        session.sendRealtimeInput({
          audio: {
            data: msg.data,
            mimeType: 'audio/pcm;rate=16000',
          },
        });
      } else if (msg.type === 'text_input' && msg.text?.trim()) {
        session.sendClientContent({
          turns: [{ role: 'user', parts: [{ text: msg.text.trim() }] }],
          turnComplete: true,
        });
      } else if (msg.type === 'audio_stream_end') {
        session.sendRealtimeInput({ audioStreamEnd: true });
      }
    } catch {
      // Ignore malformed client frames
    }
  });

  ws.on('close', () => {
    closed = true;
    try {
      session?.close();
    } catch {
      // ignore close errors
    }
  });
}

async function handleLiveTranscribeConnection(ws: WebSocket, reqUrl: URL): Promise<void> {
  const profile = getProfile();
  const language = (reqUrl.searchParams.get('language') || profile.language) as AppLanguage;
  let session: Awaited<ReturnType<GoogleGenAI['live']['connect']>> | null = null;
  let closed = false;

  try {
    const ai = createLiveAiClient();
    session = await ai.live.connect({
      model: LIVE_TRANSCRIBE_MODEL,
      config: {
        responseModalities: [Modality.TEXT],
        inputAudioTranscription: {},
        systemInstruction: `Transcribe incoming speech verbatim. ${getLiveLanguageInstruction(language)} Return only the spoken words.`,
      },
      callbacks: {
        onopen: () => {
          if (!closed) sendJson(ws, { type: 'ready' });
        },
        onmessage: (message: LiveServerMessage) => {
          if (closed) return;
          const sc = message.serverContent as (LiveServerMessage['serverContent'] & {
            interimInputTranscription?: { text?: string };
          }) | undefined;
          if (sc?.interimInputTranscription?.text) {
            sendJson(ws, {
              type: 'transcript',
              text: sc.interimInputTranscription.text,
              isFinal: false,
              interim: true,
            });
          }
          if (sc?.inputTranscription?.text) {
            sendJson(ws, {
              type: 'transcript',
              text: sc.inputTranscription.text,
              isFinal: true,
              interim: false,
            });
          } else {
            const textParts = (sc?.modelTurn?.parts || [])
              .map((p) => p.text || '')
              .join('');
            if (textParts) {
              sendJson(ws, {
                type: 'transcript',
                text: textParts,
                isFinal: Boolean(sc?.turnComplete),
                interim: false,
              });
            }
          }
        },
        onerror: (err: unknown) => {
          const formatted = logAndFormatGeminiError('transcription', LIVE_TRANSCRIBE_MODEL, err);
          sendJson(ws, { type: 'error', message: formatted.message });
        },
        onclose: () => {
          if (!closed) ws.close();
        },
      },
    });
  } catch (err: unknown) {
    const formatted = logAndFormatGeminiError('transcription', LIVE_TRANSCRIBE_MODEL, err);
    sendJson(ws, { type: 'error', message: formatted.message });
    ws.close(1011, formatted.message.slice(0, 120));
    return;
  }

  ws.on('message', (raw) => {
    if (closed || !session) return;
    try {
      const msg = JSON.parse(raw.toString()) as { type?: string; data?: string };
      if (msg.type === 'audio' && msg.data) {
        session.sendRealtimeInput({
          audio: {
            data: msg.data,
            mimeType: 'audio/pcm;rate=16000',
          },
        });
      } else if (msg.type === 'audio_stream_end') {
        session.sendRealtimeInput({ audioStreamEnd: true });
      }
    } catch {
      // ignore
    }
  });

  ws.on('close', () => {
    closed = true;
    try {
      session?.close();
    } catch {
      // ignore
    }
  });
}

const eventClients = new Set<WebSocket>();

export function broadcastEventToClients(payload: Record<string, unknown>): void {
  const serialized = JSON.stringify(payload);
  for (const client of eventClients) {
    if (client.readyState === WebSocket.OPEN) {
      client.send(serialized);
    }
  }
}

export function attachWebSocketHandlers(httpServer: HttpServer): void {
  const wss = new WebSocketServer({ noServer: true });

  onDueReminderBroadcast((reminders) => {
    if (reminders.length === 0) return;
    broadcastEventToClients({ type: 'reminder_due', reminders });
  });

  httpServer.on('upgrade', (request: IncomingMessage, socket: Duplex, head: Buffer) => {
    const urlStr = request.url || '/';
    let parsedUrl: URL;
    try {
      parsedUrl = new URL(urlStr, 'http://localhost');
    } catch {
      socket.destroy();
      return;
    }

    const pathname = parsedUrl.pathname;
    if (
      pathname !== '/ws/live-talk' &&
      pathname !== '/ws/transcribe' &&
      pathname !== '/ws/events'
    ) {
      // Leave unhandled paths alone (e.g., HMR)
      return;
    }

    wss.handleUpgrade(request, socket, head, (ws) => {
      if (pathname === '/ws/live-talk') {
        void handleLiveTalkConnection(ws, parsedUrl);
      } else if (pathname === '/ws/transcribe') {
        void handleLiveTranscribeConnection(ws, parsedUrl);
      } else if (pathname === '/ws/events') {
        eventClients.add(ws);
        sendJson(ws, { type: 'connected' });
        ws.on('close', () => {
          eventClients.delete(ws);
        });
      }
    });
  });
}
