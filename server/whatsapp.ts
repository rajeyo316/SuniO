import crypto from 'crypto';
import { db } from './db.ts';
import { processAssistantCommand } from './actionEngine.ts';
import { getDatabasePersistenceMode, isServerlessRuntime } from './runtimeEnv.ts';
import type { WhatsAppStatusInfo } from '../src/types.ts';

function getWhatsAppConfig() {
  const verifyToken = (process.env.WHATSAPP_VERIFY_TOKEN || '').trim();
  const accessToken = (process.env.WHATSAPP_ACCESS_TOKEN || '').trim();
  const phoneNumberId = (process.env.WHATSAPP_PHONE_NUMBER_ID || '').trim();
  const appSecret = (process.env.WHATSAPP_APP_SECRET || '').trim();

  const missingFields: string[] = [];
  if (!verifyToken) missingFields.push('WHATSAPP_VERIFY_TOKEN');
  if (!accessToken) missingFields.push('WHATSAPP_ACCESS_TOKEN');
  if (!phoneNumberId) missingFields.push('WHATSAPP_PHONE_NUMBER_ID');

  return {
    verifyToken,
    accessToken,
    phoneNumberId,
    appSecret,
    configured: missingFields.length === 0,
    missingFields,
  };
}

export function getWhatsAppStatus(): WhatsAppStatusInfo {
  const cfg = getWhatsAppConfig();
  let recentEvents: WhatsAppStatusInfo['recentEvents'] = [];
  if (getDatabasePersistenceMode() === 'local-sqlite') {
    try {
      recentEvents = db
        .prepare(
          `SELECT id, wa_message_id, from_number, message_type, raw_content, status, error, created_at
           FROM whatsapp_events
           ORDER BY id DESC
           LIMIT 20`
        )
        .all() as WhatsAppStatusInfo['recentEvents'];
    } catch {
      recentEvents = [];
    }
  }

  return {
    configured: cfg.configured,
    missingFields: cfg.missingFields,
    verifyTokenConfigured: Boolean(cfg.verifyToken),
    appSecretConfigured: Boolean(cfg.appSecret),
    webhookPath: '/api/whatsapp/webhook',
    recentEvents,
  };
}

export function verifyWebhookChallenge(params: {
  mode?: string;
  token?: string;
  challenge?: string;
}): { ok: boolean; status: number; body: string } {
  const cfg = getWhatsAppConfig();
  if (!cfg.verifyToken) {
    return {
      ok: false,
      status: 503,
      body: 'WHATSAPP_VERIFY_TOKEN is not configured on the server.',
    };
  }
  if (params.mode === 'subscribe' && params.token === cfg.verifyToken && params.challenge) {
    return { ok: true, status: 200, body: params.challenge };
  }
  return { ok: false, status: 403, body: 'Verification token mismatch.' };
}

export function verifyWebhookSignature(rawBody: Buffer | undefined, signatureHeader: string | undefined): boolean {
  const cfg = getWhatsAppConfig();
  if (!cfg.appSecret) {
    return !isServerlessRuntime() && process.env.NODE_ENV !== 'production';
  }
  if (!rawBody || !signatureHeader || !signatureHeader.startsWith('sha256=')) {
    return false;
  }
  const expected = crypto
    .createHmac('sha256', cfg.appSecret)
    .update(rawBody)
    .digest('hex');
  const provided = signatureHeader.slice('sha256='.length);
  if (expected.length !== provided.length) return false;
  return crypto.timingSafeEqual(Buffer.from(expected, 'hex'), Buffer.from(provided, 'hex'));
}

async function fetchWhatsAppAudioBase64(mediaId: string, accessToken: string): Promise<{
  base64: string;
  mimeType: string;
}> {
  const metaRes = await fetch(`https://graph.facebook.com/v21.0/${encodeURIComponent(mediaId)}`, {
    headers: { Authorization: `Bearer ${accessToken}` },
  });
  if (!metaRes.ok) {
    throw new Error(`Failed to fetch WhatsApp media metadata (${metaRes.status}).`);
  }
  const metaJson = (await metaRes.json()) as { url?: string; mime_type?: string };
  if (!metaJson.url) {
    throw new Error('WhatsApp media response did not include a download URL.');
  }

  const fileRes = await fetch(metaJson.url, {
    headers: { Authorization: `Bearer ${accessToken}` },
  });
  if (!fileRes.ok) {
    throw new Error(`Failed to download WhatsApp audio (${fileRes.status}).`);
  }
  const arrayBuf = await fileRes.arrayBuffer();
  return {
    base64: Buffer.from(arrayBuf).toString('base64'),
    mimeType: metaJson.mime_type || 'audio/ogg',
  };
}

async function sendWhatsAppReply(to: string, message: string): Promise<void> {
  const cfg = getWhatsAppConfig();
  if (!cfg.accessToken || !cfg.phoneNumberId) return;

  await fetch(
    `https://graph.facebook.com/v21.0/${encodeURIComponent(cfg.phoneNumberId)}/messages`,
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${cfg.accessToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        messaging_product: 'whatsapp',
        to,
        type: 'text',
        text: { body: message },
      }),
    }
  );
}

interface WhatsAppWebhookBody {
  entry?: Array<{
    changes?: Array<{
      value?: {
        messages?: Array<{
          id?: string;
          from?: string;
          type?: string;
          text?: { body?: string };
          audio?: { id?: string; mime_type?: string };
          voice?: { id?: string; mime_type?: string };
        }>;
      };
    }>;
  }>;
}

export async function handleIncomingWhatsAppPayload(body: WhatsAppWebhookBody): Promise<void> {
  const cfg = getWhatsAppConfig();
  const now = new Date().toISOString();

  const entries = Array.isArray(body.entry) ? body.entry : [];
  for (const entry of entries) {
    const changes = Array.isArray(entry.changes) ? entry.changes : [];
    for (const change of changes) {
      const messages = Array.isArray(change.value?.messages) ? change.value.messages : [];
      for (const msg of messages) {
        const waId = msg.id || null;
        const from = msg.from || null;
        const msgType = msg.type || 'unknown';

        try {
          let resultReply = '';
          let rawSummary = '';

          if (msgType === 'text' && msg.text?.body) {
            rawSummary = msg.text.body;
            const processed = await processAssistantCommand({
              text: msg.text.body,
              source: 'whatsapp',
            });
            resultReply = processed.replyText;
          } else if ((msgType === 'audio' || msgType === 'voice') && (msg.audio?.id || msg.voice?.id)) {
            const mediaId = msg.audio?.id || msg.voice?.id || '';
            if (!cfg.accessToken) {
              throw new Error('WHATSAPP_ACCESS_TOKEN required to download voice note media.');
            }
            const audioData = await fetchWhatsAppAudioBase64(mediaId, cfg.accessToken);
            const processed = await processAssistantCommand({
              audioBase64: audioData.base64,
              audioMimeType: audioData.mimeType,
              source: 'whatsapp',
            });
            rawSummary = processed.transcript || '[WhatsApp voice note]';
            resultReply = processed.replyText;
          } else {
            db.prepare(
              `INSERT INTO whatsapp_events (wa_message_id, from_number, message_type, raw_content, status, error, created_at)
               VALUES (?, ?, ?, ?, 'ignored', 'Unsupported WhatsApp message type.', ?)`
            ).run(waId, from, msgType, '', now);
            continue;
          }

          db.prepare(
            `INSERT INTO whatsapp_events (wa_message_id, from_number, message_type, raw_content, status, error, created_at)
             VALUES (?, ?, ?, ?, 'processed', NULL, ?)`
          ).run(waId, from, msgType, rawSummary, now);

          if (from && resultReply && cfg.configured) {
            await sendWhatsAppReply(from, resultReply);
          }
        } catch (err: unknown) {
          const message = err instanceof Error ? err.message : 'Failed to process WhatsApp message';
          db.prepare(
            `INSERT INTO whatsapp_events (wa_message_id, from_number, message_type, raw_content, status, error, created_at)
             VALUES (?, ?, ?, ?, 'failed', ?, ?)`
          ).run(waId, from, msgType, '', message, now);
        }
      }
    }
  }
}
