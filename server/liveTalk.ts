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
import { getProfile } from './db.ts';
import {
  buildWorkspaceSnapshot,
  executeLiveToolOperations,
} from './actionEngine.ts';
import { resolveTimezoneContext } from './deterministicParser.ts';
import { onDueReminderBroadcast } from './notifications.ts';
import type { AppLanguage } from '../src/types.ts';

const LIVE_PROVIDER = (process.env.AREYO_LIVE_PROVIDER || 'gemini-live').trim();
const LIVE_MODEL = (process.env.AREYO_LIVE_MODEL || 'gemini-3.8-live').trim();
const LIVE_TRANSCRIBE_MODEL = (
  process.env.AREYO_TRANSCRIBE_LIVE_MODEL || 'gemini-3.5-transcribe-live'
).trim();

function createLiveAiClient(): GoogleGenAI {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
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

const LIVE_TOOL_DECLARATIONS: FunctionDeclaration[] = [
  {
    name: 'execute_areyo_turn',
    description:
      'Commit expenses, reminders, grocery items, money lent records, or thoughts to AreyO database whenever the user mentions purchases, spending, reminders, shopping items, lending/repayment, or notes. Call this BEFORE confirming to the user.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        userText: {
          type: Type.STRING,
          description: 'Clean summary of what the user just asked.',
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
              targetId: { type: Type.NUMBER },
              matchQuery: { type: Type.STRING },
              item: { type: Type.STRING },
              amount: { type: Type.NUMBER },
              unitPrice: { type: Type.NUMBER },
              unitQuantity: { type: Type.NUMBER },
              currency: { type: Type.STRING },
              category: { type: Type.STRING },
              date: { type: Type.STRING },
              title: { type: Type.STRING },
              due_at: {
                type: Type.STRING,
                description:
                  'Exact ISO 8601 UTC timestamp computed from current clock & user timezone.',
              },
              quantity: { type: Type.STRING },
              needed_date: {
                type: Type.STRING,
                description: 'Optional YYYY-MM-DD required date for grocery items.',
              },
              person: { type: Type.STRING },
              content: { type: Type.STRING },
              topic: { type: Type.STRING },
              notes: { type: Type.STRING },
            },
            required: ['type'],
          },
        },
      },
      required: ['operations'],
    },
  },
  {
    name: 'query_workspace_state',
    description:
      'Read current expenses, pending money lent, upcoming reminders, grocery list, and recent thoughts from the database before answering user questions.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        topic: { type: Type.STRING },
      },
    },
  },
];

function sendJson(ws: WebSocket, payload: Record<string, unknown>): void {
  if (ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify(payload));
  }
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
  const systemInstruction = `You are AreyO, a natural, warm, fast personal voice assistant in a real-time two-way conversation.
Current UTC time: ${nowIso}
User timezone: ${tzCtx.timezone} (local date: ${tzCtx.todayYmd}, local time: ${tzCtx.localTimeHm}, UTC offset minutes: ${tzCtx.timezoneOffsetMinutes})
Default currency: ${profile.currency || 'INR'}
Language preference: ${requestedLang}. ${getLiveLanguageInstruction(requestedLang)}

BEHAVIOR RULES:
1. Speak concisely (1-2 crisp sentences), like a helpful human assistant. Zero emojis or markdown formatting in spoken replies.
2. Whenever the user mentions spending/purchases ("20 rupaye ka milk liya"), reminders ("ek minute baad yaad dilana", "kal subah 8 baje medicine"), groceries ("kal ek kilo aloo, do kilo matar"), lending/repayment ("Rahul ko 500 diye"), or thoughts, ALWAYS call execute_areyo_turn immediately BEFORE confirming the saved update.
3. For mid-sentence corrections ("Milk 20 ka liya, actually 25 ka tha"), pass ONLY the final corrected value (25) to execute_areyo_turn.
4. For grocery items, preserve exact user quantities ("1 kg", "0.5 kg", "") and never invent quantities when unspecified.
5. For reminders, compute the exact ISO 8601 UTC timestamp for due_at based on the current UTC time (${nowIso}) and user's local timezone (${tzCtx.timezone}).
6. For pure arithmetic ("200 plus 50 minus 30"), answer directly without logging an expense; if mixed with lending/purchases, answer math AND save the real operations via execute_areyo_turn.
7. Ask a brief question ONLY when essential information is genuinely unclear.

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

            for (const call of message.toolCall.functionCalls) {
              if (call.name === 'execute_areyo_turn') {
                try {
                  const args = (call.args || {}) as {
                    userText?: string;
                    operations?: Parameters<typeof executeLiveToolOperations>[0]['operations'];
                  };
                  const committed = executeLiveToolOperations({
                    operations: Array.isArray(args.operations) ? args.operations : [],
                    conversationId: activeConversationId,
                    userText: args.userText || lastUserSpeechBuffer.trim(),
                    language: requestedLang,
                    timezone: tzCtx.timezone,
                    timezoneOffsetMinutes: tzCtx.timezoneOffsetMinutes,
                  });
                  activeConversationId = committed.conversationId;
                  sendJson(ws, {
                    type: 'actions_committed',
                    conversationId: committed.conversationId,
                    assistantMessageId: committed.assistantMessageId,
                    actions: committed.executedActions,
                    confirmationText: committed.confirmationText,
                  });
                  functionResponses.push({
                    id: call.id,
                    name: call.name,
                    response: {
                      ok: true,
                      savedCount: committed.executedActions.length,
                      confirmationText: committed.confirmationText,
                      actions: committed.executedActions.map((a) => ({
                        section: a.targetSection,
                        summary: a.summary,
                      })),
                    },
                  });
                } catch (err: unknown) {
                  const msg = err instanceof Error ? err.message : 'Database commit failed';
                  functionResponses.push({
                    id: call.id,
                    name: call.name,
                    response: { ok: false, error: msg },
                  });
                }
              } else if (call.name === 'query_workspace_state') {
                const latestSnap = buildWorkspaceSnapshot(getProfile().currency || 'INR');
                functionResponses.push({
                  id: call.id,
                  name: call.name,
                  response: { snapshot: latestSnap },
                });
              }
            }

            if (functionResponses.length > 0) {
              session.sendToolResponse({ functionResponses });
            }
          }
        },
        onerror: (err: unknown) => {
          const message =
            err instanceof Error ? err.message : 'Live voice connection encountered an error.';
          sendJson(ws, { type: 'error', message });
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
    const message = err instanceof Error ? err.message : 'Unable to start Live Talk session.';
    sendJson(ws, { type: 'error', message });
    ws.close(1011, message.slice(0, 120));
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
          const sc = message.serverContent;
          if (sc?.inputTranscription?.text) {
            sendJson(ws, {
              type: 'transcript',
              text: sc.inputTranscription.text,
              isFinal: false,
            });
          }
          const textParts = (sc?.modelTurn?.parts || [])
            .map((p) => p.text || '')
            .join('');
          if (textParts) {
            sendJson(ws, {
              type: 'transcript',
              text: textParts,
              isFinal: Boolean(sc?.turnComplete),
            });
          }
        },
        onerror: (err: unknown) => {
          const msg = err instanceof Error ? err.message : 'Transcription stream error';
          sendJson(ws, { type: 'error', message: msg });
        },
        onclose: () => {
          if (!closed) ws.close();
        },
      },
    });
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : 'Unable to start transcription stream';
    sendJson(ws, { type: 'error', message: msg });
    ws.close(1011, msg.slice(0, 120));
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

export function attachWebSocketHandlers(httpServer: HttpServer): void {
  const wss = new WebSocketServer({ noServer: true });
  const eventClients = new Set<WebSocket>();

  onDueReminderBroadcast((reminders) => {
    if (reminders.length === 0) return;
    const payload = JSON.stringify({ type: 'reminder_due', reminders });
    for (const client of eventClients) {
      if (client.readyState === WebSocket.OPEN) {
        client.send(payload);
      }
    }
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
