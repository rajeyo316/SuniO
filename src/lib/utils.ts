export function cn(...inputs: Array<string | false | null | undefined>): string {
  return inputs.filter(Boolean).join(' ');
}

export function formatCurrencyLabel(currency?: string | null): string {
  const clean = (currency || '').trim();
  if (!clean || clean.toUpperCase() === 'INR') return 'Rs';
  return clean;
}

export function formatCurrencySymbol(currency?: string | null): string {
  const clean = (currency || '').trim();
  if (!clean || clean.toUpperCase() === 'INR') return '₹';
  return `${clean} `;
}

