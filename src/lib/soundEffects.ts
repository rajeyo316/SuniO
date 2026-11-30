export const BUBBLE_POP_SOUND_URL = '/assets/aistudio/AI_bubble_pop_sound_aa7b1067.mp3';

let sharedAudioCtx: AudioContext | null = null;
let cachedBuffer: AudioBuffer | null = null;
let loadPromise: Promise<AudioBuffer | null> | null = null;
let activePlayPromise: Promise<void> | null = null;
let lastPlayAt = 0;

function getAudioContext(): AudioContext | null {
  if (typeof window === 'undefined') return null;
  const Ctx =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!Ctx) return null;
  if (!sharedAudioCtx) {
    try {
      sharedAudioCtx = new Ctx();
    } catch {
      return null;
    }
  }
  return sharedAudioCtx;
}

export function unlockAudioContext(): void {
  const ctx = getAudioContext();
  if (ctx && ctx.state === 'suspended') {
    void ctx.resume().catch(() => {});
  }
}

async function ensureBubblePopBuffer(): Promise<AudioBuffer | null> {
  if (cachedBuffer) return cachedBuffer;
  if (loadPromise) return loadPromise;

  const ctx = getAudioContext();
  if (!ctx || typeof fetch === 'undefined') return null;

  loadPromise = (async () => {
    try {
      const res = await fetch(BUBBLE_POP_SOUND_URL, { cache: 'force-cache' });
      if (!res.ok) return null;
      const arr = await res.arrayBuffer();
      const decoded = await ctx.decodeAudioData(arr.slice(0));
      cachedBuffer = decoded;
      return decoded;
    } catch {
      return null;
    }
  })();

  return loadPromise;
}

// Warm the exact asset buffer in the background so the first user tap plays instantaneously
if (typeof window !== 'undefined') {
  void ensureBubblePopBuffer();
}

/**
 * Plays the exact AI bubble pop sound (/assets/aistudio/AI_bubble_pop_sound_aa7b1067.mp3)
 * once and resolves cleanly once playback finishes (or after a bounded safety timeout)
 * so microphone capture starts immediately afterward without capturing the sound itself.
 */
export async function playBubblePopSoundOnce(): Promise<void> {
  if (typeof window === 'undefined') return;

  const now = Date.now();
  // Guard against rapid duplicate taps while a pop is already playing or just played
  if (activePlayPromise) {
    return activePlayPromise;
  }
  if (now - lastPlayAt < 180) {
    return;
  }
  lastPlayAt = now;

  activePlayPromise = (async () => {
    try {
      const ctx = getAudioContext();
      const buffer = await Promise.race([
        ensureBubblePopBuffer(),
        new Promise<null>((resolve) => setTimeout(() => resolve(null), 220)),
      ]);

      if (ctx && buffer) {
        if (ctx.state === 'suspended') {
          await ctx.resume().catch(() => {});
        }
        if (ctx.state === 'running') {
          await new Promise<void>((resolve) => {
            let settled = false;
            const finish = () => {
              if (!settled) {
                settled = true;
                resolve();
              }
            };
            const timeoutMs = Math.min(800, Math.max(220, Math.ceil(buffer.duration * 1000) + 45));
            const timer = setTimeout(finish, timeoutMs);
            try {
              const source = ctx.createBufferSource();
              source.buffer = buffer;
              source.connect(ctx.destination);
              source.onended = () => {
                clearTimeout(timer);
                // Short acoustic decay tail guard before microphone hardware opens
                setTimeout(finish, 35);
              };
              source.start(0);
            } catch {
              clearTimeout(timer);
              finish();
            }
          });
          return;
        }
      }

      // Fallback to native HTMLAudioElement playback using the exact uploaded asset
      await new Promise<void>((resolve) => {
        let settled = false;
        const finish = () => {
          if (!settled) {
            settled = true;
            resolve();
          }
        };
        const timer = setTimeout(finish, 750);
        try {
          const audio = new Audio(BUBBLE_POP_SOUND_URL);
          audio.preload = 'auto';
          audio.onended = () => {
            clearTimeout(timer);
            setTimeout(finish, 35);
          };
          audio.onerror = () => {
            clearTimeout(timer);
            finish();
          };
          const playAttempt = audio.play();
          if (playAttempt && typeof playAttempt.catch === 'function') {
            playAttempt.catch(() => {
              clearTimeout(timer);
              finish();
            });
          }
        } catch {
          clearTimeout(timer);
          finish();
        }
      });
    } catch {
      // Never block voice start if browser autoplay policies reject sound playback
    }
  })().finally(() => {
    activePlayPromise = null;
  });

  return activePlayPromise;
}
