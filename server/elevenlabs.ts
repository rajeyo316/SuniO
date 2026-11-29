const DEFAULT_ELEVENLABS_VOICE_ID = 'P1bg08DkjqiVEzOn76yG';
const ELEVENLABS_SIGNED_URL_ENDPOINT =
  'https://api.elevenlabs.io/v1/convai/conversation/get-signed-url';

export interface ElevenLabsStatusInfo {
  configured: boolean;
  apiKeyConfigured: boolean;
  agentIdConfigured: boolean;
  voiceId: string;
  missingFields: string[];
}

export interface ElevenLabsSignedSessionResult {
  signedUrl: string;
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

export function getElevenLabsStatus(): ElevenLabsStatusInfo {
  const apiKeyConfigured = Boolean(process.env.ELEVENLABS_API_KEY?.trim());
  const agentIdConfigured = Boolean(getElevenLabsAgentId());
  const missingFields: string[] = [];

  if (!apiKeyConfigured) missingFields.push('ELEVENLABS_API_KEY');
  if (!agentIdConfigured) missingFields.push('ELEVENLABS_AGENT_ID');

  return {
    configured: apiKeyConfigured && agentIdConfigured,
    apiKeyConfigured,
    agentIdConfigured,
    voiceId: getElevenLabsVoiceId(),
    missingFields,
  };
}

export async function createElevenLabsSignedSession(): Promise<ElevenLabsSignedSessionResult> {
  const apiKey = process.env.ELEVENLABS_API_KEY?.trim();
  const agentId = getElevenLabsAgentId();
  const voiceId = getElevenLabsVoiceId();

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
  const url = new URL(ELEVENLABS_SIGNED_URL_ENDPOINT);
  url.searchParams.set('agent_id', validatedAgentId);

  let upstreamRes: Response;
  try {
    upstreamRes = await fetch(url.toString(), {
      method: 'GET',
      headers: {
        'xi-api-key': apiKey!,
        Accept: 'application/json',
      },
      signal: AbortSignal.timeout(10000),
    });
  } catch (err: unknown) {
    const isTimeout =
      err instanceof Error && (err.name === 'TimeoutError' || err.name === 'AbortError');
    throw new ElevenLabsConfigError(
      isTimeout
        ? 'ElevenLabs connection timed out. Please try again.'
        : 'Unable to reach ElevenLabs Conversational AI service.',
      424
    );
  }

  const rawUpstream = await upstreamRes.text();
  let parsedBody: Record<string, unknown> | null = null;
  if (rawUpstream.trim()) {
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
        detail = rawDetail;
      } else if (
        rawDetail &&
        typeof rawDetail === 'object' &&
        'message' in rawDetail &&
        typeof (rawDetail as { message?: unknown }).message === 'string'
      ) {
        detail = (rawDetail as { message: string }).message;
      } else if (typeof parsedBody.message === 'string') {
        detail = parsedBody.message;
      }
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

  if (!parsedBody) {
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

  return {
    signedUrl,
    voiceId,
    expiresInSeconds: 900,
  };
}
