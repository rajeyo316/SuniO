import React from 'react';

export function Message({
  from,
  className = '',
  children,
}: {
  from: 'user' | 'assistant';
  className?: string;
  children: React.ReactNode;
}) {
  return (
    <div
      className={`flex flex-col gap-1.5 ${
        from === 'user' ? 'items-end' : 'items-start'
      } ${className}`}
    >
      {children}
    </div>
  );
}

export function MessageContent({
  className = '',
  children,
}: {
  className?: string;
  children: React.ReactNode;
}) {
  return <div className={`w-full ${className}`}>{children}</div>;
}

export function MessageFooter({
  className = '',
  children,
}: {
  className?: string;
  children: React.ReactNode;
}) {
  return (
    <div className={`flex items-center gap-0.5 text-[#686c76] ${className}`}>
      {children}
    </div>
  );
}

export function MessageActionButton({
  label,
  active = false,
  disabled = false,
  onClick,
  children,
}: {
  label: string;
  active?: boolean;
  disabled?: boolean;
  onClick?: () => void;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      title={label}
      aria-label={label}
      className={`group relative w-9 h-9 sm:w-7 sm:h-7 rounded-md inline-flex items-center justify-center transition-colors cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed ${
        active
          ? 'text-[#2F6BFF] bg-[#2F6BFF]/12'
          : 'text-[#686c76] hover:text-white hover:bg-[#060608]'
      }`}
    >
      {children}
      <span
        role="tooltip"
        className="hidden sm:block pointer-events-none opacity-0 group-hover:opacity-100 transition-opacity absolute -top-7 left-1/2 -translate-x-1/2 whitespace-nowrap rounded-md bg-[#030304] border border-[#121215] px-2 py-0.5 text-[11px] text-white z-30"
      >
        {label}
      </span>
    </button>
  );
}
