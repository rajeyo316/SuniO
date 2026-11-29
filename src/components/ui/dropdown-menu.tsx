import * as React from 'react';
import { CheckIcon } from 'lucide-react';

interface DropdownMenuContextValue {
  open: boolean;
  setOpen: React.Dispatch<React.SetStateAction<boolean>>;
  containerRef: React.RefObject<HTMLDivElement | null>;
}

const DropdownMenuContext = React.createContext<DropdownMenuContextValue | null>(null);

export function DropdownMenu({
  className = '',
  children,
}: {
  className?: string;
  children: React.ReactNode;
}) {
  const [open, setOpen] = React.useState(false);
  const containerRef = React.useRef<HTMLDivElement>(null);

  React.useEffect(() => {
    if (!open) return undefined;

    const handlePointerDown = (event: MouseEvent) => {
      if (
        containerRef.current &&
        !containerRef.current.contains(event.target as Node)
      ) {
        setOpen(false);
      }
    };

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setOpen(false);
      }
    };

    document.addEventListener('mousedown', handlePointerDown);
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handlePointerDown);
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [open]);

  return (
    <DropdownMenuContext.Provider value={{ open, setOpen, containerRef }}>
      <div ref={containerRef} className={`relative inline-flex ${className}`}>
        {children}
      </div>
    </DropdownMenuContext.Provider>
  );
}

export function DropdownMenuTrigger({
  render,
  children,
}: {
  render?: React.ReactElement<{
    onClick?: React.MouseEventHandler;
    'aria-expanded'?: boolean;
    'aria-haspopup'?: 'menu';
  }>;
  children?: React.ReactNode;
}) {
  const ctx = React.useContext(DropdownMenuContext);
  if (!ctx) return <>{render ?? children}</>;

  if (render && React.isValidElement(render)) {
    const existingClick = render.props.onClick;
    return React.cloneElement(render, {
      'aria-expanded': ctx.open,
      'aria-haspopup': 'menu',
      onClick: (event: React.MouseEvent) => {
        existingClick?.(event);
        ctx.setOpen((prev) => !prev);
      },
    });
  }

  return (
    <button
      type="button"
      aria-expanded={ctx.open}
      aria-haspopup="menu"
      onClick={() => ctx.setOpen((prev) => !prev)}
    >
      {children}
    </button>
  );
}

export function DropdownMenuContent({
  align = 'start',
  className = '',
  children,
}: {
  align?: 'start' | 'end' | 'center';
  className?: string;
  children: React.ReactNode;
}) {
  const ctx = React.useContext(DropdownMenuContext);
  if (!ctx?.open) return null;

  const alignClass =
    align === 'end'
      ? 'right-0'
      : align === 'center'
        ? 'left-1/2 -translate-x-1/2'
        : 'left-0';

  return (
    <div
      role="menu"
      className={`absolute bottom-full mb-2 z-[120] min-w-[11rem] max-h-64 overflow-y-auto scroll-fade scrollbar-none rounded-xl bg-[#030304] border border-[#121215] p-1.5 text-white shadow-[0_14px_40px_rgba(0,0,0,0.85)] ${alignClass} ${className}`}
    >
      {children}
    </div>
  );
}

export function DropdownMenuGroup({
  className = '',
  children,
}: {
  className?: string;
  children: React.ReactNode;
}) {
  return (
    <div role="group" className={`space-y-0.5 ${className}`}>
      {children}
    </div>
  );
}

export function DropdownMenuLabel({
  className = '',
  children,
}: {
  className?: string;
  children: React.ReactNode;
}) {
  return (
    <div
      className={`px-2 py-1 text-[11px] font-medium uppercase tracking-[0.08em] text-[#52555e] ${className}`}
    >
      {children}
    </div>
  );
}

export function DropdownMenuSeparator({ className = '' }: { className?: string }) {
  return <div role="separator" className={`my-1 h-px bg-[#121215] ${className}`} />;
}

export function DropdownMenuItem({
  onClick,
  className = '',
  children,
}: {
  onClick?: () => void;
  className?: string;
  children: React.ReactNode;
}) {
  const menuCtx = React.useContext(DropdownMenuContext);

  return (
    <button
      type="button"
      role="menuitem"
      onClick={() => {
        onClick?.();
        menuCtx?.setOpen(false);
      }}
      className={`w-full flex items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-left text-[13px] text-[#d6d8df] hover:bg-[#08080b] hover:text-white transition-colors cursor-pointer ${className}`}
    >
      {children}
    </button>
  );
}

interface RadioGroupContextValue {
  value: string;
  onValueChange: (value: string) => void;
}

const RadioGroupContext = React.createContext<RadioGroupContextValue | null>(null);

export function DropdownMenuRadioGroup({
  value,
  onValueChange,
  children,
}: {
  value: string;
  onValueChange: (value: string) => void;
  children: React.ReactNode;
}) {
  return (
    <RadioGroupContext.Provider value={{ value, onValueChange }}>
      {children}
    </RadioGroupContext.Provider>
  );
}

export function DropdownMenuRadioItem({
  value,
  closeOnClick = true,
  className = '',
  children,
}: {
  value: string;
  closeOnClick?: boolean;
  className?: string;
  children: React.ReactNode;
}) {
  const menuCtx = React.useContext(DropdownMenuContext);
  const radioCtx = React.useContext(RadioGroupContext);
  const checked = radioCtx?.value === value;

  return (
    <button
      type="button"
      role="menuitemradio"
      aria-checked={checked}
      onClick={() => {
        radioCtx?.onValueChange(value);
        if (closeOnClick) {
          menuCtx?.setOpen(false);
        }
      }}
      className={`w-full flex items-center justify-between gap-2 rounded-lg px-2 py-1.5 text-left text-[13px] transition-colors cursor-pointer ${
        checked
          ? 'bg-[#050506] text-white font-medium'
          : 'text-[#d6d8df] hover:bg-[#060608] hover:text-white'
      } ${className}`}
    >
      <span className="truncate">{children}</span>
      {checked && <CheckIcon className="w-3.5 h-3.5 text-[#2F6BFF] shrink-0" />}
    </button>
  );
}
