import type {
  AppLanguage,
  ExecutedActionRecord,
  LiveTalkStatus,
} from '../types';

export function downsampleFloat32To16k(
  input: Float32Array,
  inputSampleRate: number
): Float32Array {
  const targetRate = 16000;
  if (!inputSampleRate || inputSampleRate === targetRate || inputSampleRate < targetRate) {
    return input;
  }
  const ratio = inputSampleRate / targetRate;
  const newLength = Math.max(1, Math.round(input.length / ratio));
  const result = new Float32Array(newLength);
  let offsetResult = 0;
  let offsetBuffer = 0;
  while (offsetResult < result.length) {
    const nextOffsetBuffer = Math.min(input.length, Math.round((offsetResult + 1) * ratio));
    let accum = 0;
    let count = 0;
    for (let i = offsetBuffer; i < nextOffsetBuffer; i++) {
      accum += input[i];
      count++;
    }
    result[offsetResult] = count > 0 ? accum / count : 0;
    offsetResult++;
    offsetBuffer = nextOffsetBuffer;
  }
  return result;
}

export function encodePcm16ToBase64(float32: Float32Array): string {
  const int16 = new Int16Array(float32.length);
  for (let i = 0; i < float32.length; i++) {
    const s = Math.max(-1, Math.min(1, float32[i]));
    int16[i] = s < 0 ? s * 0x8000 : s * 0x7fff;
  }
  const bytes = new Uint8Array(int16.buffer);
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

export function decodeBase64Pcm16ToFloat32(base64: string): Float32Array {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  const int16 = new Int16Array(bytes.buffer, bytes.byteOffset, Math.floor(bytes.byteLength / 2));
  const float32 = new Float32Array(int16.length);
  for (let i = 0; i < int16.length; i++) {
    float32[i] = int16[i] / 32768;
  }
  return float32;
}

function buildWsUrl(pathname: string, params: Record<string, string | number | undefined | null>): string {
  const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  const url = new URL(`${proto}//${window.location.host}${pathname}`);
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== null && String(v) !== '') {
      url.searchParams.set(k, String(v));
    }
  }
  return url.toString();
}

export interface LiveTalkCallbacks {
  onStatus: (status: LiveTalkStatus) => void;
  onInputTranscript: (delta: string) => void;
  onOutputTranscript: (delta: string) => void;
  onTurnComplete: () => void;
  onActionsCommitted: (payload: {
    conversationId: number;
    assistantMessageId: number;
    actions: ExecutedActionRecord[];
    confirmationText: string;
  }) => void;
  onAudioLevel: (level: number) => void;
  onError: (message: string) => void;
}

export class LiveTalkSessionClient {
  private ws: WebSocket | null = null;
  private inputCtx: AudioContext | null = null;
  private outputCtx: AudioContext | null = null;
  private gainNode: GainNode | null = null;
  private stream: MediaStream | null = null;
  private processor: ScriptProcessorNode | null = null;
  private sourceNode: MediaStreamAudioSourceNode | null = null;
  private activeSources = new Set<AudioBufferSourceNode>();
  private nextStartTime = 0;
  private micMuted = false;
  private voiceMuted = false;
  private assistantSpeaking = false;
  private speakingResetTimer: ReturnType<typeof setTimeout> | null = null;
  private disposed = false;
  private callbacks: LiveTalkCallbacks;

  constructor(callbacks: LiveTalkCallbacks) {
    this.callbacks = callbacks;
  }

  public async connect(opts: {
    language: AppLanguage;
    conversationId?: number | null;
    timezone?: string;
    timezoneOffsetMinutes?: number;
  }): Promise<void> {
    this.disposed = false;
    this.callbacks.onStatus('connecting');

    const stream = await navigator.mediaDevices.getUserMedia({
      audio: {
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true,
      },
    });
    if (this.disposed) {
      for (const t of stream.getTracks()) t.stop();
      return;
    }
    this.stream = stream;

    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;

    try {
      this.inputCtx = new AudioCtx({ sampleRate: 16000 });
    } catch {
      this.inputCtx = new AudioCtx();
    }
    try {
      this.outputCtx = new AudioCtx({ sampleRate: 24000 });
    } catch {
      this.outputCtx = new AudioCtx();
    }
    this.gainNode = this.outputCtx.createGain();
    this.gainNode.gain.value = this.voiceMuted ? 0 : 1;
    this.gainNode.connect(this.outputCtx.destination);
    this.nextStartTime = 0;

    const wsUrl = buildWsUrl('/ws/live-talk', {
      language: opts.language,
      conversationId: opts.conversationId ?? undefined,
      timezone:
        opts.timezone ||
        (typeof Intl !== 'undefined' ? Intl.DateTimeFormat().resolvedOptions().timeZone : 'Asia/Kolkata'),
      timezoneOffsetMinutes:
        typeof opts.timezoneOffsetMinutes === 'number'
          ? opts.timezoneOffsetMinutes
          : new Date().getTimezoneOffset(),
    });

    await new Promise<void>((resolve, reject) => {
      const ws = new WebSocket(wsUrl);
      this.ws = ws;

      ws.onopen = () => {
        this.startMicPipeline();
        resolve();
      };

      ws.onerror = () => {
        reject(new Error('Unable to open Live Talk WebSocket connection.'));
      };

      ws.onmessage = (event) => {
        if (this.disposed) return;
        try {
          const msg = JSON.parse(event.data as string) as {
            type?: string;
            status?: LiveTalkStatus;
            data?: string;
            text?: string;
            message?: string;
            conversationId?: number;
            assistantMessageId?: number;
            actions?: ExecutedActionRecord[];
            confirmationText?: string;
          };

          if (msg.type === 'status' && msg.status) {
            this.callbacks.onStatus(this.micMuted && msg.status === 'listening' ? 'muted' : msg.status);
          } else if (msg.type === 'audio' && msg.data) {
            this.enqueueAudioChunk(msg.data);
          } else if (msg.type === 'interrupted') {
            this.stopAllPlayback();
            this.callbacks.onStatus(this.micMuted ? 'muted' : 'listening');
          } else if (msg.type === 'input_transcript' && msg.text) {
            this.callbacks.onInputTranscript(msg.text);
          } else if (msg.type === 'output_transcript' && msg.text) {
            this.callbacks.onOutputTranscript(msg.text);
          } else if (msg.type === 'turn_complete') {
            this.callbacks.onTurnComplete();
          } else if (msg.type === 'actions_committed' && msg.actions) {
            this.callbacks.onActionsCommitted({
              conversationId: Number(msg.conversationId || 0),
              assistantMessageId: Number(msg.assistantMessageId || 0),
              actions: msg.actions,
              confirmationText: msg.confirmationText || '',
            });
          } else if (msg.type === 'error' && msg.message) {
            this.callbacks.onError(msg.message);
          }
        } catch {
          // ignore malformed messages
        }
      };

      ws.onclose = () => {
        if (!this.disposed) {
          this.stopAllPlayback();
          this.callbacks.onStatus('disconnected');
        }
      };
    });
  }

  private startMicPipeline(): void {
    if (!this.inputCtx || !this.stream) return;
    if (this.inputCtx.state === 'suspended') {
      void this.inputCtx.resume().catch(() => {});
    }
    this.sourceNode = this.inputCtx.createMediaStreamSource(this.stream);
    this.processor = this.inputCtx.createScriptProcessor(4096, 1, 1);

    // Connect through muted gain so browser audio graph keeps firing without echoing mic
    const silentGain = this.inputCtx.createGain();
    silentGain.gain.value = 0;

    this.processor.onaudioprocess = (e) => {
      if (this.disposed || !this.ws || this.ws.readyState !== WebSocket.OPEN) return;
      if (this.micMuted) {
        this.callbacks.onAudioLevel(0);
        return;
      }

      const input = e.inputBuffer.getChannelData(0);
      let sumSq = 0;
      for (let i = 0; i < input.length; i++) {
        sumSq += input[i] * input[i];
      }
      const rms = Math.sqrt(sumSq / input.length);
      this.callbacks.onAudioLevel(Math.min(1, rms * 5));

      // Local barge-in: if user speaks clearly while assistant audio is playing, stop queued playback immediately
      if (this.assistantSpeaking && rms > 0.045) {
        this.stopAllPlayback();
      }

      const pcm16k = downsampleFloat32To16k(input, this.inputCtx?.sampleRate || 16000);
      const base64Pcm = encodePcm16ToBase64(pcm16k);
      this.ws.send(JSON.stringify({ type: 'audio', data: base64Pcm }));
    };

    this.sourceNode.connect(this.processor);
    this.processor.connect(silentGain);
    silentGain.connect(this.inputCtx.destination);
  }

  private enqueueAudioChunk(base64Pcm: string): void {
    if (!this.outputCtx || !this.gainNode || this.disposed) return;
    if (this.outputCtx.state === 'suspended') {
      void this.outputCtx.resume().catch(() => {});
    }

    const samples = decodeBase64Pcm16ToFloat32(base64Pcm);
    if (samples.length === 0) return;

    const audioBuffer = this.outputCtx.createBuffer(1, samples.length, 24000);
    audioBuffer.copyToChannel(new Float32Array(samples), 0);

    const source = this.outputCtx.createBufferSource();
    source.buffer = audioBuffer;
    source.connect(this.gainNode);

    const now = this.outputCtx.currentTime;
    const startAt = Math.max(now, this.nextStartTime);
    this.nextStartTime = startAt + audioBuffer.duration;
    this.activeSources.add(source);

    this.assistantSpeaking = true;
    this.callbacks.onStatus('speaking');
    if (this.speakingResetTimer) clearTimeout(this.speakingResetTimer);

    source.onended = () => {
      this.activeSources.delete(source);
      if (this.activeSources.size === 0 && !this.disposed) {
        this.speakingResetTimer = setTimeout(() => {
          if (this.activeSources.size === 0 && !this.disposed) {
            this.assistantSpeaking = false;
            this.callbacks.onStatus(this.micMuted ? 'muted' : 'listening');
          }
        }, 120);
      }
    };

    source.start(startAt);
  }

  private stopAllPlayback(): void {
    if (this.speakingResetTimer) {
      clearTimeout(this.speakingResetTimer);
      this.speakingResetTimer = null;
    }
    for (const src of this.activeSources) {
      try {
        src.stop();
      } catch {
        // already ended
      }
    }
    this.activeSources.clear();
    if (this.outputCtx) {
      this.nextStartTime = this.outputCtx.currentTime;
    } else {
      this.nextStartTime = 0;
    }
    this.assistantSpeaking = false;
  }

  public setMicMuted(muted: boolean): void {
    this.micMuted = muted;
    if (!this.assistantSpeaking && this.ws?.readyState === WebSocket.OPEN) {
      this.callbacks.onStatus(muted ? 'muted' : 'listening');
    }
    if (muted && this.ws?.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify({ type: 'audio_stream_end' }));
    }
  }

  public setVoiceMuted(muted: boolean): void {
    this.voiceMuted = muted;
    if (this.gainNode && this.outputCtx) {
      this.gainNode.gain.setValueAtTime(muted ? 0 : 1, this.outputCtx.currentTime);
    }
  }

  public sendText(text: string): boolean {
    const clean = text.trim();
    if (!clean || !this.ws || this.ws.readyState !== WebSocket.OPEN) return false;
    this.stopAllPlayback();
    this.ws.send(JSON.stringify({ type: 'text_input', text: clean }));
    return true;
  }

  public disconnect(): void {
    this.disposed = true;
    this.stopAllPlayback();

    if (this.processor) {
      this.processor.onaudioprocess = null;
      try {
        this.processor.disconnect();
      } catch {
        // ignore
      }
      this.processor = null;
    }
    if (this.sourceNode) {
      try {
        this.sourceNode.disconnect();
      } catch {
        // ignore
      }
      this.sourceNode = null;
    }
    if (this.stream) {
      for (const t of this.stream.getTracks()) t.stop();
      this.stream = null;
    }
    if (this.inputCtx) {
      void this.inputCtx.close().catch(() => {});
      this.inputCtx = null;
    }
    if (this.outputCtx) {
      void this.outputCtx.close().catch(() => {});
      this.outputCtx = null;
    }
    if (this.ws) {
      try {
        this.ws.close();
      } catch {
        // ignore
      }
      this.ws = null;
    }
    this.callbacks.onAudioLevel(0);
    this.callbacks.onStatus('disconnected');
  }
}

export class LiveTranscribeFallbackClient {
  private ws: WebSocket | null = null;
  private ctx: AudioContext | null = null;
  private sourceNode: MediaStreamAudioSourceNode | null = null;
  private processor: ScriptProcessorNode | null = null;
  private disposed = false;

  public start(opts: {
    stream: MediaStream;
    language: AppLanguage;
    onTranscript: (text: string, isFullTranscript?: boolean) => void;
    onError?: (err: string) => void;
  }): void {
    this.disposed = false;
    const url = buildWsUrl('/ws/transcribe', { language: opts.language });
    const ws = new WebSocket(url);
    this.ws = ws;
    let committed = '';
    let currentInterim = '';

    ws.onmessage = (ev) => {
      if (this.disposed) return;
      try {
        const msg = JSON.parse(ev.data as string) as {
          type?: string;
          text?: string;
          interim?: boolean;
          isFinal?: boolean;
          message?: string;
        };
        if (msg.type === 'transcript' && msg.text) {
          if (msg.interim && !msg.isFinal) {
            currentInterim = msg.text.trim();
          } else {
            committed = `${committed} ${msg.text}`.replace(/\s+/g, ' ').trim();
            currentInterim = '';
          }
          const combined = [committed, currentInterim].filter(Boolean).join(' ').trim();
          opts.onTranscript(combined, true);
        } else if (msg.type === 'error' && msg.message && opts.onError) {
          opts.onError(msg.message);
        }
      } catch {
        // ignore
      }
    };

    const cleanupNodes = () => {
      if (this.processor) {
        this.processor.onaudioprocess = null;
        try {
          this.processor.disconnect();
        } catch {
          // ignore
        }
        this.processor = null;
      }
      if (this.sourceNode) {
        try {
          this.sourceNode.disconnect();
        } catch {
          // ignore
        }
        this.sourceNode = null;
      }
      if (this.ctx) {
        void this.ctx.close().catch(() => {});
        this.ctx = null;
      }
    };

    ws.onerror = () => {
      if (this.disposed) return;
      cleanupNodes();
      if (opts.onError) {
        opts.onError('Live cloud captions unavailable. Your voice is still being recorded.');
      }
    };

    ws.onclose = () => {
      if (this.disposed) return;
      cleanupNodes();
    };

    ws.onopen = () => {
      if (this.disposed) return;
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      if (!AudioCtx) return;

      try {
        this.ctx = new AudioCtx({ sampleRate: 16000 });
      } catch {
        this.ctx = new AudioCtx();
      }
      if (this.ctx.state === 'suspended') {
        void this.ctx.resume().catch(() => {});
      }
      this.sourceNode = this.ctx.createMediaStreamSource(opts.stream);
      this.processor = this.ctx.createScriptProcessor(4096, 1, 1);
      const silentGain = this.ctx.createGain();
      silentGain.gain.value = 0;

      this.processor.onaudioprocess = (e) => {
        if (this.disposed || ws.readyState !== WebSocket.OPEN) return;
        const input = e.inputBuffer.getChannelData(0);
        const pcm16k = downsampleFloat32To16k(input, this.ctx?.sampleRate || 16000);
        ws.send(JSON.stringify({ type: 'audio', data: encodePcm16ToBase64(pcm16k) }));
      };

      this.sourceNode.connect(this.processor);
      this.processor.connect(silentGain);
      silentGain.connect(this.ctx.destination);
    };
  }

  public stop(): void {
    this.disposed = true;
    if (this.processor) {
      this.processor.onaudioprocess = null;
      try {
        this.processor.disconnect();
      } catch {
        // ignore
      }
      this.processor = null;
    }
    if (this.sourceNode) {
      try {
        this.sourceNode.disconnect();
      } catch {
        // ignore
      }
      this.sourceNode = null;
    }
    if (this.ctx) {
      void this.ctx.close().catch(() => {});
      this.ctx = null;
    }
    if (this.ws) {
      try {
        this.ws.close();
      } catch {
        // ignore
      }
      this.ws = null;
    }
  }
}
