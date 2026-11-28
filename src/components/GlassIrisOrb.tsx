import { useEffect, useRef } from 'react';
import { getGsap, prefersReducedMotion } from '../lib/gsap';

export type OrbState = 'idle' | 'listening' | 'understanding' | 'clarification' | 'completed';

interface GlassIrisOrbProps {
  state: OrbState;
  audioLevel: number;
  docked: boolean;
  dockedOffsetY: number;
  onClick: () => void;
  disabled?: boolean;
}

const DOCKED_SCALE = 0.44;

export function GlassIrisOrb({
  state,
  audioLevel,
  docked,
  dockedOffsetY,
  onClick,
  disabled,
}: GlassIrisOrbProps) {
  const wrapperRef = useRef<HTMLButtonElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const ringRef = useRef<SVGCircleElement>(null);
  const tickRef = useRef<SVGPathElement>(null);

  const stateRef = useRef<OrbState>(state);
  const levelRef = useRef<number>(audioLevel);
  const mountedRef = useRef(false);
  const prevDockedRef = useRef(docked);

  useEffect(() => {
    stateRef.current = state;
  }, [state]);

  useEffect(() => {
    levelRef.current = audioLevel;
  }, [audioLevel]);

  // ChatGPT-style Voice Orb transition:
  // - Idle (not docked): large and centered (scale 1, y 0)
  // - Active/Docked (listening, understanding, completed, active chat): shrinks once and locks at fixed lower-centre position
  useEffect(() => {
    const wrapper = wrapperRef.current;
    const gsap = getGsap();
    if (!wrapper || !gsap) return;

    const targetScale = docked ? DOCKED_SCALE : 1;
    const targetY = docked ? dockedOffsetY : 0;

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
    } else if (docked) {
      // Keep locked at lower-centre when container height adjusts (never animated on transcript growth)
      gsap.set(wrapper, {
        xPercent: -50,
        yPercent: -50,
        x: 0,
        y: targetY,
        scale: targetScale,
      });
    }
  }, [docked, dockedOffsetY]);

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

  // High-craft transparent Glass Iris fluid Canvas renderer
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    let rafId = 0;
    let time = 0;
    let smoothLevel = 0;

    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const size = 320;
    canvas.width = size * dpr;
    canvas.height = size * dpr;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    const cx = size / 2;
    const cy = size / 2;
    const radius = 124;

    const render = () => {
      const reduced = prefersReducedMotion();
      const targetLevel = stateRef.current === 'listening' ? levelRef.current : 0;
      smoothLevel += (targetLevel - smoothLevel) * 0.16;

      const speed =
        stateRef.current === 'understanding'
          ? 0.024
          : stateRef.current === 'listening'
          ? 0.015 + smoothLevel * 0.032
          : 0.0085;
      if (!reduced) {
        time += speed;
      }

      ctx.clearRect(0, 0, size, size);

      // 1. Subtle outer violet-blue rim illumination around the orb
      const outerHalo = ctx.createRadialGradient(cx, cy - 18, radius * 0.65, cx, cy, radius * 1.24);
      outerHalo.addColorStop(0, 'rgba(47, 107, 255, 0.22)');
      outerHalo.addColorStop(0.55, 'rgba(90, 76, 245, 0.12)');
      outerHalo.addColorStop(1, 'rgba(14, 14, 14, 0)');
      ctx.fillStyle = outerHalo;
      ctx.beginPath();
      ctx.arc(cx, cy, radius * 1.24, 0, Math.PI * 2);
      ctx.fill();

      // 2. Clip inside transparent glass sphere
      ctx.save();
      ctx.beginPath();
      ctx.arc(cx, cy, radius, 0, Math.PI * 2);
      ctx.clip();

      // Dark translucent glass interior base (refraction-friendly so scrolled text layer behind reads softly)
      const glassBase = ctx.createRadialGradient(
        cx,
        cy - radius * 0.55,
        radius * 0.06,
        cx,
        cy + radius * 0.2,
        radius * 1.15
      );
      glassBase.addColorStop(0, 'rgba(47, 107, 255, 0.32)');
      glassBase.addColorStop(0.45, 'rgba(26, 28, 56, 0.42)');
      glassBase.addColorStop(0.85, 'rgba(14, 14, 20, 0.62)');
      glassBase.addColorStop(1, 'rgba(90, 76, 245, 0.34)');
      ctx.fillStyle = glassBase;
      ctx.fillRect(0, 0, size, size);

      // 3. Swirling blue-violet core iris waves
      const waveCount = 4;
      for (let w = 0; w < waveCount; w++) {
        const phase = time * (1 + w * 0.24) + w * 1.45;
        const amp = 11 + smoothLevel * 22 + w * 3;
        const offsetX = Math.sin(phase * 0.7) * (12 + smoothLevel * 10);
        const offsetY = Math.cos(phase * 0.55) * (10 + smoothLevel * 8);

        const swirlGrad = ctx.createRadialGradient(
          cx + offsetX,
          cy + offsetY,
          8,
          cx - offsetX * 0.5,
          cy - offsetY * 0.5,
          radius * (0.78 - w * 0.08)
        );
        if (w % 2 === 0) {
          swirlGrad.addColorStop(0, `rgba(47, 107, 255, ${0.4 + smoothLevel * 0.24})`);
          swirlGrad.addColorStop(0.55, 'rgba(90, 76, 245, 0.22)');
          swirlGrad.addColorStop(1, 'rgba(47, 107, 255, 0)');
        } else {
          swirlGrad.addColorStop(0, `rgba(124, 108, 255, ${0.3 + smoothLevel * 0.18})`);
          swirlGrad.addColorStop(0.6, 'rgba(47, 107, 255, 0.14)');
          swirlGrad.addColorStop(1, 'rgba(90, 76, 245, 0)');
        }

        ctx.fillStyle = swirlGrad;
        ctx.beginPath();
        const points = 48;
        for (let i = 0; i <= points; i++) {
          const theta = (i / points) * Math.PI * 2;
          const rDynamic =
            radius * (0.64 - w * 0.06) +
            Math.sin(theta * 3 + phase) * amp * 0.45 +
            Math.cos(theta * 2 - phase * 1.3) * amp * 0.35;
          const px = cx + offsetX * 0.35 + Math.cos(theta) * rDynamic;
          const py = cy + offsetY * 0.35 + Math.sin(theta) * rDynamic;
          if (i === 0) ctx.moveTo(px, py);
          else ctx.lineTo(px, py);
        }
        ctx.closePath();
        ctx.fill();
      }

      // 4. Inner luminous iris core ring
      const irisRadius = radius * (0.36 + smoothLevel * 0.08) + Math.sin(time * 1.2) * 2.5;
      const irisCore = ctx.createRadialGradient(cx, cy - 6, 4, cx, cy, irisRadius * 1.45);
      irisCore.addColorStop(0, 'rgba(210, 228, 255, 0.74)');
      irisCore.addColorStop(0.35, 'rgba(47, 107, 255, 0.64)');
      irisCore.addColorStop(0.75, 'rgba(90, 76, 245, 0.28)');
      irisCore.addColorStop(1, 'rgba(14, 14, 14, 0)');
      ctx.fillStyle = irisCore;
      ctx.beginPath();
      ctx.arc(cx, cy, irisRadius * 1.45, 0, Math.PI * 2);
      ctx.fill();

      // 5. Realistic glass depth: inner bottom violet caustic + top-center electric-blue specular crescent
      const topHighlight = ctx.createRadialGradient(
        cx,
        cy - radius * 0.68,
        2,
        cx,
        cy - radius * 0.52,
        radius * 0.72
      );
      topHighlight.addColorStop(0, 'rgba(255, 255, 255, 0.54)');
      topHighlight.addColorStop(0.35, 'rgba(128, 174, 255, 0.26)');
      topHighlight.addColorStop(1, 'rgba(47, 107, 255, 0)');
      ctx.fillStyle = topHighlight;
      ctx.beginPath();
      ctx.ellipse(cx, cy - radius * 0.56, radius * 0.58, radius * 0.28, 0, 0, Math.PI * 2);
      ctx.fill();

      const bottomRefraction = ctx.createRadialGradient(
        cx + 12,
        cy + radius * 0.78,
        6,
        cx,
        cy + radius * 0.64,
        radius * 0.62
      );
      bottomRefraction.addColorStop(0, 'rgba(90, 76, 245, 0.45)');
      bottomRefraction.addColorStop(1, 'rgba(90, 76, 245, 0)');
      ctx.fillStyle = bottomRefraction;
      ctx.beginPath();
      ctx.arc(cx, cy + radius * 0.6, radius * 0.65, 0, Math.PI * 2);
      ctx.fill();

      // Crisp inner glass rim shadow
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.18)';
      ctx.lineWidth = 1.25;
      ctx.beginPath();
      ctx.arc(cx, cy, radius - 0.8, 0, Math.PI * 2);
      ctx.stroke();

      ctx.restore();

      // 6. Outer glass hairline edge with top-centre blue specular
      const edgeGrad = ctx.createLinearGradient(cx, cy - radius, cx, cy + radius);
      edgeGrad.addColorStop(0, 'rgba(148, 188, 255, 0.68)');
      edgeGrad.addColorStop(0.45, 'rgba(255, 255, 255, 0.14)');
      edgeGrad.addColorStop(1, 'rgba(90, 76, 245, 0.48)');
      ctx.strokeStyle = edgeGrad;
      ctx.lineWidth = 1.25;
      ctx.beginPath();
      ctx.arc(cx, cy, radius, 0, Math.PI * 2);
      ctx.stroke();

      rafId = requestAnimationFrame(render);
    };

    rafId = requestAnimationFrame(render);
    return () => cancelAnimationFrame(rafId);
  }, []);

  const ariaLabel =
    state === 'listening'
      ? 'Stop listening'
      : state === 'understanding'
      ? 'Processing your request'
      : 'Tap to speak to AreyO';

  return (
    <button
      ref={wrapperRef}
      type="button"
      onClick={onClick}
      disabled={disabled || state === 'understanding'}
      aria-label={ariaLabel}
      style={{ position: 'absolute', left: '50%', top: '50%' }}
      className="group flex items-center justify-center w-[240px] h-[240px] sm:w-[280px] sm:h-[280px] rounded-full cursor-pointer focus:outline-none focus-visible:ring-2 focus-visible:ring-[#2F6BFF]/70 disabled:cursor-wait select-none will-change-transform"
    >
      {/* Subtle optical glass blur right inside the orb footprint */}
      <span
        aria-hidden="true"
        className="pointer-events-none absolute inset-[22px] rounded-full backdrop-blur-[6px]"
      />

      {/* Top-center electric blue atmospheric glow behind sphere */}
      <span
        aria-hidden="true"
        className="pointer-events-none absolute -top-8 left-1/2 -translate-x-1/2 w-[220px] h-[120px] rounded-full bg-[#2F6BFF]/22 blur-[48px] transition-opacity duration-500 group-hover:opacity-100 opacity-85"
      />
      <span
        aria-hidden="true"
        className="pointer-events-none absolute -bottom-4 left-1/2 -translate-x-1/2 w-[200px] h-[110px] rounded-full bg-[#5A4CF5]/16 blur-[44px]"
      />

      <canvas
        ref={canvasRef}
        className="relative w-full h-full rounded-full pointer-events-none"
      />

      {/* Minimal Understanding progress arc */}
      {state === 'understanding' && (
        <svg
          viewBox="0 0 320 320"
          className="absolute inset-0 w-full h-full pointer-events-none"
          aria-hidden="true"
        >
          <circle
            ref={ringRef}
            cx="160"
            cy="160"
            r="134"
            fill="none"
            stroke="#2F6BFF"
            strokeWidth="2.2"
            strokeLinecap="round"
            strokeDasharray="110 740"
          />
        </svg>
      )}

      {/* Simple DrawSVG completion tick inside orb */}
      {state === 'completed' && (
        <svg
          viewBox="0 0 100 100"
          className="absolute w-16 h-16 pointer-events-none"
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
