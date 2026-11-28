import React from 'react';
import { Loader2Icon } from 'lucide-react';

export interface SpinnerProps extends React.SVGProps<SVGSVGElement> {
  className?: string;
}

export function Spinner({ className = '', ...props }: SpinnerProps) {
  return (
    <Loader2Icon
      aria-hidden="true"
      className={`h-4 w-4 animate-spin text-[#2F6BFF] ${className}`.trim()}
      {...props}
    />
  );
}
