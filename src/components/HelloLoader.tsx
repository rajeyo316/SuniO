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
          className="fixed inset-0 z-[200] flex flex-col items-center justify-center overflow-hidden bg-[#000000] select-none"
        >
          {/* Subtle atmospheric blue-violet radial lighting */}
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-0"
            style={{
              background:
                'radial-gradient(62% 48% at 50% 45%, rgba(47, 107, 255, 0.14) 0%, rgba(90, 76, 245, 0.08) 42%, rgba(0, 0, 0, 0) 76%)',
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

          {/* Official Sunio primary logo with slogan */}
          <motion.div
            initial={{ opacity: 0, y: 6 }}
            animate={{ opacity: 0.92, y: 0 }}
            transition={{ duration: reducedMotion ? 0.15 : 0.55, delay: 0.08, ease: EASE_EXPO }}
            className="pointer-events-none absolute bottom-8 left-1/2 -translate-x-1/2 flex flex-col items-center justify-center gap-1.5 px-4 text-center"
          >
            <img
              src="/assets/aistudio/Sunio_primary_logo_png_28a1fbe9.png?v=2"
              alt="Sunio"
              width={160}
              height={45}
              decoding="async"
              className="h-9 sm:h-10 w-auto max-w-[200px] object-contain"
            />
            <span className="text-[11.5px] sm:text-[12px] tracking-[0.04em] text-white/60">
              Say It. Sunio Reminds You When It Matters.
            </span>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
