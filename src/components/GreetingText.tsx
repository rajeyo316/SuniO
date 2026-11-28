import { useState } from 'react';
import type { AppLanguage } from '../types';

interface GreetingTextProps {
  name?: string;
  language: AppLanguage;
  className?: string;
}

function getTimeGreetingPrefix(): string {
  const hour = new Date().getHours();
  if (hour < 12) return 'Good morning';
  if (hour < 17) return 'Good afternoon';
  return 'Good evening';
}

const NAMASTE_BY_LANGUAGE: Record<AppLanguage, string> = {
  English: 'Namaste',
  Hindi: 'नमस्ते',
  Hinglish: 'Namaste',
  Bengali: 'নমস্কার',
  Telugu: 'నమస్కారం',
  Kannada: 'ನಮಸ್ಕಾರ',
};

export function GreetingText({ name, language, className = '' }: GreetingTextProps) {
  const [hovered, setHovered] = useState(false);

  const cleanName = name?.trim();
  const standardGreeting = cleanName
    ? `${getTimeGreetingPrefix()}, ${cleanName}.`
    : `${getTimeGreetingPrefix()}.`;

  const namasteBase = NAMASTE_BY_LANGUAGE[language] || 'Namaste';
  const namasteGreeting = cleanName ? `${namasteBase}, ${cleanName}.` : `${namasteBase}.`;

  return (
    <span
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      onClick={() => setHovered((v) => !v)}
      title="Hover or tap to greet"
      className={`font-greeting relative inline-grid items-center cursor-pointer select-none ${className}`}
    >
      <span
        aria-hidden={hovered}
        className={`col-start-1 row-start-1 transition-all duration-300 ease-out ${
          hovered ? 'opacity-0 -translate-y-1 pointer-events-none' : 'opacity-100 translate-y-0'
        }`}
      >
        {standardGreeting}
      </span>
      <span
        aria-hidden={!hovered}
        className={`col-start-1 row-start-1 text-[#87CEFA] transition-all duration-300 ease-out ${
          hovered ? 'opacity-100 translate-y-0' : 'opacity-0 translate-y-1 pointer-events-none'
        }`}
      >
        {namasteGreeting}
      </span>
    </span>
  );
}
