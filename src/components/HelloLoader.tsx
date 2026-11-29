import { useEffect, useState } from 'react';
import { AnimatePresence, motion, useReducedMotion } from 'motion/react';

interface GreetingEntry {
  text: string;
  lang: string;
  label: string;
}

const GREETINGS: GreetingEntry[] = [
  { text: 'नमस्ते', lang: 'hi', label: 'Hindi' },
  { text: 'Hello', lang: 'en', label: 'English' },
  { text: 'নমস্কার', lang: 'bn', label: 'Bengali' },
  { text: 'ನಮಸ್ಕಾರ', lang: 'kn', label: 'Kannada' },
  { text: 'నమస్కారం', lang: 'te', label: 'Telugu' },
];

const LOGO_HOLD_MS = 1150;
const GREETING_STEP_MS = 560;
const FINAL_HOLD_MS = 620;
const REDUCED_HOLD_MS = 450;
const EASE_EXPO: [number, number, number, number] = [0.22, 1, 0.36, 1];

interface HelloLoaderProps {
  onComplete: () => void;
}

export function HelloLoader({ onComplete }: HelloLoaderProps) {
  const reducedMotion = useReducedMotion();
  const [phase, setPhase] = useState<'logo' | 'greetings'>('logo');
  const [index, setIndex] = useState(0);
  const [exiting, setExiting] = useState(false);

  useEffect(() => {
    if (reducedMotion) {
      if (phase === 'logo') {
        const nextTimer = window.setTimeout(() => {
          setPhase('greetings');
        }, REDUCED_HOLD_MS);
        return () => window.clearTimeout(nextTimer);
      }
      const doneTimer = window.setTimeout(() => {
        setExiting(true);
      }, REDUCED_HOLD_MS);
      return () => window.clearTimeout(doneTimer);
    }

    if (phase === 'logo') {
      const logoTimer = window.setTimeout(() => {
        setPhase('greetings');
      }, LOGO_HOLD_MS);
      return () => window.clearTimeout(logoTimer);
    }

    if (index < GREETINGS.length - 1) {
      const stepTimer = window.setTimeout(() => {
        setIndex((prev) => prev + 1);
      }, GREETING_STEP_MS);
      return () => window.clearTimeout(stepTimer);
    }

    const exitTimer = window.setTimeout(() => {
      setExiting(true);
    }, FINAL_HOLD_MS);
    return () => window.clearTimeout(exitTimer);
  }, [index, phase, reducedMotion]);

  const current = GREETINGS[index];

  return (
    <AnimatePresence onExitComplete={onComplete}>
      {!exiting && (
        <motion.div
          key="sunio-hello-loader"
          role="status"
          aria-live="polite"
          aria-label={phase === 'logo' ? 'Sunio' : `${current.text} — Sunio`}
          initial={{ opacity: 1, y: 0 }}
          exit={
            reducedMotion
              ? { opacity: 0, transition: { duration: 0.25, ease: 'easeOut' } }
              : {
                  opacity: 0,
                  y: '-4%',
                  filter: 'blur(8px)',
                  transition: { duration: 0.56, ease: EASE_EXPO },
                }
          }
          className="fixed inset-0 z-[200] flex flex-col items-center justify-center overflow-hidden bg-[#000000] select-none"
        >
          {/* Bright-to-soft atmospheric blue-violet radial lighting */}
          <motion.div
            aria-hidden="true"
            className="pointer-events-none absolute inset-0"
            initial={
              reducedMotion
                ? { opacity: 0.55, scale: 1 }
                : { opacity: 1, scale: 1.06 }
            }
            animate={
              reducedMotion
                ? { opacity: 0.55, scale: 1 }
                : { opacity: 0.42, scale: 1 }
            }
            transition={{
              duration: reducedMotion ? 0.1 : 1.05,
              ease: EASE_EXPO,
            }}
            style={{
              background:
                'radial-gradient(66% 52% at 50% 45%, rgba(58, 124, 255, 0.44) 0%, rgba(102, 86, 248, 0.24) 40%, rgba(0, 0, 0, 0) 76%)',
            }}
          />

          {/* Centered stage: Sunio logo first, then multilingual greeting transitions */}
          <div className="relative z-10 flex min-h-[140px] items-center justify-center px-6 text-center">
            <AnimatePresence mode="wait">
              {phase === 'logo' ? (
                <motion.div
                  key="sunio-loader-logo"
                  initial={
                    reducedMotion
                      ? { opacity: 0 }
                      : {
                          opacity: 0,
                          y: 14,
                          scale: 0.95,
                          filter: 'blur(6px)',
                        }
                  }
                  animate={
                    reducedMotion
                      ? { opacity: 1 }
                      : {
                          opacity: 1,
                          y: 0,
                          scale: 1,
                          filter: 'blur(0px)',
                        }
                  }
                  exit={
                    reducedMotion
                      ? { opacity: 0 }
                      : {
                          opacity: 0,
                          y: -14,
                          scale: 1.02,
                          filter: 'blur(6px)',
                        }
                  }
                  transition={{
                    duration: reducedMotion ? 0.2 : 0.42,
                    ease: EASE_EXPO,
                  }}
                  className="flex flex-col items-center justify-center gap-3 text-center"
                >
                  <img
                    src="/assets/aistudio/Sunio_loader_logo_transparent.png"
                    alt="Sunio"
                    width={220}
                    height={64}
                    decoding="async"
                    className="h-12 sm:h-14 w-auto max-w-[240px] object-contain"
                  />
                  <span className="text-[12px] sm:text-[13px] tracking-[0.04em] text-white/70">
                    Say It. Sunio Reminds You When It Matters.
                  </span>
                </motion.div>
              ) : (
                <motion.span
                  key={current.text}
                  lang={current.lang}
                  initial={
                    reducedMotion
                      ? { opacity: 0 }
                      : {
                          opacity: 0,
                          y: 16,
                          scale: 0.97,
                          filter: 'blur(7px)',
                        }
                  }
                  animate={
                    reducedMotion
                      ? { opacity: 1 }
                      : {
                          opacity: 1,
                          y: 0,
                          scale: 1,
                          filter: 'blur(0px)',
                        }
                  }
                  exit={
                    reducedMotion
                      ? { opacity: 0 }
                      : {
                          opacity: 0,
                          y: -14,
                          scale: 1.02,
                          filter: 'blur(6px)',
                        }
                  }
                  transition={{
                    duration: reducedMotion ? 0.18 : 0.34,
                    ease: EASE_EXPO,
                  }}
                  className="font-multilingual-hello block text-[clamp(2.5rem,6.5vw,4.6rem)] font-medium leading-[1.2] tracking-[-0.02em] text-white"
                >
                  {current.text}
                </motion.span>
              )}
            </AnimatePresence>
          </div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
