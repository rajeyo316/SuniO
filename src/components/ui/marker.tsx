import React from 'react';

export interface MarkerProps extends React.HTMLAttributes<HTMLDivElement> {
  variant?: 'default' | 'separator';
}

export function Marker({
  variant = 'default',
  className = '',
  children,
  ...props
}: MarkerProps) {
  if (variant === 'separator') {
    return (
      <div
        className={`flex items-center gap-3 text-[11.5px] uppercase tracking-[0.08em] text-[#6E6E6E] ${className}`.trim()}
        {...props}
      >
        <div className="h-px flex-1 bg-white/[0.08]" />
        <div className="shrink-0">{children}</div>
        <div className="h-px flex-1 bg-white/[0.08]" />
      </div>
    );
  }

  return (
    <div
      className={`inline-flex items-center gap-2.5 rounded-xl bg-[#151515] border border-white/[0.08] px-3.5 py-2 text-[13.5px] text-white/90 ${className}`.trim()}
      {...props}
    >
      {children}
    </div>
  );
}

export function MarkerIcon({
  className = '',
  children,
  ...props
}: React.HTMLAttributes<HTMLSpanElement>) {
  return (
    <span
      className={`inline-flex h-4 w-4 shrink-0 items-center justify-center text-[#8C8C8C] [&_svg]:h-4 [&_svg]:w-4 ${className}`.trim()}
      {...props}
    >
      {children}
    </span>
  );
}

export function MarkerContent({
  className = '',
  children,
  ...props
}: React.HTMLAttributes<HTMLSpanElement>) {
  return (
    <span className={`font-medium leading-snug ${className}`.trim()} {...props}>
      {children}
    </span>
  );
}
