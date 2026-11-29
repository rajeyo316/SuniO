import * as React from 'react';
import { cn } from '@/lib/utils';

export type ButtonVariant = 'default' | 'outline' | 'secondary' | 'ghost' | 'destructive';
export type ButtonSize = 'default' | 'sm' | 'lg' | 'icon';

export interface ButtonProps extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant;
  size?: ButtonSize;
}

const VARIANT_CLASSES: Record<ButtonVariant, string> = {
  default:
    'bg-[#2F6BFF] text-white border border-[#2F6BFF] hover:bg-[#5A4CF5] hover:border-[#5A4CF5]',
  outline:
    'border border-white/[0.16] bg-white/[0.04] text-white hover:bg-white/[0.1] hover:border-white/[0.28]',
  secondary:
    'border border-[#18181c] bg-[#0a0a0d] text-white hover:bg-[#121218]',
  ghost:
    'border border-transparent bg-transparent text-[#8c919e] hover:text-white hover:bg-white/[0.07]',
  destructive:
    'border border-red-500/35 bg-red-500/15 text-red-200 hover:bg-red-500/25',
};

const SIZE_CLASSES: Record<ButtonSize, string> = {
  default: 'h-9 px-4 py-2 text-[13px]',
  sm: 'h-8 px-3.5 py-1.5 text-[12.5px]',
  lg: 'h-10 px-5 py-2.5 text-[14px]',
  icon: 'h-8 w-8 p-0',
};

export const Button = React.forwardRef<HTMLButtonElement, ButtonProps>(
  ({ className, variant = 'default', size = 'default', type = 'button', ...props }, ref) => {
    return (
      <button
        ref={ref}
        type={type}
        className={cn(
          'inline-flex items-center justify-center gap-1.5 rounded-lg font-medium whitespace-nowrap transition-colors cursor-pointer select-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2F6BFF]/60 disabled:pointer-events-none disabled:opacity-50',
          VARIANT_CLASSES[variant],
          SIZE_CLASSES[size],
          className
        )}
        {...props}
      />
    );
  }
);

Button.displayName = 'Button';
