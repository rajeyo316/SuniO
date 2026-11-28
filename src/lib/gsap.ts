/* Safe typed wrappers around Two26's GSAP 3.15.0 + Plugins loaded in index.html */

interface GSAPInstance {
  registerPlugin: (...plugins: unknown[]) => void;
  set: (target: unknown, vars: Record<string, unknown>) => void;
  to: (target: unknown, vars: Record<string, unknown>) => { kill?: () => void; timeScale?: (v: number) => void };
  fromTo: (
    target: unknown,
    fromVars: Record<string, unknown>,
    toVars: Record<string, unknown>
  ) => { kill?: () => void; timeScale?: (v: number) => void };
  timeline: (vars?: Record<string, unknown>) => {
    to: (target: unknown, vars: Record<string, unknown>, pos?: string | number) => unknown;
    fromTo: (
      target: unknown,
      fromVars: Record<string, unknown>,
      toVars: Record<string, unknown>,
      pos?: string | number
    ) => unknown;
    kill: () => void;
    timeScale: (v: number) => void;
  };
  killTweensOf: (target: unknown) => void;
}

interface SplitTextCtor {
  new (
    target: HTMLElement | string,
    vars?: Record<string, unknown>
  ): {
    lines: HTMLElement[];
    words: HTMLElement[];
    chars: HTMLElement[];
    revert: () => void;
  };
}

declare global {
  interface Window {
    gsap?: GSAPInstance;
    SplitText?: SplitTextCtor;
    DrawSVGPlugin?: unknown;
    CustomEase?: unknown;
    CustomBounce?: unknown;
    ScrollTrigger?: unknown;
    MotionPathPlugin?: unknown;
  }
}

let pluginsRegistered = false;

export function getGsap(): GSAPInstance | null {
  if (typeof window === 'undefined' || !window.gsap) return null;
  if (!pluginsRegistered) {
    const plugins = [
      window.SplitText,
      window.DrawSVGPlugin,
      window.CustomEase,
      window.CustomBounce,
      window.ScrollTrigger,
      window.MotionPathPlugin,
    ].filter(Boolean);
    if (plugins.length > 0) {
      window.gsap.registerPlugin(...plugins);
    }
    pluginsRegistered = true;
  }
  return window.gsap;
}

export function prefersReducedMotion(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    return false;
  }
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

export function runSplitLineReveal(el: HTMLElement | null): () => void {
  const gsap = getGsap();
  const SplitText = typeof window !== 'undefined' ? window.SplitText : undefined;
  if (!el || !gsap || !SplitText || prefersReducedMotion()) {
    return () => {};
  }

  let split: InstanceType<SplitTextCtor> | null = null;
  try {
    split = new SplitText(el, {
      type: 'lines',
      linesClass: 'split-mask-line',
    });

    if (split.lines.length > 0) {
      const innerSpans: HTMLElement[] = [];
      for (const line of split.lines) {
        const wrapper = document.createElement('span');
        wrapper.style.display = 'inline-block';
        wrapper.style.willChange = 'transform';
        while (line.firstChild) {
          wrapper.appendChild(line.firstChild);
        }
        line.appendChild(wrapper);
        innerSpans.push(wrapper);
      }

      const tl = gsap.timeline();
      tl.fromTo(
        innerSpans,
        { y: '115%', opacity: 0 },
        {
          y: '0%',
          opacity: 1,
          duration: 0.72,
          stagger: 0.08,
          ease: 'back.out(1.4)',
          clearProps: 'transform',
        }
      );
      tl.timeScale(0.85);
    }
  } catch {
    // Fallback quietly if SplitText cannot split an empty node
  }

  return () => {
    try {
      split?.revert();
    } catch {
      // ignore
    }
  };
}

export function attachKineticCharHover(el: HTMLElement | null): () => void {
  const gsap = getGsap();
  const SplitText = typeof window !== 'undefined' ? window.SplitText : undefined;
  if (!el || !gsap || !SplitText || prefersReducedMotion()) {
    return () => {};
  }

  let split: InstanceType<SplitTextCtor> | null = null;
  const listeners: Array<{ target: HTMLElement; fn: () => void }> = [];

  try {
    split = new SplitText(el, { type: 'chars, words' });
    for (const ch of split.chars) {
      ch.style.display = 'inline-block';
      ch.style.willChange = 'transform';
      const onEnter = () => {
        const tilt = (Math.random() - 0.5) * 14;
        const tl = gsap.timeline();
        tl.to(ch, {
          scale: 1.14,
          rotation: tilt,
          y: -2,
          duration: 0.22,
          ease: 'back.out(1.8)',
          overwrite: 'auto',
        });
        tl.to(ch, {
          scale: 1,
          rotation: 0,
          y: 0,
          duration: 0.34,
          ease: 'power2.out',
        });
      };
      ch.addEventListener('mouseenter', onEnter);
      listeners.push({ target: ch, fn: onEnter });
    }
  } catch {
    // ignore
  }

  return () => {
    for (const item of listeners) {
      item.target.removeEventListener('mouseenter', item.fn);
    }
    try {
      split?.revert();
    } catch {
      // ignore
    }
  };
}
