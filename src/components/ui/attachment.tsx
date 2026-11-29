import * as React from 'react';

export interface AttachmentProps extends React.HTMLAttributes<HTMLDivElement> {
  size?: 'sm' | 'md';
}

export function Attachment({
  size = 'sm',
  className = '',
  children,
  ...props
}: AttachmentProps) {
  const sizeClasses =
    size === 'sm' ? 'px-2 py-1 text-[12px] gap-1.5' : 'px-2.5 py-1.5 text-[13px] gap-2';

  return (
    <div
      data-slot="attachment"
      className={`inline-flex items-center rounded-lg bg-[#060608] border border-[#121215] text-white max-w-[260px] ${sizeClasses} ${className}`}
      {...props}
    >
      {children}
    </div>
  );
}

export function AttachmentMedia({
  className = '',
  children,
  ...props
}: React.HTMLAttributes<HTMLDivElement>) {
  return (
    <div
      data-slot="attachment-media"
      className={`inline-flex items-center justify-center shrink-0 text-[#87CEFA] [&>svg]:w-3.5 [&>svg]:h-3.5 ${className}`}
      {...props}
    >
      {children}
    </div>
  );
}

export function AttachmentContent({
  className = '',
  children,
  ...props
}: React.HTMLAttributes<HTMLDivElement>) {
  return (
    <div data-slot="attachment-content" className={`min-w-0 flex-1 ${className}`} {...props}>
      {children}
    </div>
  );
}

export function AttachmentTitle({
  className = '',
  children,
  ...props
}: React.HTMLAttributes<HTMLSpanElement>) {
  return (
    <span
      data-slot="attachment-title"
      className={`block truncate text-[12px] font-medium text-[#e4e6ed] ${className}`}
      {...props}
    >
      {children}
    </span>
  );
}

export function AttachmentSubtitle({
  className = '',
  children,
  ...props
}: React.HTMLAttributes<HTMLSpanElement>) {
  return (
    <span
      data-slot="attachment-subtitle"
      className={`block truncate text-[10.5px] text-[#686c76] tabular-nums leading-tight ${className}`}
      {...props}
    >
      {children}
    </span>
  );
}

export function AttachmentActions({
  className = '',
  children,
  ...props
}: React.HTMLAttributes<HTMLDivElement>) {
  return (
    <div
      data-slot="attachment-actions"
      className={`inline-flex items-center shrink-0 ${className}`}
      {...props}
    >
      {children}
    </div>
  );
}

export function AttachmentAction({
  type = 'button',
  className = '',
  children,
  ...props
}: React.ButtonHTMLAttributes<HTMLButtonElement>) {
  return (
    <button
      type={type}
      data-slot="attachment-action"
      className={`inline-flex items-center justify-center w-4 h-4 rounded text-[#52555e] hover:text-white hover:bg-white/10 transition-colors cursor-pointer [&>svg]:w-3 [&>svg]:h-3 ${className}`}
      {...props}
    >
      {children}
    </button>
  );
}
