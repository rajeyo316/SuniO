import React, { useEffect, useRef } from 'react';
import { ArrowUpRight } from 'lucide-react';
import { getGsap, prefersReducedMotion, runSplitLineReveal } from '../lib/gsap';

export const SUNIO_PRIMARY_LOGO_SRC = '/assets/aistudio/Sunio_loader_logo_transparent.png';
export const SUNIO_SYMBOL_LOGO_SRC = '/assets/aistudio/Sunio_symbol_logo_png_71d6129f.png';

export function SunioLogo({
  compact = false,
  className = '',
}: {
  compact?: boolean;
  className?: string;
}) {
  if (compact) {
    return (
      <div className={`flex items-center justify-center select-none ${className}`}>
        <img
          src={SUNIO_SYMBOL_LOGO_SRC}
          alt="Sunio"
          width={49}
          height={29}
          loading="eager"
          decoding="async"
          draggable={false}
          className="h-[29px] w-auto max-w-none object-contain shrink-0 pointer-events-none select-none mix-blend-screen"
        />
      </div>
    );
  }

  return (
    <div className={`flex items-center justify-start select-none ${className}`}>
      <img
        src={SUNIO_PRIMARY_LOGO_SRC}
        alt="Sunio"
        width={103}
        height={30}
        loading="eager"
        decoding="async"
        draggable={false}
        className="h-[30px] w-auto max-w-[118px] -translate-y-[0.5px] object-contain object-left shrink-0 pointer-events-none select-none"
      />
    </div>
  );
}

interface SplitHeadingProps {
  children: React.ReactNode;
  className?: string;
  revealKey?: string | number;
  as?: 'h1' | 'h2' | 'h3';
}

export function SplitHeading({
  children,
  className = '',
  revealKey,
  as = 'h1',
}: SplitHeadingProps) {
  const ref = useRef<HTMLHeadingElement>(null);

  useEffect(() => {
    const cleanup = runSplitLineReveal(ref.current);
    return cleanup;
  }, [revealKey]);

  const Tag = as;
  return (
    <Tag ref={ref} className={`font-display uppercase tracking-[-0.03em] ${className}`}>
      {children}
    </Tag>
  );
}

interface MagneticButtonProps extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  children: React.ReactNode;
  variant?: 'primary' | 'secondary';
  showArrow?: boolean;
}

export function MagneticButton({
  children,
  variant = 'primary',
  showArrow = false,
  className = '',
  disabled,
  ...rest
}: MagneticButtonProps) {
  const btnRef = useRef<HTMLButtonElement>(null);
  const fillRef = useRef<HTMLSpanElement>(null);
  const arrowRef = useRef<HTMLSpanElement>(null);

  useEffect(() => {
    const btn = btnRef.current;
    const fill = fillRef.current;
    const arrow = arrowRef.current;
    const gsap = getGsap();

    if (!btn || !gsap || prefersReducedMotion() || disabled) return;

    let arrowTween: { kill?: () => void } | null = null;

    const handleEnter = () => {
      if (fill) {
        gsap.to(fill, {
          scale: 12,
          duration: 0.52,
          ease: 'power2.out',
          overwrite: 'auto',
        });
      }
      if (arrow) {
        arrowTween = gsap.fromTo(
          arrow,
          { rotation: -18, x: 0, y: 0 },
          {
            rotation: 0,
            x: 2,
            y: -2,
            duration: 0.42,
            ease: 'back.out(2.2)',
          }
        );
      }
    };

    const handleMove = (e: MouseEvent) => {
      const rect = btn.getBoundingClientRect();
      const dx = e.clientX - (rect.left + rect.width / 2);
      const dy = e.clientY - (rect.top + rect.height / 2);
      gsap.to(btn, {
        x: dx * 0.16,
        y: dy * 0.22,
        duration: 0.28,
        ease: 'power2.out',
      });
    };

    const handleLeave = () => {
      arrowTween?.kill?.();
      if (fill) {
        gsap.to(fill, {
          scale: 0,
          duration: 0.42,
          ease: 'power2.inOut',
          overwrite: 'auto',
        });
      }
      if (arrow) {
        gsap.to(arrow, {
          rotation: 0,
          x: 0,
          y: 0,
          duration: 0.3,
          ease: 'power2.out',
        });
      }
      gsap.to(btn, {
        x: 0,
        y: 0,
        duration: 0.55,
        ease: 'elastic.out(1.05, 0.45)',
      });
    };

    btn.addEventListener('mouseenter', handleEnter);
    btn.addEventListener('mousemove', handleMove);
    btn.addEventListener('mouseleave', handleLeave);

    return () => {
      btn.removeEventListener('mouseenter', handleEnter);
      btn.removeEventListener('mousemove', handleMove);
      btn.removeEventListener('mouseleave', handleLeave);
      gsap.killTweensOf(btn);
    };
  }, [disabled]);

  const baseStyles =
    variant === 'primary'
      ? 'bg-[#2F6BFF] text-white border border-[#2F6BFF]'
      : 'bg-[#050506] text-white border border-white/12 hover:border-white/25';

  return (
    <button
      ref={btnRef}
      disabled={disabled}
      className={`relative overflow-hidden inline-flex items-center justify-center gap-2 rounded-full px-5 py-2.5 text-[14px] font-medium tracking-[0.01em] transition-colors cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed whitespace-nowrap shrink-0 ${baseStyles} ${className}`}
      {...rest}
    >
      <span
        ref={fillRef}
        aria-hidden="true"
        className={`pointer-events-none absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 w-5 h-5 rounded-full scale-0 ${
          variant === 'primary' ? 'bg-[#5A4CF5]' : 'bg-[#2F6BFF]/25'
        }`}
      />
      <span className="relative z-10 inline-flex items-center gap-2">
        {children}
        {showArrow && (
          <span ref={arrowRef} className="inline-flex items-center">
            <ArrowUpRight className="w-4 h-4 stroke-[1.75]" />
          </span>
        )}
      </span>
    </button>
  );
}

export function MorphSidebarToggle({
  collapsed,
  onClick,
  label = 'Toggle sidebar',
}: {
  collapsed: boolean;
  onClick: () => void;
  label?: string;
}) {
  const pathTopRef = useRef<SVGPathElement>(null);
  const pathMidRef = useRef<SVGPathElement>(null);
  const pathBotRef = useRef<SVGPathElement>(null);

  useEffect(() => {
    const gsap = getGsap();
    if (!gsap || prefersReducedMotion()) return;

    if (collapsed) {
      gsap.to(pathTopRef.current, { d: 'M5 8H19', duration: 0.45, ease: 'power3.inOut' });
      gsap.to(pathMidRef.current, { scaleX: 1, opacity: 1, duration: 0.35, ease: 'power2.out' });
      gsap.to(pathBotRef.current, { d: 'M5 16H19', duration: 0.45, ease: 'power3.inOut' });
    } else {
      gsap.to(pathTopRef.current, { d: 'M5 8H15', duration: 0.45, ease: 'power3.inOut' });
      gsap.to(pathMidRef.current, { scaleX: 0.72, opacity: 0.85, duration: 0.35, ease: 'power2.out' });
      gsap.to(pathBotRef.current, { d: 'M5 16H19', duration: 0.45, ease: 'power3.inOut' });
    }
  }, [collapsed]);

  return (
    <button
      type="button"
      onClick={onClick}
      aria-label={label}
      className="w-9 h-9 rounded-lg flex items-center justify-center text-[#52555e] hover:text-white hover:bg-white/[0.06] transition-colors cursor-pointer"
    >
      <svg width="20" height="20" viewBox="0 0 24 24" fill="none" aria-hidden="true">
        <path
          ref={pathTopRef}
          d="M5 8H15"
          stroke="currentColor"
          strokeWidth="1.6"
          strokeLinecap="round"
        />
        <path
          ref={pathMidRef}
          d="M5 12H19"
          stroke="currentColor"
          strokeWidth="1.6"
          strokeLinecap="round"
        />
        <path
          ref={pathBotRef}
          d="M5 16H19"
          stroke="currentColor"
          strokeWidth="1.6"
          strokeLinecap="round"
        />
      </svg>
    </button>
  );
}

export function DrawSuccessTick({ className = '' }: { className?: string }) {
  const pathRef = useRef<SVGPathElement>(null);

  useEffect(() => {
    const path = pathRef.current;
    const gsap = getGsap();
    if (!path || !gsap) return;

    if (prefersReducedMotion()) {
      gsap.set(path, { drawSVG: '100%' });
      return;
    }

    gsap.fromTo(
      path,
      { drawSVG: '0%' },
      { drawSVG: '100%', duration: 0.55, ease: 'power2.out' }
    );
  }, []);

  return (
    <svg
      viewBox="0 0 32 32"
      fill="none"
      className={`w-7 h-7 ${className}`}
      aria-hidden="true"
    >
      <circle cx="16" cy="16" r="14" stroke="#2F6BFF" strokeWidth="1.5" strokeOpacity="0.45" />
      <path
        ref={pathRef}
        d="M9.5 16.5L13.8 20.8L22.5 11.8"
        stroke="#FFFFFF"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}
