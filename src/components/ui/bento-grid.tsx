import React from 'react';
import { ArrowRight } from 'lucide-react';

interface BentoGridProps extends React.HTMLAttributes<HTMLDivElement> {
  children: React.ReactNode;
  className?: string;
}

export function BentoGrid({ children, className = '', ...props }: BentoGridProps) {
  return (
    <div
      className={`grid w-full auto-rows-[17.5rem] grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4 ${className}`}
      {...props}
    >
      {children}
    </div>
  );
}

export interface BentoCardProps {
  name: string;
  className?: string;
  background?: React.ReactNode;
  Icon: React.ComponentType<{ className?: string }>;
  metric?: string;
  description: string;
  cta: string;
  onClick: () => void;
}

export function BentoCard({
  name,
  className = '',
  background,
  Icon,
  metric,
  description,
  cta,
  onClick,
}: BentoCardProps) {
  return (
    <div
      role="button"
      tabIndex={0}
      onClick={onClick}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          onClick();
        }
      }}
      className={`group relative col-span-1 flex flex-col justify-between overflow-hidden rounded-2xl bg-[#0a0a0a] border border-white/[0.08] hover:border-[#2F6BFF]/50 transition-colors duration-200 cursor-pointer focus:outline-none focus-visible:ring-2 focus-visible:ring-[#2F6BFF] ${className}`}
    >
      {/* Masked Interactive / Animated Background Layer */}
      <div className="pointer-events-none absolute inset-0 overflow-hidden">
        {background}
      </div>

      {/* Bottom Scrim for WCAG AA Legibility */}
      <div className="pointer-events-none absolute inset-0 bg-gradient-to-t from-[#050505] via-[#050505]/70 to-transparent" />

      {/* Spacer pushes content to bottom matching MagicUI BentoCard */}
      <div className="relative z-10 flex-1" />

      {/* Foreground Copy & Hover-Reveal CTA */}
      <div className="pointer-events-none relative z-10 flex transform-gpu flex-col gap-1 p-5 sm:p-6 transition-all duration-300 group-hover:-translate-y-8">
        <div className="flex items-center justify-between gap-2">
          <Icon className="h-7 w-7 text-neutral-300 origin-left transform-gpu transition-all duration-300 ease-in-out group-hover:scale-75 group-hover:text-[#87CEFA]" />
          {metric && (
            <span className="text-[13px] font-medium text-white tabular-nums">
              {metric}
            </span>
          )}
        </div>
        <h3 className="mt-1 text-[19px] font-medium text-white tracking-tight">
          {name}
        </h3>
        <p className="max-w-lg text-[13.5px] leading-snug text-[#b4b4b4] line-clamp-2 tabular-nums">
          {description}
        </p>
      </div>

      {/* Hover CTA Bar */}
      <div className="pointer-events-none absolute bottom-0 left-0 right-0 z-10 flex w-full translate-y-10 transform-gpu flex-row items-center px-5 pb-4 sm:px-6 opacity-0 transition-all duration-300 group-hover:translate-y-0 group-hover:opacity-100">
        <span className="inline-flex items-center gap-1.5 text-[13px] font-medium text-[#87CEFA]">
          {cta}
          <ArrowRight className="h-3.5 w-3.5 transition-transform duration-200 group-hover:translate-x-0.5" />
        </span>
      </div>

      <div className="pointer-events-none absolute inset-0 transform-gpu transition-all duration-300 group-hover:bg-white/[0.02]" />
    </div>
  );
}
