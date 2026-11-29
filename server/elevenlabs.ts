const DEFAULT_ELEVENLABS_VOICE_ID = 'P1bg08DkjqiVEzOn76yG';
const ELEVENLABS_SIGNED_URL_ENDPOINT =
  'https://api.elevenlabs.io/v1/convai/conversation/get-signed-url';
const ELEVENLABS_CONVERSATION_TOKEN_ENDPOINT =
  'https://api.elevenlabs.io/v1/convai/conversation/token';

export interface ElevenLabsStatusInfo {
  configured: boolean;
  apiKeyConfigured: boolean;
  agentIdConfigured: boolean;
  voiceIdConfigured: boolean;
  voiceId: string;
  missingFields: string[];
}

export interface ElevenLabsSignedSessionResult {
  signedUrl: string;
  conversationToken?: string;
  voiceId: string;
  expiresInSeconds: number;
}

export class ElevenLabsConfigError extends Error {
  public readonly statusCode: number;
  public readonly missingFields: string[];

  constructor(message: string, statusCode = 400, missingFields: string[] = []) {
    super(message);
    this.name = 'ElevenLabsConfigError';
    this.statusCode = statusCode;
    this.missingFields = missingFields;
  }
}

export function getElevenLabsVoiceId(): string {
  return process.env.ELEVENLABS_VOICE_ID?.trim() || DEFAULT_ELEVENLABS_VOICE_ID;
}

function getValidatedElevenLabsVoiceId(): string {
  const rawVoiceId = process.env.ELEVENLABS_VOICE_ID?.trim();
  if (!rawVoiceId) {
    return DEFAULT_ELEVENLABS_VOICE_ID;
  }
  if (!/^[a-zA-Z0-9_-]{4,128}$/.test(rawVoiceId)) {
    throw new ElevenLabsConfigError(
      'Invalid ELEVENLABS_VOICE_ID format. Verify ELEVENLABS_VOICE_ID in Settings > Secrets.',
      400,
      ['ELEVENLABS_VOICE_ID']
    );
  }
  return rawVoiceId;
}

export function getElevenLabsAgentId(): string | null {
  const agentId = process.env.ELEVENLABS_AGENT_ID?.trim();
  return agentId ? agentId : null;
}

function getValidatedElevenLabsAgentId(): string {
  const agentId = getElevenLabsAgentId();
  if (!agentId) {
    throw new ElevenLabsConfigError(
      'Missing ElevenLabs server configuration: ELEVENLABS_AGENT_ID. Add it in Settings > Secrets.',
      400,
      ['ELEVENLABS_AGENT_ID']
    );
  }
  if (!/^[a-zA-Z0-9_-]{4,128}$/.test(agentId)) {
    throw new ElevenLabsConfigError(
      'Invalid ELEVENLABS_AGENT_ID format. Verify your ElevenLabs Agent ID in Settings > Secrets.',
      400,
      ['ELEVENLABS_AGENT_ID']
    );
  }
  return agentId;
}

function sanitizeUpstreamDetail(rawDetail: string): string {
  const trimmed = rawDetail.trim();
  if (!trimmed) return '';
  if (
    /<!doctype\s+html|<html[\s>]|<head[\s>]|<body[\s>]/i.test(trimmed)
  ) {
    return '';
  }
  return trimmed.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 300);
}

export function getElevenLabsStatus(): ElevenLabsStatusInfo {
  const apiKeyConfigured = Boolean(process.env.ELEVENLABS_API_KEY?.trim());
  const agentIdConfigured = Boolean(getElevenLabsAgentId());
  const voiceIdConfigured = Boolean(process.env.ELEVENLABS_VOICE_ID?.trim());
  const missingFields: string[] = [];

  if (!apiKeyConfigured) missingFields.push('ELEVENLABS_API_KEY');
  if (!agentIdConfigured) missingFields.push('ELEVENLABS_AGENT_ID');

  return {
    configured: apiKeyConfigured && agentIdConfigured,
    apiKeyConfigured,
    agentIdConfigured,
    voiceIdConfigured,
    voiceId: getElevenLabsVoiceId(),
    missingFields,
  };
}

async function tryFetchConversationToken(
  apiKey: string,
  agentId: string
): Promise<string | undefined> {
  try {
    const tokenUrl = new URL(ELEVENLABS_CONVERSATION_TOKEN_ENDPOINT);
    tokenUrl.searchParams.set('agent_id', agentId);
    const res = await fetch(tokenUrl.toString(), {
      method: 'GET',
      headers: {
        'xi-api-key': apiKey,
        Accept: 'application/json',
      },
      signal: AbortSignal.timeout(8000),
    });
    if (!res.ok) return undefined;
    const ct = (res.headers.get('content-type') || '').toLowerCase();
    if (ct.includes('text/html')) return undefined;
    const raw = await res.text();
    if (!raw.trim() || /<!doctype\s+html|<html[\s>]/i.test(raw)) return undefined;
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    const token = typeof parsed.token === 'string' ? parsed.token.trim() : '';
    return token || undefined;
  } catch {
    return undefined;
  }
}

export async function createElevenLabsSignedSession(): Promise<ElevenLabsSignedSessionResult> {
  const apiKey = process.env.ELEVENLABS_API_KEY?.trim();
  const agentId = getElevenLabsAgentId();

  const missing: string[] = [];
  if (!apiKey) missing.push('ELEVENLABS_API_KEY');
  if (!agentId) missing.push('ELEVENLABS_AGENT_ID');

  if (missing.length > 0) {
    throw new ElevenLabsConfigError(
      `Missing ElevenLabs server configuration: ${missing.join(', ')}. Add ${
        missing.length === 1 ? 'it' : 'them'
      } in Settings > Secrets.`,
      400,
      missing
    );
  }

  const validatedAgentId = getValidatedElevenLabsAgentId();
  const voiceId = getValidatedElevenLabsVoiceId();

  const url = new URL(ELEVENLABS_SIGNED_URL_ENDPOINT);
  url.searchParams.set('agent_id', validatedAgentId);

  const [signedUrlOutcome, tokenOutcome] = await Promise.allSettled([
    fetch(url.toString(), {
      method: 'GET',
      headers: {
        'xi-api-key': apiKey!,
        Accept: 'application/json',
      },
      signal: AbortSignal.timeout(10000),
    }),
    tryFetchConversationToken(apiKey!, validatedAgentId),
  ]);

  if (signedUrlOutcome.status === 'rejected') {
    const err = signedUrlOutcome.reason;
    const isTimeout =
      err instanceof Error && (err.name === 'TimeoutError' || err.name === 'AbortError');
    throw new ElevenLabsConfigError(
      isTimeout
        ? 'ElevenLabs connection timed out. Please try again.'
        : 'Unable to reach ElevenLabs Conversational AI service.',
      424
    );
  }

  const upstreamRes = signedUrlOutcome.value;
  const contentType = (upstreamRes.headers.get('content-type') || '').toLowerCase();
  const rawUpstream = await upstreamRes.text();
  const upstreamReturnedHtml =
    contentType.includes('text/html') || /<!doctype\s+html|<html[\s>]/i.test(rawUpstream);

  let parsedBody: Record<string, unknown> | null = null;
  if (rawUpstream.trim() && !upstreamReturnedHtml) {
    try {
      parsedBody = JSON.parse(rawUpstream) as Record<string, unknown>;
    } catch {
      parsedBody = null;
    }
  }

  if (!upstreamRes.ok) {
    let detail = '';
    if (parsedBody) {
      const rawDetail = parsedBody.detail;
      if (typeof rawDetail === 'string') {
        detail = sanitizeUpstreamDetail(rawDetail);
      } else if (
        rawDetail &&
        typeof rawDetail === 'object' &&
        'message' in rawDetail &&
        typeof (rawDetail as { message?: unknown }).message === 'string'
      ) {
        detail = sanitizeUpstreamDetail((rawDetail as { message: string }).message);
      } else if (typeof parsedBody.message === 'string') {
        detail = sanitizeUpstreamDetail(parsedBody.message);
      }
    }

    if (upstreamReturnedHtml) {
      throw new ElevenLabsConfigError(
        `ElevenLabs service returned an unexpected error page (${upstreamRes.status}). Please try again.`,
        424
      );
    }

    if (upstreamRes.status === 401 || upstreamRes.status === 403) {
      if (/convai_write|missing_permissions|permission/i.test(detail)) {
        throw new ElevenLabsConfigError(
          'Your ELEVENLABS_API_KEY is missing the "convai_write" (Conversational AI -> Write) permission. In your ElevenLabs dashboard under API Keys, enable Conversational AI (Write) or create an Unrestricted key, then update ELEVENLABS_API_KEY in Settings > Secrets.',
          424
        );
      }
      throw new ElevenLabsConfigError(
        detail ||
          'ElevenLabs rejected the API key. Check ELEVENLABS_API_KEY in Settings > Secrets.',
        424
      );
    }
    if (upstreamRes.status === 404) {
      throw new ElevenLabsConfigError(
        detail ||
          'ElevenLabs Agent ID was not found. Check ELEVENLABS_AGENT_ID in Settings > Secrets.',
        404
      );
    }
    if (upstreamRes.status === 429) {
      throw new ElevenLabsConfigError(
        detail || 'ElevenLabs rate limit or quota exceeded. Please try again shortly.',
        429
      );
    }

    throw new ElevenLabsConfigError(
      detail || `ElevenLabs returned an error (${upstreamRes.status}).`,
      424
    );
  }

  if (upstreamReturnedHtml || !parsedBody) {
    throw new ElevenLabsConfigError(
      'ElevenLabs returned an unexpected non-JSON response while starting the session.',
      424
    );
  }

  const signedUrl =
    typeof parsedBody.signed_url === 'string' ? parsedBody.signed_url.trim() : '';

  if (!signedUrl || (!signedUrl.startsWith('wss://') && !signedUrl.startsWith('https://'))) {
    throw new ElevenLabsConfigError(
      'ElevenLabs returned an invalid conversation session URL.',
      424
    );
  }

  const conversationToken =
    tokenOutcome.status === 'fulfilled' ? tokenOutcome.value : undefined;

  return {
    signedUrl,
    ...(conversationToken ? { conversationToken } : {}),
    voiceId,
    expiresInSeconds: 900,
  };
}
