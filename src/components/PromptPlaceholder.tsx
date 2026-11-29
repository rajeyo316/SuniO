import { useEffect, useState } from 'react';
import ShinyText from './ShinyText';

const FIXED_PLACEHOLDER = 'Ask, calculate or speak in your own language...';
const FEATURE_PLACEHOLDERS = [
  'Aaj canteen mein 120 rupaye kharch hue...',
  'Remind me tomorrow at 10 AM to submit my assignment...',
  'Add 1 kilo aloo aur 2 packet milk grocery mein...',
  '120 plus 50 minus 20...',
  'Raj ko 500 udhaar diye...',
  'Save this idea: weekend trip to Hampi...',
] as const;

const FIXED_HOLD_MS = 3000;
const FEATURE_HOLD_MS = 2500;
const TYPEWRITER_CHAR_MS = 65;
const FADE_OUT_MS = 500;
const NEXT_LINE_GAP_MS = 120;

interface PromptPlaceholderProps {
  visible: boolean;
  rotating: boolean;
}

export function PromptPlaceholder({ visible, rotating }: PromptPlaceholderProps) {
  const [step, setStep] = useState(0);
  const [displayedText, setDisplayedText] = useState(FIXED_PLACEHOLDER);
  const [fadingOut, setFadingOut] = useState(false);

  useEffect(() => {
    if (!visible || !rotating) {
      setStep(0);
      setDisplayedText(FIXED_PLACEHOLDER);
      setFadingOut(false);
      return undefined;
    }

    let cancelled = false;
    let holdTimer: number | undefined;
    let fadeTimer: number | undefined;
    let gapTimer: number | undefined;
    let typeTimer: number | undefined;

    if (step === 0) {
      setFadingOut(false);
      setDisplayedText(FIXED_PLACEHOLDER);
      holdTimer = window.setTimeout(() => {
        if (cancelled) return;
        setFadingOut(true);
        fadeTimer = window.setTimeout(() => {
          if (cancelled) return;
          setDisplayedText('');
          gapTimer = window.setTimeout(() => {
            if (cancelled) return;
            setFadingOut(false);
            setStep(1);
          }, NEXT_LINE_GAP_MS);
        }, FADE_OUT_MS);
      }, FIXED_HOLD_MS);
    } else {
      const target = FEATURE_PLACEHOLDERS[step - 1];
      let charIndex = 0;
      setFadingOut(false);
      setDisplayedText('');

      typeTimer = window.setInterval(() => {
        if (cancelled) return;
        charIndex += 1;
        setDisplayedText(target.slice(0, charIndex));

        if (charIndex >= target.length) {
          window.clearInterval(typeTimer);
          typeTimer = undefined;
          holdTimer = window.setTimeout(() => {
            if (cancelled) return;
            setFadingOut(true);
            fadeTimer = window.setTimeout(() => {
              if (cancelled) return;
              const nextStep = step >= FEATURE_PLACEHOLDERS.length ? 0 : step + 1;
              setDisplayedText('');
              gapTimer = window.setTimeout(() => {
                if (cancelled) return;
                setDisplayedText(nextStep === 0 ? FIXED_PLACEHOLDER : '');
                setFadingOut(false);
                setStep(nextStep);
              }, NEXT_LINE_GAP_MS);
            }, FADE_OUT_MS);
          }, FEATURE_HOLD_MS);
        }
      }, TYPEWRITER_CHAR_MS);
    }

    return () => {
      cancelled = true;
      if (typeTimer !== undefined) window.clearInterval(typeTimer);
      if (holdTimer !== undefined) window.clearTimeout(holdTimer);
      if (fadeTimer !== undefined) window.clearTimeout(fadeTimer);
      if (gapTimer !== undefined) window.clearTimeout(gapTimer);
    };
  }, [rotating, step, visible]);

  if (!visible) return null;

  return (
    <div
      aria-hidden="true"
      className="pointer-events-none absolute inset-0 p-3 text-[14.5px] leading-relaxed select-none overflow-hidden"
    >
      <span
        className={`inline-block max-w-full transition-[opacity,filter] duration-500 ease-[cubic-bezier(0.22,1,0.36,1)] ${
          fadingOut ? 'opacity-0 blur-[1.5px]' : 'opacity-100 blur-0'
        }`}
      >
        <ShinyText
          text={displayedText}
          color="#545863"
          shineColor="#e4e7f0"
          speed={4.8}
          shineWidth={32}
          softness={0.85}
          trigger="loop"
          delay={0.4}
          angle={120}
          bands={1}
          glow={0}
          direction="right"
          easing="smooth"
          yoyo={false}
          followPointer
          pauseOnHover={false}
          disabled={false}
        />
      </span>
    </div>
  );
}
