import React, { createContext, useContext, useEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import { X } from 'lucide-react';

interface DialogContextValue {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

const DialogContext = createContext<DialogContextValue | null>(null);

export function Dialog({
  open,
  onOpenChange,
  children,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  children: React.ReactNode;
}) {
  return (
    <DialogContext.Provider value={{ open, onOpenChange }}>
      {children}
    </DialogContext.Provider>
  );
}

export function DialogTrigger({
  children,
  asChild,
}: {
  children: React.ReactElement<{ onClick?: React.MouseEventHandler }>;
  asChild?: boolean;
}) {
  const ctx = useContext(DialogContext);
  if (!ctx) return children;
  if (asChild && React.isValidElement(children)) {
    const existingClick = children.props.onClick;
    return React.cloneElement(children, {
      onClick: (e: React.MouseEvent) => {
        existingClick?.(e);
        ctx.onOpenChange(true);
      },
    });
  }
  return (
    <button type="button" onClick={() => ctx.onOpenChange(true)}>
      {children}
    </button>
  );
}

export function DialogContent({
  children,
  className = '',
}: {
  children: React.ReactNode;
  className?: string;
}) {
  const ctx = useContext(DialogContext);
  const contentRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!ctx?.open) return undefined;

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        ctx.onOpenChange(false);
      }
    };
    window.addEventListener('keydown', handleKeyDown);

    // Move focus inside dialog when it opens
    const timer = requestAnimationFrame(() => {
      const target = contentRef.current?.querySelector<HTMLElement>(
        'textarea, input, button, [tabindex]:not([tabindex="-1"])'
      );
      target?.focus();
    });

    return () => {
      window.removeEventListener('keydown', handleKeyDown);
      cancelAnimationFrame(timer);
    };
  }, [ctx]);

  if (!ctx?.open) return null;

  return createPortal(
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-4 bg-black/75 backdrop-blur-xs"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) {
          ctx.onOpenChange(false);
        }
      }}
      role="dialog"
      aria-modal="true"
    >
      <div
        ref={contentRef}
        className={`relative w-full max-w-[520px] max-h-[88dvh] scroll-fade scrollbar-none overflow-y-auto rounded-2xl bg-[#030304] border border-[#121215] p-4 sm:p-5 text-white shadow-2xl ${className}`}
      >
        <button
          type="button"
          onClick={() => ctx.onOpenChange(false)}
          aria-label="Close dialog"
          className="absolute right-3 top-3 w-9 h-9 sm:w-7 sm:h-7 rounded-md flex items-center justify-center text-[#686c76] hover:text-white hover:bg-[#060608] cursor-pointer"
        >
          <X className="w-4 h-4" />
        </button>
        {children}
      </div>
    </div>,
    document.body
  );
}

export function DialogHeader({ children, className = '' }: { children: React.ReactNode; className?: string }) {
  return <div className={`space-y-1.5 pr-9 ${className}`}>{children}</div>;
}

export function DialogTitle({ children, className = '' }: { children: React.ReactNode; className?: string }) {
  return <h2 className={`text-[16px] font-medium text-white ${className}`}>{children}</h2>;
}

export function DialogDescription({
  children,
  className = '',
}: {
  children: React.ReactNode;
  className?: string;
}) {
  return <p className={`text-[13px] text-[#686c76] ${className}`}>{children}</p>;
}

export function DialogFooter({ children, className = '' }: { children: React.ReactNode; className?: string }) {
  return <div className={`mt-4 flex flex-wrap items-center justify-end gap-2 ${className}`}>{children}</div>;
}

export function DialogClose({
  children,
}: {
  children: React.ReactElement<{ onClick?: React.MouseEventHandler }>;
}) {
  const ctx = useContext(DialogContext);
  if (!ctx || !React.isValidElement(children)) return children;
  const existingClick = children.props.onClick;
  return React.cloneElement(children, {
    onClick: (e: React.MouseEvent) => {
      existingClick?.(e);
      ctx.onOpenChange(false);
    },
  });
}
