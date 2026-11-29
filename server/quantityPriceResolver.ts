import { lookupCanonicalGrocery } from './knowledgeBase.ts';

export type PriceMode = 'unit' | 'total' | 'ambiguous' | 'missing';

export interface QuantityPriceResolution {
  status: 'resolved' | 'missing_price' | 'ambiguous_total_vs_each' | 'not_expense';
  itemName: string | null;
  canonicalItem: string | null;
  quantity: number | null;
  unit: string | null;
  isMeasureUnit: boolean;
  unitPricePaise: number | null;
  unitPrice: number | null;
  totalAmountPaise: number | null;
  totalAmount: number | null;
  candidatePricePaise: number | null;
  priceMode: PriceMode;
  clarificationQuestion: string | null;
  confidence: number;
}

const CURRENCY_SYMBOLS: Record<string, string> = {
  INR: '₹',
  USD: '$',
  EUR: '€',
  GBP: '£',
};

function getCurrencySymbol(currency?: string | null): string {
  const code = (currency || 'INR').trim().toUpperCase();
  return CURRENCY_SYMBOLS[code] || '₹';
}

function formatReadableAmount(num: number): string {
  return Number.isInteger(num) ? String(num) : num.toFixed(2);
}

function normalizeIndicDigitsLocal(text: string): string {
  const ranges: Array<[number, number]> = [
    [0x0966, 0x096f],
    [0x09e6, 0x09ef],
    [0x0c66, 0x0c6f],
    [0x0ce6, 0x0cef],
  ];
  let out = '';
  for (const ch of text) {
    const code = ch.charCodeAt(0);
    let replaced = ch;
    for (const [start, end] of ranges) {
      if (code >= start && code <= end) {
        replaced = String(code - start);
        break;
      }
    }
    out += replaced;
  }
  return out;
}

const HUNDRED_ONES: Record<string, number> = {
  ek: 1,
  one: 1,
  do: 2,
  two: 2,
  teen: 3,
  three: 3,
  char: 4,
  chaar: 4,
  four: 4,
  paanch: 5,
  panch: 5,
  five: 5,
  chhe: 6,
  che: 6,
  chhah: 6,
  six: 6,
  saat: 7,
  seven: 7,
  aath: 8,
  eight: 8,
  nau: 9,
  nine: 9,
};

const WORD_NUMBER_MAP: Record<string, string> = {
  ek: '1',
  one: '1',
  do: '2',
  two: '2',
  teen: '3',
  three: '3',
  char: '4',
  chaar: '4',
  four: '4',
  paanch: '5',
  panch: '5',
  five: '5',
  chhe: '6',
  che: '6',
  chhah: '6',
  six: '6',
  saat: '7',
  seven: '7',
  aath: '8',
  eight: '8',
  nau: '9',
  nine: '9',
  das: '10',
  ten: '10',
  gyarah: '11',
  eleven: '11',
  barah: '12',
  twelve: '12',
  terah: '13',
  thirteen: '13',
  chaudah: '14',
  fourteen: '14',
  pandrah: '15',
  fifteen: '15',
  solah: '16',
  sixteen: '16',
  satrah: '17',
  seventeen: '17',
  atharah: '18',
  eighteen: '18',
  unnis: '19',
  nineteen: '19',
  bees: '20',
  twenty: '20',
  pachees: '25',
  pachhees: '25',
  pachis: '25',
  tees: '30',
  thirty: '30',
  chalis: '40',
  chaalis: '40',
  forty: '40',
  pachas: '50',
  pachaas: '50',
  fifty: '50',
  sath: '60',
  saath: '60',
  sixty: '60',
  sattar: '70',
  seventy: '70',
  assi: '80',
  eighty: '80',
  nabbe: '90',
  ninety: '90',
  sau: '100',
  hundred: '100',
  hazaar: '1000',
  hazar: '1000',
  thousand: '1000',
  aadha: '0.5',
  adha: '0.5',
  aadhi: '0.5',
  adhi: '0.5',
  half: '0.5',
  dedh: '1.5',
  dhai: '2.5',
  sava: '1.25',
  paav: '0.25',
  pav: '0.25',
  pao: '0.25',
  quarter: '0.25',
  एक: '1',
  दो: '2',
  तीन: '3',
  चार: '4',
  पांच: '5',
  पाँच: '5',
  आधा: '0.5',
  डेढ़: '1.5',
  ढाई: '2.5',
  बीस: '20',
  तीस: '30',
  चालीस: '40',
  पचास: '50',
  साठ: '60',
  सौ: '100',
};

export function normalizeQuantityPriceText(raw: string): string {
  const step1 = normalizeIndicDigitsLocal(raw)
    .replace(
      /(?<![\p{L}\p{M}\p{N}])(?:rupiece|rupice|rupies|rupes|rupiya|rupaiya|rupaiye|rupay|rupaye|rupees|rupee|रुपिया|रुपया|रूपये|रूपए|रुपये|रुपए)(?![\p{L}\p{M}\p{N}])/giu,
      'rupaye'
    )
    .replace(/\b(?:one|1)\s+and\s+(?:a\s+)?half\b/gi, '1.5')
    .replace(/\b(?:two|2)\s+and\s+(?:a\s+)?half\b/gi, '2.5')
    .replace(
      /(?<![\p{L}\p{M}\p{N}])(\d+(?:\.\d+)?)\s*k(?![\p{L}\p{M}\p{N}])/giu,
      (_, n) => String(Math.round(Number(n) * 1000))
    )
    .replace(
      /(?<![\p{L}\p{M}\p{N}])(ek|one|do|two|teen|three|char|chaar|four|paanch|panch|five|chhe|che|chhah|six|saat|seven|aath|eight|nau|nine)\s+(sau|hundred|hazaar|hazar|thousand)(?![\p{L}\p{M}\p{N}])/giu,
      (_, nWord: string, multWord: string) => {
        const base = HUNDRED_ONES[nWord.toLowerCase()];
        if (!base) return `${nWord} ${multWord}`;
        const mult = /haza+r|thousand/i.test(multWord) ? 1000 : 100;
        return String(base * mult);
      }
    );

  return step1.replace(
    /(?<![\p{L}\p{M}\p{N}])([\p{L}\p{M}]+)(?![\p{L}\p{M}\p{N}])/gu,
    (w, _word: string, offset: number, full: string) => {
      const prevSlice = full.slice(Math.max(0, offset - 20), offset);
      const prevMatch = prevSlice.match(/([\p{L}\p{M}]+)\s+$/u);
      const lastToken = prevMatch ? prevMatch[1].toLowerCase() : '';
      const lower = w.toLowerCase();
      // Do NOT treat Hindi imperative helper verb "do" ("kar do", "bhej do") as number 2
      if (
        lower === 'do' &&
        /^(?:kar|jod|ghata|kam|daal|dal|hata|nikal|nikaal|badal|change|update|edit|delete|remove|cancel|set|add|minus|multiply|divide|laga|bhej|de|le|rakh|bata|likh|tick|dila)$/i.test(
          lastToken
        )
      ) {
        return w;
      }
      return WORD_NUMBER_MAP[lower] ?? w;
    }
  );
}

interface NormalizedUnitInfo {
  unit: string;
  isMeasureUnit: boolean;
}

const UNIT_PATTERN =
  'kilograms?|kilos?|kilo|kgs?|kg|grams?|gm|g|litres?|liters?|ltrs?|ltr|l|ml|packets?|packs?|pkt|pieces?|pcs?|pc|bottles?|dozens?|dz|cups?|plates?|boxes?|box|किलो|ग्राम|लीटर|पैकेट';

function normalizeUnitWord(rawUnit: string): NormalizedUnitInfo {
  const u = rawUnit.trim().toLowerCase();
  if (/^(?:kilo|kilos|kilogram|kilograms|kg|kgs|किलो)$/u.test(u)) {
    return { unit: 'kg', isMeasureUnit: true };
  }
  if (/^(?:gram|grams|gm|g|ग्राम)$/u.test(u)) {
    return { unit: 'g', isMeasureUnit: true };
  }
  if (/^(?:litre|litres|liter|liters|ltr|ltrs|l|लीटर)$/u.test(u)) {
    return { unit: 'litre', isMeasureUnit: true };
  }
  if (u === 'ml') {
    return { unit: 'ml', isMeasureUnit: true };
  }
  if (/^(?:packet|packets|pack|packs|pkt|पैकेट)$/u.test(u)) {
    return { unit: 'packet', isMeasureUnit: false };
  }
  if (/^(?:piece|pieces|pc|pcs)$/u.test(u)) {
    return { unit: 'piece', isMeasureUnit: false };
  }
  if (/^(?:bottle|bottles)$/u.test(u)) {
    return { unit: 'bottle', isMeasureUnit: false };
  }
  if (/^(?:dozen|dozens|dz)$/u.test(u)) {
    return { unit: 'dozen', isMeasureUnit: false };
  }
  if (/^(?:cup|cups)$/u.test(u)) {
    return { unit: 'cup', isMeasureUnit: false };
  }
  if (/^(?:plate|plates)$/u.test(u)) {
    return { unit: 'plate', isMeasureUnit: false };
  }
  if (/^(?:box|boxes)$/u.test(u)) {
    return { unit: 'box', isMeasureUnit: false };
  }
  return { unit: u, isMeasureUnit: false };
}

function inferDefaultCountableUnit(canonicalItem: string | null): string | null {
  if (!canonicalItem) return null;
  const c = canonicalItem.toLowerCase();
  if (/^(?:milk|chips|bread|biscuit|biscuits|namkeen|kurkure|maggi|noodles|curd|paneer|butter)$/.test(c)) {
    return 'packet';
  }
  if (/^(?:chocolate|chocolates|egg|eggs|samosa|apple|apples|banana|bananas|bottle|water|pen|notebook|book)$/.test(c)) {
    return 'piece';
  }
  return null;
}

function pluralizeItemForQuestion(itemName: string, qty: number): string {
  const lower = itemName.trim().toLowerCase();
  if (qty === 1 || lower.endsWith('s')) return lower;
  return `${lower}s`;
}

function pluralizeUnitForQuestion(unit: string, qty: number): string {
  if (qty === 1) return unit;
  if (unit === 'kg' || unit === 'g' || unit === 'ml' || unit === 'dozen') return unit;
  if (unit === 'box') return 'boxes';
  if (unit.endsWith('s')) return unit;
  return `${unit}s`;
}

const LOCAL_CANONICAL_ITEMS: Record<string, { display: string; canonical: string }> = {
  aloo: { display: 'Potato', canonical: 'potato' },
  alu: { display: 'Potato', canonical: 'potato' },
  aalu: { display: 'Potato', canonical: 'potato' },
  potato: { display: 'Potato', canonical: 'potato' },
  potatoes: { display: 'Potato', canonical: 'potato' },
  tamatar: { display: 'Tomato', canonical: 'tomato' },
  tomato: { display: 'Tomato', canonical: 'tomato' },
  tomatoes: { display: 'Tomato', canonical: 'tomato' },
  pyaaz: { display: 'Onion', canonical: 'onion' },
  pyaz: { display: 'Onion', canonical: 'onion' },
  onion: { display: 'Onion', canonical: 'onion' },
  onions: { display: 'Onion', canonical: 'onion' },
  matar: { display: 'Peas', canonical: 'peas' },
  peas: { display: 'Peas', canonical: 'peas' },
  doodh: { display: 'Milk', canonical: 'milk' },
  dudh: { display: 'Milk', canonical: 'milk' },
  milk: { display: 'Milk', canonical: 'milk' },
  'दूध': { display: 'Milk', canonical: 'milk' },
  chocolate: { display: 'Chocolate', canonical: 'chocolate' },
  chocolates: { display: 'Chocolate', canonical: 'chocolate' },
  'चॉकलेट': { display: 'Chocolate', canonical: 'chocolate' },
  chips: { display: 'Chips', canonical: 'chips' },
  chip: { display: 'Chips', canonical: 'chips' },
  bread: { display: 'Bread', canonical: 'bread' },
  biscuit: { display: 'Biscuit', canonical: 'biscuit' },
  biscuits: { display: 'Biscuits', canonical: 'biscuits' },
  ande: { display: 'Eggs', canonical: 'eggs' },
  egg: { display: 'Eggs', canonical: 'eggs' },
  eggs: { display: 'Eggs', canonical: 'eggs' },
  paneer: { display: 'Paneer', canonical: 'paneer' },
  dahi: { display: 'Curd', canonical: 'curd' },
  curd: { display: 'Curd', canonical: 'curd' },
  butter: { display: 'Butter', canonical: 'butter' },
  sugar: { display: 'Sugar', canonical: 'sugar' },
  cheeni: { display: 'Sugar', canonical: 'sugar' },
  rice: { display: 'Rice', canonical: 'rice' },
  chawal: { display: 'Rice', canonical: 'rice' },
  tea: { display: 'Tea', canonical: 'tea' },
  chai: { display: 'Tea', canonical: 'tea' },
  coffee: { display: 'Coffee', canonical: 'coffee' },
  petrol: { display: 'Petrol', canonical: 'petrol' },
  medicine: { display: 'Medicine', canonical: 'medicine' },
  dawai: { display: 'Medicine', canonical: 'medicine' },
};

function resolveItemDisplayAndCanonical(rawLabel: string): { display: string; canonical: string } {
  const cleaned = rawLabel
    .trim()
    .replace(/^(?:of|ka|ki|ke)\s+/i, '')
    .replace(/\s+(?:bhi|also|please)$/i, '')
    .replace(/[.,!?;:।]+$/g, '')
    .trim();
  const lower = cleaned.toLowerCase();
  if (LOCAL_CANONICAL_ITEMS[lower]) return LOCAL_CANONICAL_ITEMS[lower];
  try {
    const kbHit = lookupCanonicalGrocery(lower);
    if (kbHit) {
      const normalizedDisplay =
        kbHit.item === 'Potatoes'
          ? 'Potato'
          : kbHit.item === 'Tomatoes'
          ? 'Tomato'
          : kbHit.item === 'Onions'
          ? 'Onion'
          : kbHit.item;
      return { display: normalizedDisplay, canonical: normalizedDisplay.toLowerCase() };
    }
  } catch {
    // KB optional in standalone unit tests
  }
  const display = cleaned.charAt(0).toUpperCase() + cleaned.slice(1);
  return { display, canonical: lower };
}

const EXPENSE_STRIP_NOISE_RE = new RegExp(
  `(?<![\\p{L}\\p{M}\\p{N}])(?:aaj|today|yesterday|kal|spent|spend|paid|pay|bought|purchased|actually|sorry|i\\s+mean|wait|nahi|nai|na|not|instead|matlab|liya|li|liye|hue|hua|hui|tha|thi|the|kiya|kiye|laga|lag|gaye|gaya|diye|diya|vah|woh|wo|ye|yeh|isko|isse|usko|usse|wala|wali|wale|last|pichhla|pichla|par|pe|mein|me|on|for|of|in|into|to|the|a|an|i|my|maine|main|mujhe|ne|bhi|rupaye|rupees?|rs\\.?|inr|dollars?|usd|expense|expenses|kharch(?:a|e)?|kharid(?:a|i|e)?|add|save|log|record|kar|karo|de|do|dena|dijiye|diyo|bhai|please|plz|total|amount|bill|sab|milake|milakar|mila|combined|all\\s+together|kul|daam|dam|price|rate|cost|each|apiece|per|har|prati|aur|and|ka|ki|ke|ko|at|${UNIT_PATTERN}|आज|रुपये|खर्च|खर्चा|खरीदा|खरीदी|खरीदे|हुए|पर|लिया|ली|लिए|था|थी|थे|किया|किए|मैंने|का|की|नहीं|के)(?![\\p{L}\\p{M}\\p{N}])`,
  'giu'
);

function extractCleanItemText(fragment: string): string | null {
  const stripped = fragment
    .replace(/(?:₹|\$|€|£|rs\.?|inr|usd)\s*\d+(?:\.\d+)?/gi, ' ')
    .replace(/(?<![\p{L}\p{M}\p{N}])\d+(?:\.\d+)?(?![\p{L}\p{M}\p{N}])/gu, ' ')
    .replace(EXPENSE_STRIP_NOISE_RE, ' ')
    .replace(/[.,!?;:।@/$₹€£]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!stripped || stripped.length < 2) return null;
  if (
    /^(?:expense|expenses|money|amount|total|spending|spent|paid|kharch|kharcha|i\s+spent|daam|price|rate|cost)$/i.test(
      stripped
    )
  ) {
    return null;
  }
  return stripped;
}

/**
 * Returns true if `clause` is a price-modifier continuation clause referencing the preceding
 * quantity+item clause (e.g. "ek ka daam 30 rupaye tha", "ek 20 rupaye ka tha", "20 each", "total 50").
 * Returns false if `clause` introduces its own distinct product item (e.g. "100 rupaye ki chocolate li").
 */
export function isPriceModifierContinuationClause(clause: string): boolean {
  const norm = normalizeQuantityPriceText(clause).trim();
  if (!norm) return false;
  // Must contain a number (price)
  if (!/\d/.test(norm)) return false;
  // If it introduces a standalone product name (other than unit words / price cue words), do NOT treat as modifier
  const withoutUnitAndPriceWords = extractCleanItemText(norm);
  if (withoutUnitAndPriceWords) {
    return false;
  }

  return (
    // "ek ka daam 30 rupaye tha", "1 ka price 20", "har ek 20 ka", "1 20 rupaye ka tha", "1 packet 30 ka"
    new RegExp(
      `^(?:aur\\s+|and\\s+)?(?:1|har\\s*1|har\\s*ek|each|prati|per)\\b`,
      'i'
    ).test(norm) ||
    // "20 rupaye each", "@ 20 per packet", "30 per kg"
    /\b(?:each|apiece|per\s+\w+|har\s*ek)\b/i.test(norm) ||
    // "total 50 rupaye", "sab mila ke 50", "50 total"
    /\b(?:total|in\s+total|sab\s+mila\s*(?:ke|kar)|milake|milakar|kul|combined)\b/i.test(norm)
  );
}

/**
 * Merges split comma/conjunction clauses when a following clause is a unit-price or total-price
 * modifier for the preceding product+quantity clause.
 */
export function mergeQuantityAndPriceClauses(clauses: string[]): string[] {
  if (clauses.length <= 1) return clauses;
  const merged: string[] = [];
  for (const raw of clauses) {
    const c = raw.trim();
    if (!c) continue;
    if (merged.length > 0) {
      const prev = merged[merged.length - 1];
      const currNorm = normalizeQuantityPriceText(c).trim();
      const currHasNoItem = !extractCleanItemText(currNorm);
      const currHasNum = /\d/.test(currNorm);
      const prevHasItem = Boolean(extractCleanItemText(normalizeQuantityPriceText(prev)));
      const prevHasPrice =
        /(?:₹|\$|€|£|\b(?:rupaye|rs\.?|inr|usd)\b|\d+(?:\.\d+)?\s*(?:ka|ki|ke)\b)/i.test(
          normalizeQuantityPriceText(prev)
        );
      if (isPriceModifierContinuationClause(c) || (currHasNoItem && currHasNum && prevHasItem && !prevHasPrice)) {
        merged[merged.length - 1] = `${prev}, ${c}`;
        continue;
      }
    }
    merged.push(c);
  }
  return merged;
}

interface ExtractedNumberToken {
  value: number;
  start: number;
  end: number;
  raw: string;
}

function collectNumberTokens(text: string): ExtractedNumberToken[] {
  const tokens: ExtractedNumberToken[] = [];
  const re = /(?<![\p{L}\p{M}\p{N}])(\d+(?:\.\d+)?)(?![\p{L}\p{M}\p{N}])/gu;
  for (const m of text.matchAll(re)) {
    const val = Number(m[1]);
    if (Number.isFinite(val) && typeof m.index === 'number') {
      tokens.push({
        value: val,
        start: m.index,
        end: m.index + m[0].length,
        raw: m[0],
      });
    }
  }
  return tokens;
}

export function resolveExpenseQuantityAndPrice(
  rawClause: string,
  defaultCurrency: string = 'INR',
  inheritedExpenseVerb: boolean = false
): QuantityPriceResolution {
  const sym = getCurrencySymbol(defaultCurrency);
  const norm = normalizeQuantityPriceText(rawClause).replace(/\s+/g, ' ').trim();
  const lower = norm.toLowerCase();

  // Reject non-expense domains immediately
  if (
    /\b(?:lent|loaned|udhaar|udhar|karza|wapas|vapas|repaid|remind|reminder|alarm|yaad|lena\s*hai|leni\s*hai|lene\s*hain|lana\s*hai|chahiye|mangwana|plus|minus|jod|jodo|ghatao|multiply|divide|isme|issme|usme)\b|[+\-*/=]/i.test(
      lower
    )
  ) {
    return {
      status: 'not_expense',
      itemName: null,
      canonicalItem: null,
      quantity: null,
      unit: null,
      isMeasureUnit: false,
      unitPricePaise: null,
      unitPrice: null,
      totalAmountPaise: null,
      totalAmount: null,
      candidatePricePaise: null,
      priceMode: 'missing',
      clarificationQuestion: null,
      confidence: 0,
    };
  }

  let working = norm;
  let explicitUnitPrice: number | null = null;
  let explicitUnitFromPriceCue: NormalizedUnitInfo | null = null;
  let explicitTotalPrice: number | null = null;

  // 1) Detect explicit UNIT-PRICE cues FIRST (before generic numbers)
  const unitPricePatterns: RegExp[] = [
    // "1 ka daam 30 rupaye tha", "har 1 ka daam 30", "1 packet ka price 30 tha"
    new RegExp(
      `(?:^|[,;\\s])(?:har\\s*)?1\\s+(?:(${UNIT_PATTERN})\\s+)?(?:ka|ki|ke)?\\s*(?:daam|dam|price|rate|cost)\\s*(?:is|was|tha|thi|the|hai)?\\s*(?:₹|\\$|€|£|rs\\.?|inr|usd)?\\s*(\\d+(?:\\.\\d+)?)\\s*(?:rupaye|rs\\.?|inr|usd|ka|ki|ke|tha|thi|the)?`,
      'iu'
    ),
    // "1 20 rupaye ka tha", "1 packet 20 ka tha", "har 1 20 ki thi" (NOTE: 1 followed immediately by price or optional unit+price, NO product noun before price)
    new RegExp(
      `(?:^|[,;\\s])(?:har\\s*)?1\\s+(?:(${UNIT_PATTERN})\\s+)?(?:₹|\\$|€|£|rs\\.?|inr|usd)?\\s*(\\d+(?:\\.\\d+)?)\\s*(?:rupaye|rs\\.?|inr|usd)?\\s*(?:ka|ki|ke)\\s*(?:tha|thi|the|hai|pada|padi|mila|mili|liya|li|liye)?`,
      'iu'
    ),
    // "1 20 rupaye tha/hai" without ka
    new RegExp(
      `(?:^|[,;\\s])(?:har\\s*)?1\\s+(?:(${UNIT_PATTERN})\\s+)?(?:₹|\\$|€|£|rs\\.?|inr|usd)?\\s*(\\d+(?:\\.\\d+)?)\\s+rupaye\\b(?:\\s*(?:ka|ki|ke|tha|thi|the|hai))?`,
      'iu'
    ),
    // "at 30 per kg", "@ 20 each", "20 rupaye each", "30 per packet", "30 / kg", "30 har ek"
    new RegExp(
      `(?:(?:at|@|for)\\s+)?(?:₹|\\$|€|£|rs\\.?|inr|usd)?\\s*(\\d+(?:\\.\\d+)?)\\s*(?:rupaye|rs\\.?|inr|usd)?\\s*(?:each|apiece|per\\s+(${UNIT_PATTERN}|unit|item)|\\/\\s*(${UNIT_PATTERN}|unit|item)|har\\s*1|har\\s*ek)`,
      'iu'
    ),
    // "per packet 20 rupaye", "har 1 20 rupaye", "each 50"
    new RegExp(
      `(?:per\\s+(${UNIT_PATTERN}|unit|item)|har\\s*1|har\\s*ek(?:\\s+ka)?|each)\\s*(?:ka|ki|ke|is|was|tha|thi|at|@)?\\s*(?:₹|\\$|€|£|rs\\.?|inr|usd)?\\s*(\\d+(?:\\.\\d+)?)\\s*(?:rupaye|rs\\.?|inr|usd|ka|ki|ke|tha|thi|the)?`,
      'iu'
    ),
  ];

  // Guard: make sure "ek litre milk 30 rupaye ka liya" or "1 bottle water 20 ka liya" does NOT falsely trigger pattern #2/#3,
  // because product noun sits between unit and price! Notice regex #2/#3 have NO wildcard for product noun between unit and number,
  // so "1 litre milk 30 rupaye ka" does NOT match #2/#3 because "milk" is in between!
  for (let pIdx = 0; pIdx < unitPricePatterns.length; pIdx++) {
    const re = unitPricePatterns[pIdx];
    const m = working.match(re);
    if (m) {
      let priceVal = NaN;
      let unitRaw = '';
      if (pIdx === 0 || pIdx === 1 || pIdx === 2) {
        unitRaw = m[1] || '';
        priceVal = Number(m[2]);
      } else if (pIdx === 3) {
        priceVal = Number(m[1]);
        unitRaw = m[2] || m[3] || '';
      } else {
        unitRaw = m[1] || '';
        priceVal = Number(m[2]);
      }
      if (Number.isFinite(priceVal) && priceVal > 0) {
        explicitUnitPrice = priceVal;
        if (unitRaw) {
          explicitUnitFromPriceCue = normalizeUnitWord(unitRaw);
        }
        working = working.replace(m[0], ' ').replace(/\s+/g, ' ').trim();
        break;
      }
    }
  }

  // 2) Detect explicit TOTAL-PRICE cues (if no unit price already matched)
  if (explicitUnitPrice === null) {
    const totalPatterns: RegExp[] = [
      /\b(?:total|in\s+total|sab\s+mila\s*(?:ke|kar)|milake|milakar|combined|all\s+together|kul)\s*(?:price|cost|bill|amount|daam)?\s*(?:is|was|tha|thi|hai|of)?\s*(?:₹|\$|€|£|rs\.?|inr|usd)?\s*(\d+(?:\.\d+)?)\s*(?:rupaye|rs\.?|inr|usd)?\s*(?:ka|ki|ke|tha|thi|the)?/iu,
      /(?:₹|\$|€|£|rs\.?|inr|usd)?\s*(\d+(?:\.\d+)?)\s*(?:rupaye|rs\.?|inr|usd)?\s+(?:total|in\s+total|sab\s+mila\s*(?:ke|kar)|milake|milakar|combined|all\s+together|kul)(?:\s*(?:ka|ki|ke|tha|thi|the|li|liya|liye))?/iu,
    ];
    for (const re of totalPatterns) {
      const m = working.match(re);
      if (m) {
        const val = Number(m[1]);
        if (Number.isFinite(val) && val > 0) {
          explicitTotalPrice = val;
          working = working.replace(m[0], ' ').replace(/\s+/g, ' ').trim();
          break;
        }
      }
    }
  }

  // 3) Extract explicit quantity + unit from remaining working text (e.g. "1 litre", "0.5 kg", "2 packets")
  let extractedQty: number | null = null;
  let extractedUnit: NormalizedUnitInfo | null = explicitUnitFromPriceCue;
  const qtyUnitRe = new RegExp(
    `(?<![\\p{L}\\p{M}\\p{N}])(\\d+(?:\\.\\d+)?)\\s*(${UNIT_PATTERN})(?![\\p{L}\\p{M}\\p{N}])`,
    'iu'
  );
  const qtyUnitMatch = working.match(qtyUnitRe);
  if (qtyUnitMatch) {
    const qVal = Number(qtyUnitMatch[1]);
    if (Number.isFinite(qVal) && qVal > 0) {
      extractedQty = qVal;
      extractedUnit = normalizeUnitWord(qtyUnitMatch[2]);
      working = working.replace(qtyUnitMatch[0], ' ').replace(/\s+/g, ' ').trim();
    }
  }

  // 4) Extract product item name from working text
  const rawItem = extractCleanItemText(working);
  const resolvedItem = rawItem ? resolveItemDisplayAndCanonical(rawItem) : null;
  const itemName = resolvedItem?.display || null;
  const canonicalItem = resolvedItem?.canonical || null;

  // 5) Inspect all remaining numeric tokens in `working` to separate PRICE tokens vs bare QUANTITY tokens
  const remainingTokens = collectNumberTokens(working);
  const priceValues: number[] = [];
  const bareQuantityValues: number[] = [];

  for (const tok of remainingTokens) {
    const before = working.slice(Math.max(0, tok.start - 20), tok.start);
    const after = working.slice(tok.end, Math.min(working.length, tok.end + 24));

    const hasCurrencyPrefix = /(?:₹|\$|€|£|\b(?:rs\.?|inr|usd))\s*$/i.test(before);
    const hasCurrencySuffix = /^\s*(?:rupaye|rs\.?|inr|usd|dollars?)\b/i.test(after);
    const hasPricePreCue = /\b(?:daam|dam|price|rate|cost|worth|for|at|@)\s*(?:is|was|tha|thi|hai)?\s*$/i.test(
      before
    );
    const hasPricePostCue = /^\s*(?:ka|ki|ke|mein|me|for|only|tha|thi|the|hua|hui|hue)\b/i.test(
      after
    );

    if (hasCurrencyPrefix || hasCurrencySuffix || hasPricePreCue || hasPricePostCue) {
      priceValues.push(tok.value);
      continue;
    }

    // Bare number with NO explicit currency word: decide quantity vs implicit price (e.g. "Chocolate 20" vs "Maine 1 milk liya")
    // Is there a product noun immediately AFTER this number (without currency cues)? -> Countable quantity!
    const afterCleanItem = extractCleanItemText(after);
    const beforeCleanItem = extractCleanItemText(before);

    if (afterCleanItem && !beforeCleanItem && tok.value <= 24) {
      // e.g. "Maine 1 milk liya", "3 chips liye", "2 chocolate ki li" (followed by item name!)
      bareQuantityValues.push(tok.value);
    } else if (beforeCleanItem && !afterCleanItem && tok.value >= 1) {
      // e.g. "Chocolate 20, milk 30 aur bread 40 liya" -> bare price after product!
      priceValues.push(tok.value);
    } else if (tok.value === 1 || tok.value === 0.5 || tok.value === 1.5 || tok.value === 2.5 || tok.value === 0.25) {
      bareQuantityValues.push(tok.value);
    } else {
      priceValues.push(tok.value);
    }
  }

  if (extractedQty === null && bareQuantityValues.length > 0) {
    extractedQty = bareQuantityValues[0];
  }

  // Infer countable unit ONLY when quantity was explicitly given and no unit word was provided
  let finalUnit: string | null = extractedUnit?.unit || null;
  const isMeasureUnit = Boolean(extractedUnit?.isMeasureUnit);
  if (!finalUnit && extractedQty !== null) {
    finalUnit = inferDefaultCountableUnit(canonicalItem);
  }

  // Must look like an expense/purchase phrase (unless explicit price/unitPrice/total was provided)
  const hasPurchaseOrPriceSignal =
    explicitUnitPrice !== null ||
    explicitTotalPrice !== null ||
    priceValues.length > 0 ||
    /(?:\b(?:spent|spend|paid|pay|bought|purchased|expense|expenses|kharch(?:a|e)?|kharid(?:a|i|e)?|liya|li|liye|laga(?:\s*(?:diye|diya|gaye|gaya))?)\b|₹|\$|€|£|लिया|ली|लिए|खर्च|खर्चा|खरीद)/iu.test(
      lower
    );

  if (!hasPurchaseOrPriceSignal) {
    return {
      status: 'not_expense',
      itemName: null,
      canonicalItem: null,
      quantity: null,
      unit: null,
      isMeasureUnit: false,
      unitPricePaise: null,
      unitPrice: null,
      totalAmountPaise: null,
      totalAmount: null,
      candidatePricePaise: null,
      priceMode: 'missing',
      clarificationQuestion: null,
      confidence: 0,
    };
  }

  // Guard: If no explicit purchase verb AND no currency/price cue, do not hijack generic numeric strings
  const hasExplicitCurrencyOrVerb =
    inheritedExpenseVerb ||
    explicitUnitPrice !== null ||
    explicitTotalPrice !== null ||
    /(?:₹|\$|€|£|\b(?:rupaye|rs\.?|inr|usd|spent|spend|paid|pay|bought|purchased|expense|expenses|kharch(?:a|e)?|kharid(?:a|i|e)?|liya|li|liye|tha|thi|the)\b|\d+(?:\.\d+)?\s*(?:ka|ki|ke)\b|लिया|ली|लिए|खर्च|खर्चा|खरीद)/iu.test(
      lower
    );

  if (!hasExplicitCurrencyOrVerb) {
    return {
      status: 'not_expense',
      itemName: null,
      canonicalItem: null,
      quantity: null,
      unit: null,
      isMeasureUnit: false,
      unitPricePaise: null,
      unitPrice: null,
      totalAmountPaise: null,
      totalAmount: null,
      candidatePricePaise: null,
      priceMode: 'missing',
      clarificationQuestion: null,
      confidence: 0,
    };
  }

  // CASE A & C: Explicit unit_price -> total_amount = quantity * unit_price (exact integer paise)
  if (explicitUnitPrice !== null && explicitUnitPrice > 0) {
    const effectiveQty = extractedQty ?? 1;
    const unitPricePaise = Math.round(explicitUnitPrice * 100);
    const totalAmountPaise = Math.round(effectiveQty * unitPricePaise);
    return {
      status: 'resolved',
      itemName,
      canonicalItem,
      quantity: effectiveQty,
      unit: finalUnit,
      isMeasureUnit,
      unitPricePaise,
      unitPrice: Number((unitPricePaise / 100).toFixed(2)),
      totalAmountPaise,
      totalAmount: Number((totalAmountPaise / 100).toFixed(2)),
      candidatePricePaise: null,
      priceMode: 'unit',
      clarificationQuestion: null,
      confidence: 0.97,
    };
  }

  // Explicit TOTAL price -> NEVER multiply!
  if (explicitTotalPrice !== null && explicitTotalPrice > 0) {
    const totalAmountPaise = Math.round(explicitTotalPrice * 100);
    return {
      status: 'resolved',
      itemName,
      canonicalItem,
      quantity: extractedQty,
      unit: finalUnit,
      isMeasureUnit,
      unitPricePaise: null,
      unitPrice: null,
      totalAmountPaise,
      totalAmount: Number((totalAmountPaise / 100).toFixed(2)),
      candidatePricePaise: null,
      priceMode: 'total',
      clarificationQuestion: null,
      confidence: 0.97,
    };
  }

  // CASE B: Zero price values -> NEVER interpret quantity 1 ("ek") as ₹1! Ask for price!
  if (priceValues.length === 0) {
    const qtyLabel =
      extractedQty !== null
        ? finalUnit
          ? `${extractedQty} ${pluralizeUnitForQuestion(finalUnit, extractedQty)}`
          : String(extractedQty)
        : '';
    const itemLabel = itemName || 'this item';
    const question = qtyLabel
      ? `How much did you pay for ${qtyLabel} of ${itemName || 'this item'}?`
      : `How much did you pay for ${itemLabel}?`;
    return {
      status: 'missing_price',
      itemName,
      canonicalItem,
      quantity: extractedQty,
      unit: finalUnit,
      isMeasureUnit,
      unitPricePaise: null,
      unitPrice: null,
      totalAmountPaise: null,
      totalAmount: null,
      candidatePricePaise: null,
      priceMode: 'missing',
      clarificationQuestion: question,
      confidence: 0.95,
    };
  }

  // Multiple bare prices left over in same clause -> let run-on splitter break into separate items
  if (priceValues.length > 1) {
    return {
      status: 'not_expense',
      itemName: null,
      canonicalItem: null,
      quantity: null,
      unit: null,
      isMeasureUnit: false,
      unitPricePaise: null,
      unitPrice: null,
      totalAmountPaise: null,
      totalAmount: null,
      candidatePricePaise: null,
      priceMode: 'missing',
      clarificationQuestion: null,
      confidence: 0,
    };
  }

  const singlePrice = priceValues[0];
  if (!Number.isFinite(singlePrice) || singlePrice <= 0 || singlePrice > 10_000_000) {
    return {
      status: 'not_expense',
      itemName: null,
      canonicalItem: null,
      quantity: null,
      unit: null,
      isMeasureUnit: false,
      unitPricePaise: null,
      unitPrice: null,
      totalAmountPaise: null,
      totalAmount: null,
      candidatePricePaise: null,
      priceMode: 'missing',
      clarificationQuestion: null,
      confidence: 0,
    };
  }

  const pricePaise = Math.round(singlePrice * 100);

  // CASE D: Ambiguity check -> quantity > 1 + single price + NO unit/total cue! Never silently assume!
  if (extractedQty !== null && extractedQty > 1) {
    const candidateTotal = Number((extractedQty * singlePrice).toFixed(2));
    const itemWord = itemName ? pluralizeItemForQuestion(itemName, extractedQty) : 'items';
    const question = isMeasureUnit && finalUnit
      ? `Did ${sym}${formatReadableAmount(singlePrice)} cover all ${extractedQty} ${pluralizeUnitForQuestion(finalUnit, extractedQty)} of ${itemName || 'this item'} in total, or was it ${sym}${formatReadableAmount(singlePrice)} per ${finalUnit} (${sym}${formatReadableAmount(candidateTotal)} total)?`
      : `Did ${sym}${formatReadableAmount(singlePrice)} cover all ${extractedQty} ${itemWord} in total, or was it ${sym}${formatReadableAmount(singlePrice)} each (${sym}${formatReadableAmount(candidateTotal)} total)?`;

    return {
      status: 'ambiguous_total_vs_each',
      itemName,
      canonicalItem,
      quantity: extractedQty,
      unit: finalUnit,
      isMeasureUnit,
      unitPricePaise: null,
      unitPrice: null,
      totalAmountPaise: null,
      totalAmount: null,
      candidatePricePaise: pricePaise,
      priceMode: 'ambiguous',
      clarificationQuestion: question,
      confidence: 0.95,
    };
  }

  // CASE E & F + normal single-unit expenses ("Ek litre milk 30 ka", "Aadha kilo potato 40 ka", "Milk 30 ka liya")
  return {
    status: 'resolved',
    itemName,
    canonicalItem,
    quantity: extractedQty,
    unit: finalUnit,
    isMeasureUnit,
    unitPricePaise: null,
    unitPrice: null,
    totalAmountPaise: pricePaise,
    totalAmount: Number((pricePaise / 100).toFixed(2)),
    candidatePricePaise: null,
    priceMode: 'total',
    clarificationQuestion: null,
    confidence: 0.96,
  };
}
