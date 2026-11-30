import * as React from 'react';
import { Check, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';

export interface ToastActionProps {
  children: React.ReactNode;
  onClick?: () => void;
}

export interface ToastAddOptions {
  title: string;
  description?: string;
  category?: string;
  duration?: number;
  actionProps?: ToastActionProps;
}

interface ToastItem extends ToastAddOptions {
  id: string;
  createdAt: number;
}

type ToastListener = (items: ToastItem[]) => void;

const listeners = new Set<ToastListener>();
let toastQueue: ToastItem[] = [];
let toastCounter = 0;

function emit() {
  const snapshot = [...toastQueue];
  for (const listener of listeners) {
    listener(snapshot);
  }
}

export const toast = {
  add(options: ToastAddOptions): string {
    toastCounter += 1;
    const id = `sunio-toast-${Date.now()}-${toastCounter}`;
    const item: ToastItem = {
      id,
      duration: 5500,
      ...options,
      createdAt: Date.now(),
    };
    toastQueue = [...toastQueue.slice(-4), item];
    emit();
    return id;
  },

  close(id: string): void {
    const next = toastQueue.filter((t) => t.id !== id);
    if (next.length !== toastQueue.length) {
      toastQueue = next;
      emit();
    }
  },
};

function ToastCard({ item }: { item: ToastItem }) {
  const [hovered, setHovered] = React.useState(false);

  React.useEffect(() => {
    const ms = item.duration ?? 5500;
    if (!Number.isFinite(ms) || ms <= 0 || hovered) return undefined;
    const timer = window.setTimeout(() => {
      toast.close(item.id);
    }, ms);
    return () => window.clearTimeout(timer);
  }, [item.id, item.duration, hovered]);

  return (
    <div
      role="status"
      aria-live="polite"
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      className={cn(
        'sunio-toast-in pointer-events-auto relative flex items-start gap-3 rounded-xl border border-white/[0.14] bg-[#07070b]/95 backdrop-blur-xl px-3.5 py-3 shadow-[0_18px_48px_rgba(0,0,0,0.82)] transition-all duration-200'
      )}
    >
      <div className="mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-emerald-500/15 border border-emerald-500/30 text-emerald-400">
        <Check className="h-3.5 w-3.5 stroke-[2.5]" />
      </div>

      <div className="min-w-0 flex-1 space-y-0.5">
        {item.category && (
          <div className="text-[10.5px] font-medium uppercase tracking-[0.09em] text-[#87CEFA]">
            {item.category}
          </div>
        )}
        <div className="text-[13px] font-medium text-white leading-snug">{item.title}</div>
        {item.description && (
          <div className="text-[12px] text-[#9ea3b0] leading-relaxed break-words">
            {item.description}
          </div>
        )}
      </div>

      <div className="flex shrink-0 items-center gap-1.5 self-center">
        {item.actionProps && (
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => item.actionProps?.onClick?.()}
            className="h-7 px-2.5 text-[11.5px] rounded-md border-white/[0.16] bg-white/[0.05] hover:bg-white/[0.12]"
          >
            {item.actionProps.children}
          </Button>
        )}
        <button
          type="button"
          onClick={() => toast.close(item.id)}
          aria-label="Close notification"
          className="inline-flex h-8 w-8 sm:h-6 sm:w-6 items-center justify-center rounded-md text-[#686c76] hover:text-white hover:bg-white/[0.08] transition-colors cursor-pointer"
        >
          <X className="h-3.5 w-3.5" />
        </button>
      </div>
    </div>
  );
}

export function Toaster() {
  const [items, setItems] = React.useState<ToastItem[]>(() => [...toastQueue]);

  React.useEffect(() => {
    const listener: ToastListener = (next) => setItems(next);
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  }, []);

  if (items.length === 0) return null;

  return (
    <div
      aria-label="Notifications"
      className="fixed bottom-[calc(0.75rem+env(safe-area-inset-bottom))] left-3 right-3 sm:left-auto sm:right-4 sm:bottom-4 z-[120] flex sm:w-[360px] flex-col gap-2.5 pointer-events-none"
    >
      {items.map((item) => (
        <ToastCard key={item.id} item={item} />
      ))}
    </div>
  );
}
