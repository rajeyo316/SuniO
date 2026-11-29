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

const GREETING_STEP_MS = 560;
const FINAL_HOLD_MS = 620;
const REDUCED_HOLD_MS = 450;
const EASE_EXPO: [number, number, number, number] = [0.22, 1, 0.36, 1];

interface HelloLoaderProps {
  onComplete: () => void;
}

export function HelloLoader({ onComplete }: HelloLoaderProps) {
  const reducedMotion = useReducedMotion();
  const [index, setIndex] = useState(0);
  const [exiting, setExiting] = useState(false);

  useEffect(() => {
    if (reducedMotion) {
      const doneTimer = window.setTimeout(() => {
        setExiting(true);
      }, REDUCED_HOLD_MS);
      return () => window.clearTimeout(doneTimer);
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
  }, [index, reducedMotion]);

  const current = GREETINGS[index];

  return (
    <AnimatePresence onExitComplete={onComplete}>
      {!exiting && (
        <motion.div
          key="sunio-hello-loader"
          role="status"
          aria-live="polite"
          aria-label={`${current.text} — SuniO`}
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
          className="fixed inset-0 z-[200] flex flex-col items-center justify-center overflow-hidden bg-[#020205] select-none"
        >
          {/* Subtle atmospheric blue-violet radial lighting */}
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-0"
            style={{
              background:
                'radial-gradient(62% 48% at 50% 45%, rgba(47, 107, 255, 0.14) 0%, rgba(90, 76, 245, 0.08) 42%, rgba(2, 2, 5, 0) 76%)',
            }}
          />

          {/* Centered multilingual greeting stage */}
          <div className="relative z-10 flex min-h-[120px] items-center justify-center px-6 text-center">
            <AnimatePresence mode="wait">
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
            </AnimatePresence>
          </div>

          {/* Subtle SuniO wordmark */}
          <motion.div
            initial={{ opacity: 0, y: 6 }}
            animate={{ opacity: 0.72, y: 0 }}
            transition={{ duration: reducedMotion ? 0.15 : 0.55, delay: 0.08, ease: EASE_EXPO }}
            className="pointer-events-none absolute bottom-10 left-1/2 -translate-x-1/2 flex items-center gap-2.5"
          >
            <svg
              width="18"
              height="18"
              viewBox="0 0 32 32"
              fill="none"
              xmlns="http://www.w3.org/2000/svg"
              aria-hidden="true"
            >
              <defs>
                <linearGradient
                  id="helloLoaderMarkGrad"
                  x1="4"
                  y1="3"
                  x2="28"
                  y2="29"
                  gradientUnits="userSpaceOnUse"
                >
                  <stop offset="0%" stopColor="#2F6BFF" />
                  <stop offset="100%" stopColor="#5A4CF5" />
                </linearGradient>
              </defs>
              <circle
                cx="16"
                cy="16"
                r="13.5"
                stroke="url(#helloLoaderMarkGrad)"
                strokeWidth="1.5"
                strokeOpacity="0.9"
              />
              <circle
                cx="16"
                cy="16"
                r="6.2"
                stroke="#FFFFFF"
                strokeWidth="1.35"
                strokeOpacity="0.85"
              />
            </svg>
            <span className="font-display text-[17px] tracking-[-0.02em] text-white/85 leading-none">
              SuniO
            </span>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
