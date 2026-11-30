import { useEffect, useRef } from 'react';
import { getGsap, prefersReducedMotion } from '../lib/gsap';
import CrystalizedBall from './CrystalizedBall';

export type OrbState = 'idle' | 'listening' | 'understanding' | 'clarification' | 'completed';

interface GlassIrisOrbProps {
  state: OrbState;
  audioLevel: number;
  docked: boolean;
  dockedOffsetY: number;
  onClick: () => void;
  disabled?: boolean;
  agentConnected?: boolean;
  compactSize?: 'xs' | 'sm' | 'default';
  idleOffsetY?: number;
}

const DOCKED_SCALE = 0.44;
const DEFAULT_IDLE_OFFSET_Y = 24;

export function GlassIrisOrb({
  state,
  audioLevel,
  docked,
  dockedOffsetY,
  onClick,
  disabled,
  agentConnected,
  compactSize = 'default',
  idleOffsetY = DEFAULT_IDLE_OFFSET_Y,
}: GlassIrisOrbProps) {
  const wrapperRef = useRef<HTMLButtonElement>(null);
  const ringRef = useRef<SVGCircleElement>(null);
  const tickRef = useRef<SVGPathElement>(null);

  const mountedRef = useRef(false);
  const prevDockedRef = useRef(docked);

  // Voice Orb dock transition:
  // - Idle (not docked): compact centered slightly lower (scale 1, y IDLE_OFFSET_Y)
  // - Active/Docked: shrinks once and locks at lower-centre position
  useEffect(() => {
    const wrapper = wrapperRef.current;
    const gsap = getGsap();
    if (!wrapper || !gsap) return;

    const targetScale = docked ? DOCKED_SCALE : 1;
    const targetY = docked ? dockedOffsetY : idleOffsetY;

    if (!mountedRef.current || prefersReducedMotion()) {
      mountedRef.current = true;
      prevDockedRef.current = docked;
      gsap.set(wrapper, {
        xPercent: -50,
        yPercent: -50,
        x: 0,
        y: targetY,
        scale: targetScale,
      });
      return;
    }

    if (prevDockedRef.current !== docked) {
      prevDockedRef.current = docked;
      gsap.to(wrapper, {
        xPercent: -50,
        yPercent: -50,
        x: 0,
        y: targetY,
        scale: targetScale,
        duration: 0.72,
        ease: 'power3.out',
        overwrite: 'auto',
      });
    } else {
      gsap.set(wrapper, {
        xPercent: -50,
        yPercent: -50,
        x: 0,
        y: targetY,
        scale: targetScale,
      });
    }
  }, [docked, dockedOffsetY, idleOffsetY]);

  // Understanding minimal arc rotation & Completed DrawSVG tick
  useEffect(() => {
    const gsap = getGsap();
    const ring = ringRef.current;
    const tick = tickRef.current;
    if (!gsap) return;

    let ringTween: { kill?: () => void } | null = null;
    if (state === 'understanding' && ring && !prefersReducedMotion()) {
      ringTween = gsap.to(ring, {
        rotation: 360,
        transformOrigin: '50% 50%',
        duration: 1.8,
        repeat: -1,
        ease: 'none',
      });
    }

    if (state === 'completed' && tick) {
      if (prefersReducedMotion()) {
        gsap.set(tick, { drawSVG: '100%' });
      } else {
        gsap.fromTo(tick, { drawSVG: '0%' }, { drawSVG: '100%', duration: 0.55, ease: 'power2.out' });
      }
    }

    return () => {
      ringTween?.kill?.();
    };
  }, [state]);

  const ariaLabel = agentConnected
    ? 'Toggle agent microphone'
    : state === 'listening'
    ? 'Stop listening'
    : state === 'understanding'
    ? 'Processing your request'
    : 'Speak with Agent';

  const activeAudioBoost =
    state === 'listening'
      ? Math.max(0, Math.min(1, audioLevel))
      : state === 'understanding'
      ? 0.35
      : 0;

  const sizeClasses =
    compactSize === 'xs'
      ? 'w-[144px] h-[144px]'
      : compactSize === 'sm'
      ? 'w-[168px] h-[168px] sm:w-[196px] sm:h-[196px]'
      : 'w-[184px] h-[184px] sm:w-[228px] sm:h-[228px]';

  return (
    <button
      ref={wrapperRef}
      type="button"
      onClick={onClick}
      disabled={disabled || state === 'understanding'}
      aria-label={ariaLabel}
      style={{ position: 'absolute', left: '50%', top: '50%' }}
      className={`pointer-events-auto group flex items-center justify-center ${sizeClasses} rounded-full cursor-pointer focus:outline-none focus-visible:ring-2 focus-visible:ring-[#296cff]/70 disabled:cursor-wait select-none will-change-transform`}
    >
      <div className="relative w-full h-full pointer-events-none">
        <CrystalizedBall
          preset="abyss"
          color="#296cff"
          size={0.68}
          crackle={0.55}
          fill={0.8}
          interactive
          hoverStrength={0.7}
          strands={5}
          flares={0.6}
          glow={0.9}
          sparks={0.4}
          particleCount={20000}
          motion="orbit"
          particleShape="round"
          depth={0.8}
          sway={0.8}
          twinkle={0.5}
          haze={0.6}
          dustSpeed={0.9}
          speed={state === 'understanding' ? 1.55 : 1}
          intro
          paused={false}
          audioLevel={activeAudioBoost}
        />
      </div>

      {/* Minimal Understanding progress arc */}
      {state === 'understanding' && (
        <svg
          viewBox="0 0 340 340"
          className="absolute inset-0 w-full h-full pointer-events-none"
          aria-hidden="true"
        >
          <circle
            ref={ringRef}
            cx="170"
            cy="170"
            r="128"
            fill="none"
            stroke="#296cff"
            strokeWidth="2"
            strokeLinecap="round"
            strokeDasharray="105 780"
          />
        </svg>
      )}

      {/* Simple DrawSVG completion tick inside orb */}
      {state === 'completed' && (
        <svg
          viewBox="0 0 100 100"
          className="absolute w-16 h-16 pointer-events-none drop-shadow-[0_2px_10px_rgba(0,0,0,0.85)]"
          aria-hidden="true"
        >
          <path
            ref={tickRef}
            d="M27 52 L43 68 L74 34"
            fill="none"
            stroke="#FFFFFF"
            strokeWidth="4.2"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      )}
    </button>
  );
}
