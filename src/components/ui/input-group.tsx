import * as React from 'react';
import { ShineBorder } from '@/components/ui/shine-border';

export interface InputGroupProps extends React.HTMLAttributes<HTMLDivElement> {
  shineBorder?: boolean;
  shineColor?: string | string[];
  shineDuration?: number;
}

export function InputGroup({
  shineBorder = false,
  shineColor = 'rgba(255, 255, 255, 0.24)',
  shineDuration = 14,
  className = '',
  children,
  ...props
}: InputGroupProps) {
  return (
    <div
      data-slot="input-group"
      className={`relative flex w-full flex-col rounded-2xl bg-[#030304] backdrop-blur-md border border-[#16161b] focus-within:border-white/[0.18] transition-colors overflow-visible ${className}`}
      {...props}
    >
      {shineBorder ? (
        <ShineBorder
          shineColor={shineColor}
          borderWidth={1}
          duration={shineDuration}
          className="-inset-px size-auto rounded-2xl z-[1]"
        />
      ) : null}
      {children}
    </div>
  );
}

export interface InputGroupAddonProps extends React.HTMLAttributes<HTMLDivElement> {
  align?: 'block-start' | 'block-end' | 'inline-start' | 'inline-end';
}

export function InputGroupAddon({
  align = 'block-end',
  className = '',
  children,
  ...props
}: InputGroupAddonProps) {
  const alignClasses =
    align === 'block-start'
      ? 'flex items-center gap-1.5 px-3 pt-2.5 pb-1'
      : align === 'block-end'
        ? 'flex items-center gap-1.5 px-2.5 pb-2.5 pt-1'
        : 'flex items-center gap-1.5 px-2';

  return (
    <div
      data-slot="input-group-addon"
      data-align={align}
      className={`${alignClasses} ${className}`}
      {...props}
    >
      {children}
    </div>
  );
}

export interface InputGroupTextareaProps
  extends React.TextareaHTMLAttributes<HTMLTextAreaElement> {}

export const InputGroupTextarea = React.forwardRef<
  HTMLTextAreaElement,
  InputGroupTextareaProps
>(({ className = '', value, rows = 1, ...props }, ref) => {
  const innerRef = React.useRef<HTMLTextAreaElement>(null);

  React.useImperativeHandle(ref, () => innerRef.current as HTMLTextAreaElement);

  React.useLayoutEffect(() => {
    const el = innerRef.current;
    if (!el) return;
    el.style.height = 'auto';
    const nextHeight = Math.min(Math.max(el.scrollHeight, 44), 160);
    el.style.height = `${nextHeight}px`;
  }, [value]);

  return (
    <textarea
      ref={innerRef}
      data-slot="input-group-textarea"
      rows={rows}
      value={value}
      className={`w-full resize-none bg-transparent text-[16px] sm:text-[14.5px] leading-relaxed text-white placeholder:text-[#686c76]/70 focus:outline-none min-h-[44px] max-h-[160px] scroll-fade scrollbar-none ${className}`}
      {...props}
    />
  );
});
InputGroupTextarea.displayName = 'InputGroupTextarea';

export interface InputGroupButtonProps
  extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  size?: 'xs' | 'sm' | 'icon-xs' | 'icon-sm';
  variant?: 'default' | 'outline' | 'ghost';
}

export const InputGroupButton = React.forwardRef<
  HTMLButtonElement,
  InputGroupButtonProps
>(({ size = 'sm', variant = 'outline', type = 'button', className = '', children, ...props }, ref) => {
  const sizeClasses =
    size === 'icon-sm'
      ? 'h-9 w-9 sm:h-8 sm:w-8 p-0 [&>svg]:w-4 [&>svg]:h-4'
      : size === 'icon-xs'
        ? 'h-8 w-8 sm:h-7 sm:w-7 p-0 [&>svg]:w-3.5 [&>svg]:h-3.5'
        : size === 'xs'
          ? 'h-8 sm:h-7 px-2.5 sm:px-2 text-[12px] gap-1 [&>svg]:w-3.5 [&>svg]:h-3.5'
          : 'h-9 sm:h-8 px-3 sm:px-2.5 text-[12.5px] gap-1.5 [&>svg]:w-3.5 [&>svg]:h-3.5';

  const variantClasses =
    variant === 'default'
      ? 'bg-[#f5f5f5] text-[#000000] hover:bg-white disabled:bg-[#060608] disabled:text-[#52555e]'
      : variant === 'ghost'
        ? 'bg-transparent text-[#686c76] hover:text-white hover:bg-[#060608]'
        : 'bg-[#030304] border border-[#121215] text-[#e4e6ed] hover:bg-[#060608] hover:border-[#18181c] hover:text-white';

  return (
    <button
      ref={ref}
      type={type}
      className={`inline-flex items-center justify-center rounded-lg font-medium transition-colors cursor-pointer disabled:cursor-not-allowed disabled:opacity-50 shrink-0 whitespace-nowrap focus:outline-none focus-visible:ring-2 focus-visible:ring-[#2F6BFF]/70 ${sizeClasses} ${variantClasses} ${className}`}
      {...props}
    >
      {children}
    </button>
  );
});
InputGroupButton.displayName = 'InputGroupButton';
