import React, { createContext, useContext, useState } from 'react';
import { ChevronRightIcon } from 'lucide-react';

interface TraceCollapsibleContextValue {
  open: boolean;
  toggle: () => void;
}

const TraceCollapsibleContext = createContext<TraceCollapsibleContextValue>({
  open: true,
  toggle: () => {},
});

export function Trace({
  className = '',
  children,
  ...props
}: React.HTMLAttributes<HTMLDivElement>) {
  return (
    <div className={`w-full text-[13px] ${className}`.trim()} {...props}>
      {children}
    </div>
  );
}

export interface TraceCollapsibleProps extends React.HTMLAttributes<HTMLDivElement> {
  open?: boolean;
  defaultOpen?: boolean;
  onOpenChange?: (open: boolean) => void;
}

export function TraceCollapsible({
  open: controlledOpen,
  defaultOpen = true,
  onOpenChange,
  className = '',
  children,
  ...props
}: TraceCollapsibleProps) {
  const [uncontrolledOpen, setUncontrolledOpen] = useState(defaultOpen);
  const isControlled = controlledOpen !== undefined;
  const open = isControlled ? controlledOpen : uncontrolledOpen;

  const toggle = () => {
    const next = !open;
    if (!isControlled) {
      setUncontrolledOpen(next);
    }
    onOpenChange?.(next);
  };

  return (
    <TraceCollapsibleContext.Provider value={{ open, toggle }}>
      <div className={`flex flex-col ${className}`.trim()} {...props}>
        {children}
      </div>
    </TraceCollapsibleContext.Provider>
  );
}

export function TraceCollapsibleTrigger({
  className = '',
  children,
  ...props
}: React.ButtonHTMLAttributes<HTMLButtonElement>) {
  const { open, toggle } = useContext(TraceCollapsibleContext);

  return (
    <button
      type="button"
      onClick={toggle}
      aria-expanded={open}
      className={`group flex w-full items-center gap-2 py-1 text-left text-[13px] text-[#52555e] hover:text-white transition-colors cursor-pointer ${className}`.trim()}
      {...props}
    >
      <div className="flex-1 min-w-0">{children}</div>
      <ChevronRightIcon
        className={`ml-auto h-3.5 w-3.5 shrink-0 text-[#4b4e57] transition-transform duration-200 group-hover:text-white ${
          open ? 'rotate-90' : ''
        }`}
      />
    </button>
  );
}

export interface TraceCollapsibleContentProps extends React.HTMLAttributes<HTMLDivElement> {
  keepMounted?: boolean;
}

export function TraceCollapsibleContent({
  keepMounted = false,
  className = '',
  children,
  ...props
}: TraceCollapsibleContentProps) {
  const { open } = useContext(TraceCollapsibleContext);
  if (!open && !keepMounted) return null;

  return (
    <div
      className={`${open ? 'flex' : 'hidden'} mt-1.5 ml-2 border-l border-white/[0.1] pl-3.5 flex-col gap-1.5 ${className}`.trim()}
      {...props}
    >
      {children}
    </div>
  );
}

export interface TraceLineProps extends React.HTMLAttributes<HTMLDivElement> {
  status?: 'idle' | 'running' | 'completed' | 'error';
}

export function TraceLine({
  status = 'idle',
  className = '',
  children,
  ...props
}: TraceLineProps) {
  const colorClass =
    status === 'running'
      ? 'text-white'
      : status === 'error'
      ? 'text-red-400'
      : 'text-[#52555e]';

  return (
    <div
      className={`flex items-start gap-2 leading-snug ${colorClass} ${className}`.trim()}
      {...props}
    >
      {children}
    </div>
  );
}

export function TraceIcon({
  className = '',
  children,
  ...props
}: React.HTMLAttributes<HTMLSpanElement>) {
  return (
    <span
      className={`mt-0.5 inline-flex h-4 w-4 shrink-0 items-center justify-center [&_svg]:h-3.5 [&_svg]:w-3.5 ${className}`.trim()}
      {...props}
    >
      {children}
    </span>
  );
}

export function TraceTitle({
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
