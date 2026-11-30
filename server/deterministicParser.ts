import {
  lookupCanonicalGrocery,
  lookupLexiconCategory,
  type RetrievedKnowledgeContext,
} from './knowledgeBase.ts';
import {
  formatPaiseAmount,
  parseLiveUtteranceDeterministically,
} from '../src/lib/liveCalculator.ts';
import type { AppLanguage } from '../src/types.ts';
import {
  isPriceModifierContinuationClause,
  mergeQuantityAndPriceClauses,
  resolveExpenseQuantityAndPrice,
  type PriceMode,
} from './quantityPriceResolver.ts';

export type SunioV2Intent =
  | 'record_expense'
  | 'create_reminder'
  | 'add_grocery_item'
  | 'remove_grocery_item'
  | 'complete_grocery_item'
  | 'lend_money'
  | 'record_repayment'
  | 'save_thought'
  | 'calculate'
  | 'query_expenses'
  | 'query_reminders'
  | 'query_grocery'
  | 'query_lent_money'
  | 'update_expense'
  | 'delete_expense'
  | 'complete_reminder'
  | 'undo_last_action'
  | 'general_chat'
  | 'unknown_or_clarify';

export type SunioV2Category =
  | 'Groceries'
  | 'Food'
  | 'Shopping'
  | 'Travel'
  | 'Bills'
  | 'Education'
  | 'Health'
  | 'Other';

export interface SunioV2ActionEntities {
  item_name?: string | null;
  canonical_item?: string | null;
  amount_paise?: number | null;
  unit_price_paise?: number | null;
  price_mode?: PriceMode | null;
  currency?: string | null;
  category?: SunioV2Category | null;
  quantity?: number | null;
  unit?: string | null;
  needed_on_local_date?: string | null;
  title?: string | null;
  due_at_local?: string | null;
  relative_minutes?: number | null;
  person?: string | null;
  content?: string | null;
  expression?: string | null;
  target_record_id?: string | null;
  correction_of_action_index?: number | null;
}

export interface SunioV2Action {
  intent: SunioV2Intent;
  entities: SunioV2ActionEntities;
  source_span: string;
  confidence: number;
  needs_clarification: boolean;
  clarification_question?: string | null;
}

export interface SunioV2ParserOutput {
  actions: SunioV2Action[];
  needs_clarification: boolean;
  clarification_question: string | null;
}

export interface DeterministicOperation {
  type:
    | 'expense_add'
    | 'expense_update'
    | 'expense_delete'
    | 'reminder_add'
    | 'reminder_complete'
    | 'reminder_update'
    | 'reminder_delete'
    | 'grocery_add'
    | 'grocery_remove'
    | 'grocery_complete'
    | 'grocery_update'
    | 'money_lent_add'
    | 'money_lent_repaid'
    | 'money_lent_update'
    | 'money_lent_delete'
    | 'thought_add'
    | 'thought_update'
    | 'thought_delete';
  targetId?: number;
  matchQuery?: string;
  item?: string;
  canonicalItem?: string;
  amount?: number;
  amountPaise?: number;
  unitPrice?: number;
  unitPricePaise?: number;
  priceMode?: PriceMode;
  unitQuantity?: number;
  quantityValue?: number;
  unit?: string;
  currency?: string;
  category?: string;
  date?: string;
  expense_time?: string;
  title?: string;
  due_at?: string;
  isAllDay?: boolean;
  quantity?: string;
  needed_date?: string;
  person?: string;
  content?: string;
  topic?: string;
  notes?: string;
}

export interface DeterministicParseResult {
  ruleLabel: string;
  transcript: string;
  reasoning: string;
  needsClarification: boolean;
  clarificationQuestion: string;
  replyText: string;
  conversationTitle: string;
  operations: DeterministicOperation[];
  v2Output: SunioV2ParserOutput;
  mathEquation?: string | null;
}

export interface RecentConversationActionHint {
  id: number;
  section: 'expenses' | 'reminders' | 'grocery' | 'money_lent' | 'thoughts';
  label: string;
  amountPaise?: number;
  date?: string;
  dueAt?: string;
}

export interface PendingClarificationHint {
  intentType: string;
  itemName?: string | null;
  canonicalItem?: string | null;
  category?: SunioV2Category | null;
  quantity?: number | null;
  unit?: string | null;
  amountPaise?: number | null;
  candidateAmountPaise?: number | null;
  priceMode?: PriceMode | null;
  currency?: string | null;
  person?: string | null;
  dueAtLocal?: string | null;
  relativeMinutes?: number | null;
  title?: string | null;
  question?: string | null;
}

const DEFAULT_INDIAN_TIMEZONE = 'Asia/Kolkata';

const CANONICAL_ITEM_MAP: Record<
  string,
  { display: string; canonical: string; category: SunioV2Category }
> = {
  aloo: { display: 'Potato', canonical: 'potato', category: 'Groceries' },
  alu: { display: 'Potato', canonical: 'potato', category: 'Groceries' },
  potato: { display: 'Potato', canonical: 'potato', category: 'Groceries' },
  potatoes: { display: 'Potato', canonical: 'potato', category: 'Groceries' },
  'आलू': { display: 'Potato', canonical: 'potato', category: 'Groceries' },
  'আলু': { display: 'Potato', canonical: 'potato', category: 'Groceries' },
  'బంగాళాదుంప': { display: 'Potato', canonical: 'potato', category: 'Groceries' },
  'ಆಲೂಗಡ್ಡೆ': { display: 'Potato', canonical: 'potato', category: 'Groceries' },
  matar: { display: 'Peas', canonical: 'peas', category: 'Groceries' },
  peas: { display: 'Peas', canonical: 'peas', category: 'Groceries' },
  'मटर': { display: 'Peas', canonical: 'peas', category: 'Groceries' },
  'মটরশুঁটি': { display: 'Peas', canonical: 'peas', category: 'Groceries' },
  'బఠానీ': { display: 'Peas', canonical: 'peas', category: 'Groceries' },
  'ಬಟಾಣಿ': { display: 'Peas', canonical: 'peas', category: 'Groceries' },
  tamatar: { display: 'Tomato', canonical: 'tomato', category: 'Groceries' },
  tomato: { display: 'Tomato', canonical: 'tomato', category: 'Groceries' },
  tomatoes: { display: 'Tomato', canonical: 'tomato', category: 'Groceries' },
  'टमाटर': { display: 'Tomato', canonical: 'tomato', category: 'Groceries' },
  'টমেটো': { display: 'Tomato', canonical: 'tomato', category: 'Groceries' },
  'టమాటా': { display: 'Tomato', canonical: 'tomato', category: 'Groceries' },
  'ಟೊಮೆಟೊ': { display: 'Tomato', canonical: 'tomato', category: 'Groceries' },
  pyaaz: { display: 'Onion', canonical: 'onion', category: 'Groceries' },
  pyaz: { display: 'Onion', canonical: 'onion', category: 'Groceries' },
  kanda: { display: 'Onion', canonical: 'onion', category: 'Groceries' },
  onion: { display: 'Onion', canonical: 'onion', category: 'Groceries' },
  onions: { display: 'Onion', canonical: 'onion', category: 'Groceries' },
  'प्याज': { display: 'Onion', canonical: 'onion', category: 'Groceries' },
  doodh: { display: 'Milk', canonical: 'milk', category: 'Groceries' },
  dudh: { display: 'Milk', canonical: 'milk', category: 'Groceries' },
  milk: { display: 'Milk', canonical: 'milk', category: 'Groceries' },
  'दूध': { display: 'Milk', canonical: 'milk', category: 'Groceries' },
  'দুধ': { display: 'Milk', canonical: 'milk', category: 'Groceries' },
  'పాలు': { display: 'Milk', canonical: 'milk', category: 'Groceries' },
  'ಹಾಲು': { display: 'Milk', canonical: 'milk', category: 'Groceries' },
  chocolate: { display: 'Chocolate', canonical: 'chocolate', category: 'Groceries' },
  chocolates: { display: 'Chocolate', canonical: 'chocolate', category: 'Groceries' },
  'चॉकलेट': { display: 'Chocolate', canonical: 'chocolate', category: 'Groceries' },
  bread: { display: 'Bread', canonical: 'bread', category: 'Groceries' },
  'ब्रेड': { display: 'Bread', canonical: 'bread', category: 'Groceries' },
  'রুটি': { display: 'Bread', canonical: 'bread', category: 'Groceries' },
  'బ్రెడ్': { display: 'Bread', canonical: 'bread', category: 'Groceries' },
  'ಬ್ರೆಡ್': { display: 'Bread', canonical: 'bread', category: 'Groceries' },
  ande: { display: 'Eggs', canonical: 'eggs', category: 'Groceries' },
  eggs: { display: 'Eggs', canonical: 'eggs', category: 'Groceries' },
  egg: { display: 'Eggs', canonical: 'eggs', category: 'Groceries' },
  chawal: { display: 'Rice', canonical: 'rice', category: 'Groceries' },
  rice: { display: 'Rice', canonical: 'rice', category: 'Groceries' },
  atta: { display: 'Wheat flour', canonical: 'wheat flour', category: 'Groceries' },
  aata: { display: 'Wheat flour', canonical: 'wheat flour', category: 'Groceries' },
  cheeni: { display: 'Sugar', canonical: 'sugar', category: 'Groceries' },
  chini: { display: 'Sugar', canonical: 'sugar', category: 'Groceries' },
  sugar: { display: 'Sugar', canonical: 'sugar', category: 'Groceries' },
  namak: { display: 'Salt', canonical: 'salt', category: 'Groceries' },
  salt: { display: 'Salt', canonical: 'salt', category: 'Groceries' },
  tel: { display: 'Cooking oil', canonical: 'cooking oil', category: 'Groceries' },
  oil: { display: 'Cooking oil', canonical: 'cooking oil', category: 'Groceries' },
  ghee: { display: 'Ghee', canonical: 'ghee', category: 'Groceries' },
  butter: { display: 'Butter', canonical: 'butter', category: 'Groceries' },
  makhan: { display: 'Butter', canonical: 'butter', category: 'Groceries' },
  paneer: { display: 'Paneer', canonical: 'paneer', category: 'Groceries' },
  dahi: { display: 'Curd', canonical: 'curd', category: 'Groceries' },
  curd: { display: 'Curd', canonical: 'curd', category: 'Groceries' },
  'garam masala': { display: 'Garam masala', canonical: 'garam masala', category: 'Groceries' },
  masala: { display: 'Masala', canonical: 'masala', category: 'Groceries' },
  dhaniya: { display: 'Coriander', canonical: 'coriander', category: 'Groceries' },
  dhania: { display: 'Coriander', canonical: 'coriander', category: 'Groceries' },
  haldi: { display: 'Turmeric', canonical: 'turmeric', category: 'Groceries' },
  jeera: { display: 'Cumin', canonical: 'cumin', category: 'Groceries' },
  adrak: { display: 'Ginger', canonical: 'ginger', category: 'Groceries' },
  lahsun: { display: 'Garlic', canonical: 'garlic', category: 'Groceries' },
  gobhi: { display: 'Cauliflower', canonical: 'cauliflower', category: 'Groceries' },
  palak: { display: 'Spinach', canonical: 'spinach', category: 'Groceries' },
  bhindi: { display: 'Okra', canonical: 'okra', category: 'Groceries' },
  baingan: { display: 'Eggplant', canonical: 'eggplant', category: 'Groceries' },
  gajar: { display: 'Carrots', canonical: 'carrots', category: 'Groceries' },
  'shimla mirch': { display: 'Capsicum', canonical: 'capsicum', category: 'Groceries' },
  mirch: { display: 'Chillies', canonical: 'chillies', category: 'Groceries' },
  nimbu: { display: 'Lemons', canonical: 'lemons', category: 'Groceries' },
  kela: { display: 'Bananas', canonical: 'bananas', category: 'Groceries' },
  seb: { display: 'Apples', canonical: 'apples', category: 'Groceries' },
  'chai patti': { display: 'Tea leaves', canonical: 'tea leaves', category: 'Groceries' },
  sabzi: { display: 'Vegetables', canonical: 'vegetables', category: 'Groceries' },
  sabji: { display: 'Vegetables', canonical: 'vegetables', category: 'Groceries' },
  chai: { display: 'Tea', canonical: 'tea', category: 'Food' },
  tea: { display: 'Tea', canonical: 'tea', category: 'Food' },
  coffee: { display: 'Coffee', canonical: 'coffee', category: 'Food' },
  kapde: { display: 'Clothes', canonical: 'clothes', category: 'Shopping' },
  kapda: { display: 'Clothes', canonical: 'clothes', category: 'Shopping' },
  clothes: { display: 'Clothes', canonical: 'clothes', category: 'Shopping' },
  dawai: { display: 'Medicine', canonical: 'medicine', category: 'Health' },
  dava: { display: 'Medicine', canonical: 'medicine', category: 'Health' },
  medicine: { display: 'Medicine', canonical: 'medicine', category: 'Health' },
  chips: { display: 'Chips', canonical: 'chips', category: 'Groceries' },
  biscuit: { display: 'Biscuit', canonical: 'biscuit', category: 'Groceries' },
  biscuits: { display: 'Biscuits', canonical: 'biscuits', category: 'Groceries' },
  namkeen: { display: 'Namkeen', canonical: 'namkeen', category: 'Groceries' },
  kurkure: { display: 'Kurkure', canonical: 'kurkure', category: 'Groceries' },
  noodles: { display: 'Noodles', canonical: 'noodles', category: 'Groceries' },
  maggi: { display: 'Maggi', canonical: 'maggi', category: 'Groceries' },
  snack: { display: 'Snacks', canonical: 'snacks', category: 'Food' },
  snacks: { display: 'Snacks', canonical: 'snacks', category: 'Food' },
  samosa: { display: 'Samosa', canonical: 'samosa', category: 'Food' },
  juice: { display: 'Juice', canonical: 'juice', category: 'Food' },
  petrol: { display: 'Petrol', canonical: 'petrol', category: 'Travel' },
  diesel: { display: 'Diesel', canonical: 'diesel', category: 'Travel' },
  auto: { display: 'Auto', canonical: 'auto', category: 'Travel' },
  cab: { display: 'Cab', canonical: 'cab', category: 'Travel' },
  metro: { display: 'Metro', canonical: 'metro', category: 'Travel' },
};

const EXPENSE_CATEGORY_MAP: Array<{ re: RegExp; category: SunioV2Category }> = [
  {
    re: /\b(?:petrol|diesel|fuel|auto|cab|taxi|uber|ola|rapido|metro|bus|train|ticket|toll|parking|rickshaw|kiraya)\b/i,
    category: 'Travel',
  },
  {
    re: /\b(?:chocolate|chocolates|chips|biscuits?|namkeen|kurkure|maggi|noodles|milk|doodh|dudh|bread|egg|eggs|ande|aloo|alu|potato|potatoes|tomato|tomatoes|tamatar|matar|peas|onion|onions|pyaaz|pyaz|sabzi|sabji|grocery|groceries|rice|chawal|atta|aata|sugar|cheeni|salt|namak|oil|ghee|paneer|curd|dahi|butter|fruits?|vegetables?|masala|kirana|चॉकलेट|दूध|আलू|আলু|দুধ|রুটি|পাలు|బ్రెడ్|ಹಾಲು|ಬ್ರೆಡ್)\b/iu,
    category: 'Groceries',
  },
  {
    re: /\b(?:coffee|chai|tea|snacks?|cake|pizza|burger|biryani|lunch|dinner|breakfast|nashta|samosa|momos|juice|water|ice cream|sweet|mithai|restaurant|hotel|zomato|swiggy|khana|food)\b/i,
    category: 'Food',
  },
  {
    re: /\b(?:medicine|dawai|dava|tablet|doctor|clinic|hospital|pharmacy|chemist|checkup|health)\b/i,
    category: 'Health',
  },
  {
    re: /\b(?:bill|electricity|bijli|water bill|gas|cylinder|recharge|wifi|internet|broadband|rent|maintenance|mobile)\b/i,
    category: 'Bills',
  },
  {
    re: /\b(?:book|books|notebook|pen|course|tuition|fees|school|college|exam|assignment)\b/i,
    category: 'Education',
  },
  {
    re: /\b(?:shirt|shoes|clothes|kapde|kapda|dress|shopping|amazon|flipkart|myntra|bag|watch)\b/i,
    category: 'Shopping',
  },
];

export const CANONICAL_EXPENSE_UI_CATEGORIES = [
  'Food & Dining',
  'Transport',
  'Groceries',
  'Utilities',
  'Shopping',
  'Health',
  'Entertainment',
  'Other',
] as const;

export function normalizeV2Category(rawCategory?: string | null): SunioV2Category {
  const lower = (rawCategory || '').trim().toLowerCase();
  if (!lower) return 'Other';
  if (lower === 'groceries' || lower === 'grocery' || lower === 'dairy' || lower === 'kirana') {
    return 'Groceries';
  }
  if (
    lower === 'food' ||
    lower === 'food & dining' ||
    lower === 'dining' ||
    lower === 'restaurant' ||
    lower === 'cafe'
  ) {
    return 'Food';
  }
  if (lower === 'shopping' || lower === 'clothes' || lower === 'clothing') return 'Shopping';
  if (
    lower === 'travel' ||
    lower === 'transport' ||
    lower === 'transportation' ||
    lower === 'commute'
  ) {
    return 'Travel';
  }
  if (lower === 'bills' || lower === 'utilities' || lower === 'bill' || lower === 'rent') {
    return 'Bills';
  }
  if (lower === 'education') return 'Education';
  if (lower === 'health' || lower === 'healthcare' || lower === 'medical' || lower === 'medicine') {
    return 'Health';
  }
  return 'Other';
}

export function normalizeExpenseUiCategory(
  rawCategory?: string | null,
  itemHint?: string | null
): string {
  const trimmed = (rawCategory || '').trim();
  const lower = trimmed.toLowerCase();

  if (lower) {
    if (
      lower === 'groceries' ||
      lower === 'grocery' ||
      lower === 'dairy' ||
      lower === 'produce' ||
      lower === 'vegetables' ||
      lower === 'fruits' ||
      lower === 'kirana' ||
      lower === 'supermarket' ||
      lower === 'provisions'
    ) {
      return 'Groceries';
    }
    if (
      lower === 'food' ||
      lower === 'food & dining' ||
      lower === 'food and dining' ||
      lower === 'dining' ||
      lower === 'restaurant' ||
      lower === 'cafe' ||
      lower === 'coffee' ||
      lower === 'tea' ||
      lower === 'chai' ||
      lower === 'snacks' ||
      lower === 'snack' ||
      lower === 'meals'
    ) {
      return 'Food & Dining';
    }
    if (
      lower === 'transport' ||
      lower === 'transportation' ||
      lower === 'travel' ||
      lower === 'commute' ||
      lower === 'cab' ||
      lower === 'taxi' ||
      lower === 'fuel' ||
      lower === 'petrol' ||
      lower === 'diesel' ||
      lower === 'metro'
    ) {
      return 'Transport';
    }
    if (
      lower === 'utilities' ||
      lower === 'bills' ||
      lower === 'bill' ||
      lower === 'electricity' ||
      lower === 'water' ||
      lower === 'internet' ||
      lower === 'wifi' ||
      lower === 'broadband' ||
      lower === 'recharge' ||
      lower === 'rent'
    ) {
      return 'Utilities';
    }
    if (
      lower === 'shopping' ||
      lower === 'clothes' ||
      lower === 'clothing' ||
      lower === 'apparel' ||
      lower === 'electronics'
    ) {
      return 'Shopping';
    }
    if (
      lower === 'health' ||
      lower === 'healthcare' ||
      lower === 'medical' ||
      lower === 'medicine' ||
      lower === 'pharmacy'
    ) {
      return 'Health';
    }
    if (
      lower === 'entertainment' ||
      lower === 'movie' ||
      lower === 'movies' ||
      lower === 'cinema' ||
      lower === 'streaming' ||
      lower === 'gaming'
    ) {
      return 'Entertainment';
    }
    if (lower === 'education' || lower === 'other') {
      return 'Other';
    }
  }

  if (itemHint && itemHint.trim()) {
    const inferred = inferExpenseCategoryV2(itemHint.trim());
    if (inferred !== 'Other') {
      return mapV2CategoryToUiCategory(inferred);
    }
  }

  return 'Other';
}

export function mapV2CategoryToUiCategory(cat?: string | null): string {
  const lower = (cat || '').trim().toLowerCase();
  if (
    lower === 'entertainment' ||
    lower === 'movie' ||
    lower === 'movies' ||
    lower === 'cinema' ||
    lower === 'streaming' ||
    lower === 'gaming'
  ) {
    return 'Entertainment';
  }
  const v2 = normalizeV2Category(cat);
  switch (v2) {
    case 'Food':
      return 'Food & Dining';
    case 'Travel':
      return 'Transport';
    case 'Bills':
      return 'Utilities';
    case 'Education':
      return 'Other';
    default:
      return v2;
  }
}

function inferExpenseCategoryV2(item: string | null, kbCategory?: string | null): SunioV2Category {
  if (!item) return 'Other';
  for (const rule of EXPENSE_CATEGORY_MAP) {
    if (rule.re.test(item)) return rule.category;
  }
  const canonicalHit = CANONICAL_ITEM_MAP[item.trim().toLowerCase()];
  if (canonicalHit) return canonicalHit.category;
  const lexCat = lookupLexiconCategory(item);
  if (lexCat) return normalizeV2Category(lexCat);
  if (kbCategory) return normalizeV2Category(kbCategory);
  return 'Other';
}

function titleCase(str: string): string {
  const clean = str.trim().replace(/\s+/g, ' ');
  if (!clean) return '';
  return clean.charAt(0).toUpperCase() + clean.slice(1);
}

function normalizeAsrCurrencyTerms(text: string): string {
  return text
    .replace(
      /(?<![\p{L}\p{M}\p{N}])(?:rupiece|rupice|rupies|rupes|rupiya|rupaiya|rupaiye|rupay)(?![\p{L}\p{M}\p{N}])/giu,
      'rupaye'
    )
    .replace(/(?:रुपिया|रुपया|रूपये|रूपए)/gu, 'रुपये');
}

function normalizeIndicDigits(text: string): string {
  const ranges: Array<[number, number]> = [
    [0x0966, 0x096f], // Devanagari
    [0x09e6, 0x09ef], // Bengali
    [0x0c66, 0x0c6f], // Telugu
    [0x0ce6, 0x0cef], // Kannada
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

const HINGLISH_HUNDRED_ONES: Record<string, number> = {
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
  six: 6,
  saat: 7,
  seven: 7,
  aath: 8,
  eight: 8,
  nau: 9,
  nine: 9,
};

export function replaceNumberWords(text: string): string {
  const withDigits = normalizeIndicDigits(text)
    .replace(/\b(?:one|1)\s+and\s+(?:a\s+)?half\b/gi, '1.5')
    .replace(/\b(?:two|2)\s+and\s+(?:a\s+)?half\b/gi, '2.5')
    .replace(
      /(?<![\p{L}\p{M}\p{N}])(\d+(?:\.\d+)?)\s*k(?![\p{L}\p{M}\p{N}])/giu,
      (_, n) => String(Math.round(Number(n) * 1000))
    )
    .replace(
      /(?<![\p{L}\p{M}\p{N}])(ek|one|do|two|teen|three|char|chaar|four|paanch|panch|five|chhe|che|six|saat|seven|aath|eight|nau|nine)\s+(sau|hundred|hazaar|hazar|thousand)(?![\p{L}\p{M}\p{N}])/giu,
      (_, nWord: string, multWord: string) => {
        const base = HINGLISH_HUNDRED_ONES[nWord.toLowerCase()];
        if (!base) return `${nWord} ${multWord}`;
        const mult = /haza+r|thousand/i.test(multWord) ? 1000 : 100;
        return String(base * mult);
      }
    );
  const map: Record<string, string> = {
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
    ikkes: '21',
    baees: '22',
    pachees: '25',
    pachhees: '25',
    pachis: '25',
    tees: '30',
    thirty: '30',
    chalis: '40',
    chaalis: '40',
    forty: '40',
    paitalis: '45',
    pachas: '50',
    pachaas: '50',
    fifty: '50',
    pachpan: '55',
    sath: '60',
    saath: '60',
    sixty: '60',
    sattar: '70',
    seventy: '70',
    pachhattar: '75',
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
    आधा: '0.5',
    डेढ़: '1.5',
    ढाई: '2.5',
    बीस: '20',
    तीस: '30',
    चालीस: '40',
    पचास: '50',
    साठ: '60',
    सत्तर: '70',
    अस्सी: '80',
    नब्बे: '90',
    सौ: '100',
    চার: '4',
    পাঁচ: '5',
    দশ: '10',
    একটা: '1',
    একটি: '1',
    ఒక: '1',
    రెండు: '2',
    ಒಂದು: '1',
    ಎರಡು: '2',
  };
  let lastToken = '';
  return withDigits.replace(
    /(?<![\p{L}\p{M}\p{N}])([\p{L}\p{M}]+)(?![\p{L}\p{M}\p{N}])/gu,
    (w, _word: string, offset: number, full: string) => {
      const prevSlice = full.slice(Math.max(0, offset - 16), offset);
      const prevMatch = prevSlice.match(/([\p{L}\p{M}]+)\s+$/u);
      lastToken = prevMatch ? prevMatch[1].toLowerCase() : '';
      const lower = w.toLowerCase();
      if (
        lower === 'do' &&
        /^(?:kar|jod|ghata|kam|daal|dal|hata|nikal|nikaal|badal|change|update|edit|delete|remove|cancel|set|add|minus|multiply|divide|laga|bhej|de|le|rakh|bata|likh|tick)$/i.test(
          lastToken
        )
      ) {
        return w;
      }
      return map[lower] ?? w;
    }
  );
}

export function getTimezoneOffsetMinutes(timezone: string, atDate: Date = new Date()): number {
  try {
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone: timezone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hour12: false,
    }).formatToParts(atDate);
    const get = (type: string) => Number(parts.find((p) => p.type === type)?.value || '0');
    let hour = get('hour');
    if (hour === 24) hour = 0;
    const wallUtcMs = Date.UTC(
      get('year'),
      get('month') - 1,
      get('day'),
      hour,
      get('minute'),
      get('second')
    );
    return Math.round((atDate.getTime() - wallUtcMs) / 60000);
  } catch {
    return -330;
  }
}

export function resolveTimezoneContext(params: {
  requestedTimezone?: string;
  requestedOffsetMinutes?: number;
  profileTimezone?: string;
  now?: Date;
}): {
  timezone: string;
  timezoneOffsetMinutes: number;
  todayYmd: string;
  localTimeHm: string;
} {
  const now = params.now || new Date();
  const reqTz = params.requestedTimezone?.trim();
  const profTz = params.profileTimezone?.trim() || DEFAULT_INDIAN_TIMEZONE;

  const candidateTz =
    reqTz && reqTz.toUpperCase() !== 'UTC'
      ? reqTz
      : profTz.toUpperCase() !== 'UTC'
      ? profTz
      : DEFAULT_INDIAN_TIMEZONE;

  let timezone = candidateTz;
  let validIana = false;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: timezone }).format(now);
    validIana = true;
  } catch {
    timezone = DEFAULT_INDIAN_TIMEZONE;
    validIana = true;
  }

  const timezoneOffsetMinutes = validIana
    ? getTimezoneOffsetMinutes(timezone, now)
    : typeof params.requestedOffsetMinutes === 'number'
    ? params.requestedOffsetMinutes
    : -330;

  const localDate = new Date(now.getTime() - timezoneOffsetMinutes * 60 * 1000);
  const todayYmd = localDate.toISOString().slice(0, 10);
  const localTimeHm = localDate.toISOString().slice(11, 16);

  return { timezone, timezoneOffsetMinutes, todayYmd, localTimeHm };
}

export function shiftLocalYmd(todayYmd: string, dayOffset: number): string {
  const [y, m, d] = todayYmd.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + dayOffset));
  return dt.toISOString().slice(0, 10);
}

export function resolveLocalDateTimeToIso(
  dueAtLocal: string,
  timezoneOffsetMinutes: number,
  nowMs: number = Date.now()
): string | null {
  const raw = dueAtLocal.trim();
  if (!raw) return null;
  const localNow = new Date(nowMs - timezoneOffsetMinutes * 60 * 1000);
  const todayYmd = localNow.toISOString().slice(0, 10);

  const relWord = raw.match(/^(today|tomorrow|kal|aaj|parson)\s+(\d{1,2}):(\d{2})(?:\s*(am|pm))?$/i);
  if (relWord) {
    const dayWord = relWord[1].toLowerCase();
    let hour = Number(relWord[2]);
    const min = Number(relWord[3]);
    const mer = (relWord[4] || '').toLowerCase();
    if (mer === 'pm' && hour < 12) hour += 12;
    if (mer === 'am' && hour === 12) hour = 0;
    const offset =
      dayWord === 'tomorrow' || dayWord === 'kal' ? 1 : dayWord === 'parson' ? 2 : 0;
    const targetYmd = shiftLocalYmd(todayYmd, offset);
    const [y, m, d] = targetYmd.split('-').map(Number);
    const utcMs = Date.UTC(y, m - 1, d, hour, min, 0, 0) + timezoneOffsetMinutes * 60 * 1000;
    return new Date(utcMs).toISOString();
  }

  const ymdTime = raw.match(/^(\d{4}-\d{2}-\d{2})[T\s](\d{1,2}):(\d{2})(?::(\d{2}))?$/);
  if (ymdTime) {
    const [y, m, d] = ymdTime[1].split('-').map(Number);
    const hour = Number(ymdTime[2]);
    const min = Number(ymdTime[3]);
    const sec = ymdTime[4] ? Number(ymdTime[4]) : 0;
    const utcMs = Date.UTC(y, m - 1, d, hour, min, sec, 0) + timezoneOffsetMinutes * 60 * 1000;
    return new Date(utcMs).toISOString();
  }

  const parsedMs = Date.parse(raw);
  if (!Number.isNaN(parsedMs)) {
    return new Date(parsedMs).toISOString();
  }
  return null;
}

export function parseSmartReminderTime(
  text: string,
  timezoneOffsetMinutes: number,
  nowMs: number = Date.now()
): string | null {
  const details = parseSmartReminderDetails(text, timezoneOffsetMinutes, nowMs);
  return details ? details.dueIso : null;
}

export function parseSmartReminderDetails(
  text: string,
  timezoneOffsetMinutes: number,
  nowMs: number = Date.now()
): { dueIso: string; dueAtLocal: string; relativeMinutes: number | null } | null {
  const normalized = replaceNumberWords(text);

  const relSec = normalized.match(
    /(?:(?:after|in)\s+)?(\d+(?:\.\d+)?)\s*(?:seconds?|secs?)(?:\s+(?:baad|later|from\s+now|mein|me))?/i
  );
  if (
    relSec &&
    (/(?:\b(?:after|in|later|baad|from\s+now)\b)/i.test(normalized) ||
      /(?:बाद|পরে|తర్వాత|ನಂತರ)/u.test(normalized))
  ) {
    const secs = Number(relSec[1]);
    if (Number.isFinite(secs) && secs >= 5 && secs <= 86400) {
      const targetMs = nowMs + Math.round(secs * 1000);
      const localDt = new Date(targetMs - timezoneOffsetMinutes * 60 * 1000);
      return {
        dueIso: new Date(targetMs).toISOString(),
        dueAtLocal: localDt.toISOString().slice(0, 16).replace('T', ' '),
        relativeMinutes: Math.max(1, Math.round(secs / 60)),
      };
    }
  }

  const relMin = normalized.match(
    /(?:(?:after|in)\s+)?(\d+(?:\.\d+)?)\s*(?:minutes?|mins?|min|मिनट|মিনিট|నిమిష|ನಿಮಿಷ)(?:\s+(?:baad|later|from\s+now|mein|me|बाद|পরে|తర్వాత|ನಂತರ))?/iu
  );
  if (
    relMin &&
    (/(?:\b(?:after|in|later|baad|from\s+now)\b)/i.test(normalized) ||
      /(?:बाद|পরে|తర్వాత|ನಂತರ)/u.test(normalized))
  ) {
    const mins = Number(relMin[1]);
    if (Number.isFinite(mins) && mins > 0 && mins <= 10080) {
      const targetMs = nowMs + Math.round(mins * 60 * 1000);
      const localDt = new Date(targetMs - timezoneOffsetMinutes * 60 * 1000);
      return {
        dueIso: new Date(targetMs).toISOString(),
        dueAtLocal: localDt.toISOString().slice(0, 16).replace('T', ' '),
        relativeMinutes: Math.round(mins),
      };
    }
  }

  const relHr = normalized.match(
    /(?:(?:after|in)\s+)?(\d+(?:\.\d+)?)\s*(?:hours?|hrs?|hr|ghante?|ghanta|घंटे|घंटा|ঘণ্টা|గంట|ಗಂಟೆ)(?:\s+(?:baad|later|from\s+now|mein|me|बाद|পরে|తర్వాత|ನಂತರ))?/iu
  );
  if (
    relHr &&
    (/(?:\b(?:after|in|later|baad|from\s+now)\b)/i.test(normalized) ||
      /(?:बाद|পরে|తర్వాత|ನಂತರ)/u.test(normalized))
  ) {
    const hrs = Number(relHr[1]);
    if (Number.isFinite(hrs) && hrs > 0 && hrs <= 168) {
      const mins = Math.round(hrs * 60);
      const targetMs = nowMs + mins * 60 * 1000;
      const localDt = new Date(targetMs - timezoneOffsetMinutes * 60 * 1000);
      return {
        dueIso: new Date(targetMs).toISOString(),
        dueAtLocal: localDt.toISOString().slice(0, 16).replace('T', ' '),
        relativeMinutes: mins,
      };
    }
  }

  if (/\b(?:aadha|half)\s+(?:ghanta|hour)\s*(?:baad|later)?\b/i.test(normalized)) {
    const targetMs = nowMs + 30 * 60 * 1000;
    const localDt = new Date(targetMs - timezoneOffsetMinutes * 60 * 1000);
    return {
      dueIso: new Date(targetMs).toISOString(),
      dueAtLocal: localDt.toISOString().slice(0, 16).replace('T', ' '),
      relativeMinutes: 30,
    };
  }

  // Reject quantity/weight/currency numbers from being mistaken for clock hours ("1 kilo", "20 rupaye")
  const cleanedForClock = normalized.replace(
    /\b\d+(?:\.\d+)?\s*(?:kilo|kilograms?|kgs?|grams?|gm|g|litres?|liters?|ltrs?|packets?|packs?|pieces?|pcs?|dozens?|bottles?|rupaye|rupees?|rs\.?|inr|usd|किलो|ग्राम|लीटर|पैकेट|रुपये|টাকা|రూపాయలు|ರೂಪಾಯಿ)\b/giu,
    ' '
  );

  const timeMatch = cleanedForClock.match(
    /(?:^|\s)(?:(at|subah|shaam|sham|raat|dopahar|morning|evening|night|afternoon|सुबह|शाम|रात|সকাল|সন্ধ্যা|রাত|ఉదయం|సాయంత్రం|రాత్రి|ಬೆಳಿಗ್ಗೆ|ಸಂಜೆ|ರಾತ್ರಿ)\s+)?(\d{1,2})(?::(\d{2}))?\s*(am|pm|baje|o'clock|बजे|টায়|টায়|గంటలకు|ಗಂಟೆಗೆ)?(?=$|\s|[.,!?।])/iu
  );
  if (!timeMatch) return null;

  const preCue = (timeMatch[1] || '').toLowerCase();
  let hour = Number(timeMatch[2]);
  const minute = timeMatch[3] ? Number(timeMatch[3]) : 0;
  const meridiem = (timeMatch[4] || '').toLowerCase();
  if (!Number.isFinite(hour) || hour > 23 || minute > 59) return null;

  const hasExplicitTimeIndicator = Boolean(meridiem) || Boolean(preCue) || Boolean(timeMatch[3]);
  if (!hasExplicitTimeIndicator) return null;

  if (meridiem === 'pm' && hour < 12) hour += 12;
  else if (meridiem === 'am' && hour === 12) hour = 0;
  else if (!meridiem || ['baje', 'बजे', 'টায়', 'টায়', 'గంటలకు', 'ಗಂಟೆಗೆ'].includes(meridiem)) {
    if (
      /(?:\b(?:shaam|sham|evening|raat|night)\b|शाम|रात|সন্ধ্যা|রাত|సాయంత్రం|రాత్రి|ಸಂಜೆ|ರಾತ್ರಿ)/iu.test(
        normalized
      ) &&
      hour < 12
    ) {
      hour += 12;
    } else if (
      /(?:\b(?:afternoon|dopahar)\b|दोपहर|দুপুর|మధ్యాహ్నం|ಮಧ್ಯಾಹ್ನ)/iu.test(normalized) &&
      hour >= 1 &&
      hour <= 6
    ) {
      hour += 12;
    }
  }

  let dayOffset = 0;
  if (/(?:\b(?:parson|day after tomorrow)\b|परसों|পরশু)/iu.test(normalized)) dayOffset = 2;
  else if (/(?:\b(?:kal|tomorrow)\b|कल|কাল|రేపు|ನಾಳೆ)/iu.test(normalized)) dayOffset = 1;

  const localNow = new Date(nowMs - timezoneOffsetMinutes * 60 * 1000);
  const localTargetUtcMs = Date.UTC(
    localNow.getUTCFullYear(),
    localNow.getUTCMonth(),
    localNow.getUTCDate() + dayOffset,
    hour,
    minute,
    0,
    0
  );
  let targetUtcMs = localTargetUtcMs + timezoneOffsetMinutes * 60 * 1000;
  if (dayOffset === 0 && targetUtcMs <= nowMs) {
    targetUtcMs += 24 * 60 * 60 * 1000;
  }
  const localResult = new Date(targetUtcMs - timezoneOffsetMinutes * 60 * 1000);
  return {
    dueIso: new Date(targetUtcMs).toISOString(),
    dueAtLocal: localResult.toISOString().slice(0, 16).replace('T', ' '),
    relativeMinutes: null,
  };
}

function cleanReminderTitle(raw: string): string {
  let cleaned = replaceNumberWords(raw)
    .replace(/^(?:please\s+)?(?:sunio\s+)?remind\s+me\s+(?:to\s+)?/i, '')
    .replace(
      /(?<![\p{L}\p{M}\p{N}])(?:(?:after|in)\s+\d+(?:\.\d+)?\s*(?:seconds?|secs?|minutes?|mins?|hours?|hrs?)|\d+(?:\.\d+)?\s*(?:seconds?|secs?|minutes?|mins?|hours?|hrs?|ghante?|ghanta)\s*(?:baad|later|mein|me)?)(?![\p{L}\p{M}\p{N}])/giu,
      ''
    )
    .replace(
      /(?<![\p{L}\p{M}\p{N}])(?:at\s+\d{1,2}(?::\d{2})?\s*(?:am|pm)?|\d{1,2}(?::\d{2})?\s*(?:am|pm|baje|o'clock|बजे|টায়|টায়|గంటలకు|ಗಂಟೆಗೆ))(?![\p{L}\p{M}\p{N}])/giu,
      ''
    )
    .replace(
      /(?<![\p{L}\p{M}\p{N}])(?:tomorrow|today|day after tomorrow|kal|aaj|parson|subah|shaam|sham|raat|dopahar|morning|evening|night|afternoon|baad|mujhe|mujhko|yaad\s*dila\s*dena|yaad\s*dilana|yaad\s*dilao|yaad\s*karana|yaad\s*rakhna|reminder\s*(?:laga\s*(?:dijiye|dena|diyo|karo|do|de)|set\s*kar(?:\s*(?:dena|do|de))?|rakh(?:\s*(?:dena|do|de))?)|alarm\s*(?:laga\s*(?:dijiye|dena|diyo|karo|do|de)|set\s*kar(?:\s*(?:dena|do|de))?)|reminder|alarm|laga\s*(?:dijiye|dena|diyo|karo|do|de)|leni\s*hai|lena\s*hai|karna\s*hai|karni\s*hai|hai|dena|कल|आज|सुबह|शाम|रात|याद\s*दिला(?:ना|ओ|\s*देना)?|কাল|আজ|সকাল|সন্ধ্যা|রাত|মনে\s*করিয়ে\s*দিও|రేపు|ఈరోజు|ఉదయం|సాయంత్రం|రాత్రి|గుర్తు\s*చేయి|ನಾಳೆ|ಇಂದು|ಬೆಳಿಗ್ಗೆ|ಸಂಜೆ|ರಾತ್ರಿ|ನೆನಪಿಸು)(?![\p{L}\p{M}\p{N}])/giu,
      ''
    )
    .replace(
      /(?<![\p{L}\p{M}\p{N}])(?:to|for|ko|ka|ki|ke|mein|me|pe|par|mere\s*liye|mera|meri|apne\s*liye|for\s*me|ek|a|an|usko|usse|unko|unhe|isko|isse|ye|yeh|woh|wo|him|her|them|that|it|उसको|उसे|उनको|उन्हें|इसको|इसे|वह|यह)(?![\p{L}\p{M}\p{N}])/giu,
      ' '
    )
    .replace(/[.,!?;:।]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  const lower = cleaned.toLowerCase();
  if (lower === 'medicine' || lower === 'dawai' || lower === 'dava' || lower === 'दवाई' || lower === 'ওষুধ' || lower === 'మందు' || lower === 'ಔಷಧಿ') {
    cleaned = 'Take medicine';
  } else if (lower === 'assignment submit' || lower === 'submit assignment' || lower === 'assignment submit karna') {
    cleaned = 'Submit assignment';
  } else if (lower === 'call' || lower === 'call karna' || lower === 'make call' || lower === 'make a call') {
    cleaned = 'Make a call';
  } else if (lower === 'uthna' || lower === 'uthne' || lower === 'wake' || lower === 'wake up') {
    cleaned = 'Wake up';
  }

  if (
    cleaned.length < 2 ||
    /^(?:reminder|alarm|task|something|kuch|mere\s*liye|for\s*me|usko|usse|unko|unhe|isko|isse|that|it)$/i.test(cleaned)
  ) {
    return '';
  }
  return titleCase(cleaned);
}

function canonicalizeItem(rawName: string): {
  display: string;
  canonical: string;
  category: SunioV2Category;
} {
  const clean = rawName
    .trim()
    .replace(/^(?:of|ka|ki|ke)\s+/i, '')
    .replace(/\s+(?:bhi|also|please)$/i, '')
    .replace(/[.,!?;:।]+$/g, '')
    .trim();
  const lower = clean.toLowerCase();
  const mapHit = CANONICAL_ITEM_MAP[lower];
  if (mapHit) return mapHit;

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
    return {
      display: normalizedDisplay,
      canonical: normalizedDisplay.toLowerCase(),
      category: normalizeV2Category(kbHit.category),
    };
  }

  const display = titleCase(clean);
  return {
    display,
    canonical: clean.toLowerCase(),
    category: inferExpenseCategoryV2(display),
  };
}

function extractQuantityAndItemFromGrocerySegment(seg: string): {
  quantity: number | null;
  unit: string | null;
  quantityText: string;
  itemText: string;
} {
  let working = replaceNumberWords(seg).trim();
  let quantity: number | null = null;
  let unit: string | null = null;
  let quantityText = '';

  if (/\b(?:aadha|adha|half)\s*(?:kilo|kg|kilogram|kilograms|litre|liter|ltr|l)?\b/i.test(working)) {
    const isLitre = /\b(?:aadha|adha|half)\s*(?:litre|liter|ltr|l)\b/i.test(working);
    const isKg = /\b(?:aadha|adha|half)\s*(?:kilo|kg|kilogram|kilograms)\b/i.test(working);
    quantity = 0.5;
    unit = isLitre ? 'L' : isKg ? 'kg' : null;
    quantityText = unit ? `0.5 ${unit}` : '0.5';
    working = working.replace(
      /\b(?:aadha|adha|half)\s*(?:kilo|kg|kilogram|kilograms|litre|liter|ltr|l)?\b/i,
      ''
    );
  } else if (/\b(?:paav|pav|pao|quarter)\s*(?:kilo|kg)?\b/i.test(working)) {
    quantity = 0.25;
    unit = 'kg';
    quantityText = '0.25 kg';
    working = working.replace(/\b(?:paav|pav|pao|quarter)\s*(?:kilo|kg)?\b/i, '');
  } else if (/\b(?:dedh)\s*(?:kilo|kg|litre|liter|ltr|packet|pack)?\b/i.test(working)) {
    const isLitre = /\bdedh\s*(?:litre|liter|ltr)\b/i.test(working);
    quantity = 1.5;
    unit = isLitre ? 'L' : 'kg';
    quantityText = `${quantity} ${unit}`;
    working = working.replace(/\bdedh\s*(?:kilo|kg|litre|liter|ltr|packet|pack)?\b/i, '');
  } else if (/\b(?:dhai)\s*(?:kilo|kg|litre|liter|ltr)?\b/i.test(working)) {
    const isLitre = /\bdhai\s*(?:litre|liter|ltr)\b/i.test(working);
    quantity = 2.5;
    unit = isLitre ? 'L' : 'kg';
    quantityText = `${quantity} ${unit}`;
    working = working.replace(/\bdhai\s*(?:kilo|kg|litre|liter|ltr)?\b/i, '');
  } else if (/\b(?:sava)\s*(?:kilo|kg)?\b/i.test(working)) {
    quantity = 1.25;
    unit = 'kg';
    quantityText = '1.25 kg';
    working = working.replace(/\bsava\s*(?:kilo|kg)?\b/i, '');
  } else if (/\b(?:thoda\s*sa|thoda|thodi\s*si|a\s+little|some)\b/i.test(working)) {
    quantityText = 'a little';
    working = working.replace(/\b(?:thoda\s*sa|thoda|thodi\s*si|a\s+little|some)\b/i, '');
  } else {
    const qtyUnitMatch = working.match(
      /(?<![\p{L}\p{M}\p{N}])(\d+(?:\.\d+)?)\s*(kilo|kilograms?|kgs?|grams?|gm|g|litres?|liters?|ltrs?|l|packets?|packs?|pieces?|pcs?|pc|dozens?|dz|bottles?|boxes?|cans?|bunches?|किलो|ग्राम|लीटर|पैकेट|কেজি|গ্রাম|লিটার|প্যাকেট|కిలో|గ్రాములు|లీటర్|ಕೆಜಿ|ಗ್ರಾಂ|ಲೀಟರ್)(?![\p{L}\p{M}\p{N}])/iu
    );
    if (qtyUnitMatch) {
      const val = Number(qtyUnitMatch[1]);
      const rawUnit = qtyUnitMatch[2].toLowerCase();
      const unitMap: Record<string, string> = {
        kilo: 'kg',
        kilogram: 'kg',
        kilograms: 'kg',
        kg: 'kg',
        kgs: 'kg',
        'किलो': 'kg',
        'কেজি': 'kg',
        'కిలో': 'kg',
        'ಕೆಜಿ': 'kg',
        gram: 'g',
        grams: 'g',
        gm: 'g',
        g: 'g',
        'ग्राम': 'g',
        'গ্রাম': 'g',
        'గ్రాములు': 'g',
        'ಗ್ರಾಂ': 'g',
        litre: 'L',
        litres: 'L',
        liter: 'L',
        liters: 'L',
        ltr: 'L',
        ltrs: 'L',
        l: 'L',
        'लीटर': 'L',
        'লিটার': 'L',
        'లీటర్': 'L',
        'ಲೀಟರ್': 'L',
        packet: 'packet',
        packets: 'packets',
        pack: 'pack',
        packs: 'packs',
        'पैकेट': 'packet',
        'প্যাকেট': 'packet',
        piece: 'pcs',
        pieces: 'pcs',
        pc: 'pcs',
        pcs: 'pcs',
        dozen: 'dozen',
        dozens: 'dozen',
        dz: 'dozen',
        bottle: 'bottle',
        bottles: 'bottles',
        box: 'box',
        boxes: 'boxes',
        can: 'can',
        cans: 'cans',
        bunch: 'bunch',
        bunches: 'bunches',
      };
      const unitLabel = unitMap[rawUnit] || rawUnit;
      quantity = Number.isFinite(val) ? val : null;
      unit = unitLabel;
      quantityText = `${qtyUnitMatch[1]} ${unitLabel}`;
      working = working.replace(qtyUnitMatch[0], '');
    } else {
      const bareNum = working.match(/^\s*(\d+(?:\.\d+)?)\s+/);
      if (bareNum) {
        const val = Number(bareNum[1]);
        quantity = Number.isFinite(val) ? val : null;
        quantityText = bareNum[1];
        working = working.slice(bareNum[0].length);
      }
    }
  }

  working = working.replace(/\s+/g, ' ').trim();
  return { quantity, unit, quantityText, itemText: working };
}

function parseGroceryManagementSpan(
  span: string,
  todayYmd: string,
  inheritedNeededDate?: string | null
): { actions: SunioV2Action[]; neededDate: string | null } | null {
  const normalized = replaceNumberWords(span);
  const lower = normalized.toLowerCase();

  // 1) Grocery removal: "Aloo list se hatao", "Remove bread from grocery list"
  const isRemove =
    /(?:\b(?:list\s+se\s+hata(?:o|do)?|hata\s*do|hatao)\b|सूची\s+से\s+हटा)/iu.test(lower) ||
    (/\b(?:remove|delete)\b/i.test(lower) &&
      /\b(?:grocery|groceries|list)\b/i.test(lower));
  if (isRemove) {
    let body = span
      .replace(/\b(?:please|from|the|my|grocery|groceries|shopping|list|se|mein|me|remove|delete|hatao|hata\s*do|hata|kar\s*do|karo|bhi)\b/gi, ' ')
      .replace(/[.,!?;:।]+/g, ',')
      .replace(/\s+/g, ' ')
      .trim();
    const parts = body
      .split(/(?:\s*,\s*|\s+\baur\b\s+|\s+\band\b\s+|\s*&\s*)/i)
      .map((s) => s.trim())
      .filter((s) => s.length >= 2);
    if (parts.length === 0) return null;
    const actions: SunioV2Action[] = parts.map((p) => {
      const canon = canonicalizeItem(p);
      return {
        intent: 'remove_grocery_item',
        entities: {
          item_name: canon.display,
          canonical_item: canon.canonical,
          category: 'Groceries',
        },
        source_span: p,
        confidence: 0.94,
        needs_clarification: false,
        clarification_question: null,
      };
    });
    return { actions, neededDate: null };
  }

  // 2) Grocery completion / tick: "Aloo le liya, list se tick kar do", "Mark bread bought on list"
  const isComplete =
    /(?:\b(?:list\s+se\s+(?:tick|complete|cut|done|hatana)|tick\s+kar\s*do|check\s*off|bought\s+from\s+list)\b)/i.test(
      lower
    ) ||
    (/\b(?:tick|complete|checked|done)\b/i.test(lower) &&
      /\b(?:grocery|groceries|list)\b/i.test(lower));
  if (isComplete) {
    let body = span
      .replace(/\b(?:please|from|on|in|the|my|grocery|groceries|shopping|list|se|mein|me|le\s+liya|le\s+li|kharid\s+liya|bought|tick|complete|check\s*off|mark|done|kar\s*do|karo|bhi)\b/gi, ' ')
      .replace(/[.,!?;:।]+/g, ',')
      .replace(/\s+/g, ' ')
      .trim();
    const parts = body
      .split(/(?:\s*,\s*|\s+\baur\b\s+|\s+\band\b\s+|\s*&\s*)/i)
      .map((s) => s.trim())
      .filter((s) => s.length >= 2);
    if (parts.length === 0) return null;
    const actions: SunioV2Action[] = parts.map((p) => {
      const canon = canonicalizeItem(p);
      return {
        intent: 'complete_grocery_item',
        entities: {
          item_name: canon.display,
          canonical_item: canon.canonical,
          category: 'Groceries',
        },
        source_span: p,
        confidence: 0.94,
        needs_clarification: false,
        clarification_question: null,
      };
    });
    return { actions, neededDate: null };
  }

  // 3) Future / planned grocery add
  const hasMathOrNoteCue =
    /\b(?:plus|minus|multiply|guna|divide|bhaag|jod|jodo|ghata|ghatao|isme|issme|usme|note|thought|idea)\b|[+\-*/=]/i.test(
      lower
    );
  const hasGroceryVerb =
    !hasMathOrNoteCue &&
    (/(?:\b(?:lena\s*hai|leni\s*hai|lene\s*hain|lana\s*hai|lani\s*hai|mangwana|chahiye|grocery|groceries|shopping\s*list|bazaar|sabzi\s*list|bhi\s+(?:lena|lana))\b|किराने|खरीदना|लेना\s*है|लेनी\s*है|বাজার|কিনতে\s*হবে|আনতে\s*হবে|కిరాణా|కొనాలి|ಗ್ರೋಸರಿ|ಕೊಳ್ಳಬೇಕು)/iu.test(
      lower
    ) ||
      /\b(?:add\s+kar(?:\s*(?:dijiye|do|de|dena|diyo|karo))?|daal\s*(?:dijiye|do|de|dena|karo)?|dal\s*(?:dijiye|do|de|dena|karo)?|le\s*(?:aana|ana))\b/i.test(
        lower
      ) ||
      /^(?:please\s+)?(?:add|buy|need|get)\s+(?!.*\b(?:rupaye|rupees?|rs\.?|inr|usd|\$|₹|spent|paid|kharch|liya|li)\b)/i.test(
        lower
      ));

  const hasExplicitExpenseContainer =
    /\b(?:expense|expenses|kharcha|kharch)\b/i.test(lower);
  const hasMoneyOrPastPurchase =
    /(?:₹|\$|€|£|\b(?:rupaye|rupay|rupiece|rupice|rupies|rupiya|rupaiya|rupaiye|rupees?|rs\.?|inr|usd|kharch(?:a)?|kharid(?:a|i|e)?|spent|paid|liya|li|liye|tha|thi|the|diye|diya|laga|udhaar|udhar)\b|था|थी|थे|खर्चा)/iu.test(
      lower
    );
  const hasClockTime =
    /\b\d{1,2}(?::\d{2})?\s*(?:am|pm|baje|बजे)\b|\b(?:minute|min|hour|hr|ghante)\s*baad\b|\bafter\s+\d+\s*(?:minute|min|hour|hr)\b/iu.test(
      lower
    );

  if (!hasGroceryVerb || hasExplicitExpenseContainer || hasMoneyOrPastPurchase || hasClockTime) {
    return null;
  }

  let neededDate: string | null = inheritedNeededDate ?? null;
  if (/(?:\b(?:parson|day after tomorrow)\b|परसों|পরশু)/iu.test(lower)) {
    neededDate = shiftLocalYmd(todayYmd, 2);
  } else if (/(?:\b(?:kal|tomorrow)\b|कल|কাল|రేపు|ನಾಳೆ)/iu.test(lower)) {
    neededDate = shiftLocalYmd(todayYmd, 1);
  } else if (/(?:\b(?:aaj|today)\b|आज|আজ|ఈరోజు|ಇಂದು)/iu.test(lower)) {
    neededDate = todayYmd;
  }

  const body = span
    .replace(/^(?:please\s+)?(?:aur\s+|and\s+)?(?:add|buy|need|get)\s+/i, '')
    .replace(/^(?:aur|and)\s+/i, '')
    .replace(
      /(?:\s+(?:to|in|into|on)\s+(?:my\s+|the\s+)?(?:grocery|groceries|shopping)(?:\s*list)?(?:\s+(?:mein|me|pe|par))?|\s+(?:my\s+|the\s+)?(?:grocery|groceries|shopping)(?:\s*list)?\s*(?:mein|me|pe|par)?)(?:\s+(?:add|daal|dal)\s*(?:kar\s*)?(?:dijiye|dena|diyo|karo|do|de)?)?/gi,
      ''
    )
    .replace(
      /(?<![\p{L}\p{M}\p{N}])(?:kal|tomorrow|aaj|today|parson|bhi|add\s+kar(?:\s*(?:dijiye|dena|diyo|karo|do|de))?|daal(?:\s*(?:dijiye|dena|diyo|karo|do|de))?|dal(?:\s*(?:dijiye|dena|diyo|karo|do|de))?|le\s*(?:aana|ana)|lena\s*hai|leni\s*hai|lene\s*hain|lena|lana\s*hai|lani\s*hai|chahiye|mangwana\s*hai|mangwana|list\s*(?:mein|me|pe|par)?|कल|आज|परसों|लेना\s*है|लेनी\s*है|কাল|আজ|কিনতে\s*হবে|আনতে\s*হবে|రేపు|ఈరోజు|కొనాలి|ನಾಳೆ|ಇಂದು|ಕೊಳ್ಳಬೇಕು)(?![\p{L}\p{M}\p{N}])/giu,
      ' '
    )
    .replace(/[.,!?;।]+/g, ',')
    .replace(/\s+/g, ' ')
    .trim();

  if (!body) return null;

  const segments = body
    .split(/(?:\s*,\s*|\s+\baur\b\s+|\s+\band\b\s+|\s+(?:और|এবং|আর|మరియు|ಮತ್ತು)\s+|\s*&\s*)/iu)
    .map((s) => s.trim())
    .filter((s) => s.length >= 2);

  const actions: SunioV2Action[] = [];
  for (const seg of segments) {
    const parsedQty = extractQuantityAndItemFromGrocerySegment(seg);
    if (!parsedQty.itemText || parsedQty.itemText.length < 2) continue;
    const canon = canonicalizeItem(parsedQty.itemText);
    if (!canon.display) continue;
    actions.push({
      intent: 'add_grocery_item',
      entities: {
        item_name: canon.display,
        canonical_item: canon.canonical,
        quantity: parsedQty.quantity,
        unit: parsedQty.unit,
        needed_on_local_date: neededDate,
        category: 'Groceries',
      },
      source_span: seg,
      confidence: 0.96,
      needs_clarification: false,
      clarification_question: null,
    });
  }

  return actions.length > 0 ? { actions, neededDate } : null;
}

const EXPENSE_NOISE_RE =
  /(?<![\p{L}\p{M}\p{N}])(?:aaj|today|yesterday|kal|spent|spend|paid|pay|bought|purchased|actually|sorry|i\s+mean|wait|nahi|nai|na|not|instead|matlab|liya|li|liye|hue|hua|hui|tha|thi|the|kiya|kiye|laga|lag|gaye|gaya|diye|diya|vah|woh|wo|ye|yeh|isko|isse|usko|usse|wala|wali|wale|last|pichhla|pichla|par|pe|mein|me|on|for|of|in|into|to|the|a|an|i|my|maine|main|mujhe|ne|bhi|rupaye|rupay|rupiece|rupice|rupies|rupes|rupiya|rupaiya|rupaiye|rupees?|rs\.?|inr|dollars?|usd|expense|expenses|kharch(?:a|e)?|kharid(?:a|i|e)?|add|save|log|record|kar|karo|de|do|dena|dijiye|diyo|bhai|please|plz|total|amount|bill|sab|milake|milakar|kul|aur|and|ka|ki|ke|ko|आज|रुपये|रुपए|रुपया|रुपिया|खर्च|खर्चा|खरीदा|खरीदी|खरीदे|हुए|पर|लिया|ली|लिए|था|थी|थे|किया|किए|मैंने|का|की|नहीं|के|আজ|টাকা|খরচ|হয়েছে|জন্য|কিনেছি|আসলে|না|ఈరోజు|రూపాయలు|ఖర్చు|అయింది|అయ్యాయి|కొన్నాను|నేను|నిజానికి|కాదు|ఇಂದು|ಇಂದು|ರೂಪಾಯಿ|ಖರ್ಚಾಯಿತು|ಖರ್ಚು|ಕೊಂಡೆ|ನಾನು|ನಿಜವಾಗಿಯೂ|ಅಲ್ಲ)(?![\p{L}\p{M}\p{N}])/giu;

function cleanExpenseItemLabel(rawClause: string): string | null {
  const stripped = normalizeAsrCurrencyTerms(replaceNumberWords(rawClause))
    .replace(/(?:₹|rs\.?|inr|usd|\$)\s*\d+(?:\.\d+)?/gi, '')
    .replace(/(?<![\p{L}\p{M}\p{N}])\d+(?:\.\d+)?(?![\p{L}\p{M}\p{N}])/gu, '')
    .replace(EXPENSE_NOISE_RE, ' ')
    .replace(/[.,!?;:।]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/([\u0C80-\u0CFF]{2,})ಗೆ$/u, '$1')
    .replace(/([\u0C00-\u0C7F]{2,})కు$/u, '$1');

  if (!stripped || stripped.length < 2) return null;
  if (/^(?:expense|expenses|money|amount|total|spending|spent|paid|kharch|kharcha|i\s+spent)$/i.test(stripped)) {
    return null;
  }
  return stripped;
}

function parseSingleExpenseSubClause(params: {
  clause: string;
  inheritedExpenseVerb: boolean;
  inheritedDateYmd: string;
  defaultCurrency: string;
  kb: RetrievedKnowledgeContext;
}): SunioV2Action | null {
  const { clause, inheritedExpenseVerb, defaultCurrency, kb } = params;
  const norm = normalizeAsrCurrencyTerms(replaceNumberWords(clause)).trim();
  const lower = norm.toLowerCase();

  if (
    /\b(?:lent|loaned|udhaar|udhar|karza|wapas|vapas|repaid|remind|yaad|lena\s*hai|leni\s*hai|chahiye|plus|minus|jod|jodo|ghatao|multiply|divide|isme|issme|usme)\b|[+\-*/=]/i.test(
      lower
    )
  ) {
    return null;
  }

  // Guard against indefinite Hindi article "ek <noun>" / planning phrases ("kal ek random cheez ka check karna hai")
  if (
    /\b(?:karna\s*hai|karni\s*hai|padega|shayad|check\s*karna)\b/i.test(lower) &&
    !/(?:₹|\$|€|£|\b(?:rupaye|rupay|rupees?|rs\.?|inr|usd|spent|spend|paid|bought|purchased|kharch|kharid(?:a|i|e)?|liya|li|liye|expense)\b)/i.test(
      lower
    )
  ) {
    return null;
  }

  // Grammar-aware quantity, unit-price & total-price resolution
  const resolved = resolveExpenseQuantityAndPrice(clause, defaultCurrency, inheritedExpenseVerb);

  if (resolved.status === 'resolved' && resolved.totalAmountPaise && resolved.totalAmountPaise > 0) {
    const canon = resolved.itemName ? canonicalizeItem(resolved.itemName) : null;
    const category = canon ? inferExpenseCategoryV2(canon.display, kb.inferredCategory) : 'Other';
    if (!inheritedExpenseVerb && category === 'Other' && !/(?:₹|\$|€|£|\b(?:rupaye|rupay|rupees?|rs\.?|inr|usd|spent|spend|paid|bought|purchased|kharch|kharid(?:a|i|e)?|liya|li|liye|tha|thi|the)\b|\d+(?:\.\d+)?\s*(?:ka|ki|ke)\b)/i.test(lower)) {
      return null;
    }
    return {
      intent: 'record_expense',
      entities: {
        item_name: canon?.display ?? resolved.itemName ?? null,
        canonical_item: canon?.canonical ?? resolved.canonicalItem ?? null,
        amount_paise: resolved.totalAmountPaise,
        unit_price_paise: resolved.unitPricePaise ?? null,
        price_mode: resolved.priceMode,
        currency: kb.inferredCurrency || defaultCurrency,
        category,
        quantity: resolved.quantity ?? null,
        unit: resolved.unit ?? null,
      },
      source_span: clause.trim(),
      confidence: resolved.confidence,
      needs_clarification: false,
      clarification_question: null,
    };
  }

  if (resolved.status === 'missing_price') {
    const canon = resolved.itemName ? canonicalizeItem(resolved.itemName) : null;
    const category = canon ? inferExpenseCategoryV2(canon.display, kb.inferredCategory) : 'Other';
    return {
      intent: 'unknown_or_clarify',
      entities: {
        item_name: canon?.display ?? resolved.itemName ?? null,
        canonical_item: canon?.canonical ?? resolved.canonicalItem ?? null,
        amount_paise: null,
        unit_price_paise: null,
        price_mode: 'missing',
        currency: kb.inferredCurrency || defaultCurrency,
        category,
        quantity: resolved.quantity ?? null,
        unit: resolved.unit ?? null,
      },
      source_span: clause.trim(),
      confidence: resolved.confidence,
      needs_clarification: true,
      clarification_question:
        resolved.clarificationQuestion ||
        `How much did you pay for ${canon?.display || resolved.itemName || 'this item'}?`,
    };
  }

  if (resolved.status === 'ambiguous_total_vs_each') {
    const canon = resolved.itemName ? canonicalizeItem(resolved.itemName) : null;
    const category = canon ? inferExpenseCategoryV2(canon.display, kb.inferredCategory) : 'Other';
    return {
      intent: 'unknown_or_clarify',
      entities: {
        item_name: canon?.display ?? resolved.itemName ?? null,
        canonical_item: canon?.canonical ?? resolved.canonicalItem ?? null,
        amount_paise: null,
        unit_price_paise: resolved.candidatePricePaise ?? null,
        price_mode: 'ambiguous',
        currency: kb.inferredCurrency || defaultCurrency,
        category,
        quantity: resolved.quantity ?? null,
        unit: resolved.unit ?? null,
      },
      source_span: clause.trim(),
      confidence: resolved.confidence,
      needs_clarification: true,
      clarification_question:
        resolved.clarificationQuestion ||
        'Was that the total price or the price per item?',
    };
  }

  // Fallback for multi-unit/bare legacy patterns if resolver returned not_expense
  const nums = [...norm.matchAll(/(?<![\p{L}\p{M}\p{N}])(\d+(?:\.\d+)?)(?![\p{L}\p{M}\p{N}])/gu)];
  if (nums.length === 0) {
    // Bought/spent with item but missing amount: e.g., "Aloo kharida"
    const hasExplicitPurchaseVerb =
      /(?:\b(?:spent|spend|paid|bought|purchased|kharch|kharid(?:a|i|e)?|liya|li|liye)\b|खर्च|खरीदा|खरीदी|खरीदे|कিনেছি|కొన్నాను|ಕೊಂಡೆ)/iu.test(
        lower
      );
    const maybeItem = cleanExpenseItemLabel(clause);
    if (hasExplicitPurchaseVerb && maybeItem) {
      const canon = canonicalizeItem(maybeItem);
      return {
        intent: 'unknown_or_clarify',
        entities: {
          item_name: canon.display,
          canonical_item: canon.canonical,
          price_mode: 'missing',
        },
        source_span: clause.trim(),
        confidence: 0.92,
        needs_clarification: true,
        clarification_question: `How much did you spend on ${canon.display}?`,
      };
    }
    return null;
  }

  if (nums.length !== 1) return null;
  const amount = Number(nums[0][1]);
  if (!Number.isFinite(amount) || amount <= 0 || amount > 10000000) return null;

  const hasCurrencyOrVerb =
    inheritedExpenseVerb ||
    /(?:₹|\$|€|£|\b(?:rupaye|rupay|rupees?|rs\.?|inr|usd|spent|spend|paid|pay|bought|purchased|expense|expenses|kharch(?:a|e)?|kharid(?:a|i|e)?|liya|li|liye|laga(?:\s*(?:diye|diya|gaye|gaya))?|lag\s*gaye|tha|thi|the)\b|\d+(?:\.\d+)?\s*(?:ka|ki|ke)\b|खर्च|खर्चा|खरीद[ाीे]?|रुपये|रुपए|लिया|ली|लिए|টাকা|খরচ|কিনেছি|రూపాయలు|ఖర్చు|కొన్నాను|ರೂಪಾಯಿ|ಖರ್ಚು|ಕೊಂಡೆ)/iu.test(
      lower
    );

  // Guard: if amount is 1 derived from "ek <noun>" without explicit currency/price/purchase verb, reject
  if (
    amount === 1 &&
    /\bek\b/i.test(clause) &&
    !/(?:₹|\$|€|£|\b1\s*(?:ka|ki|ke|rupaye|rupee|rs|inr)\b|\b(?:spent|paid|kharch|liya|li|liye|bought)\b)/i.test(
      lower
    )
  ) {
    return null;
  }

  const rawItem = cleanExpenseItemLabel(clause);
  if (!rawItem) {
    if (!hasCurrencyOrVerb) return null;
    return {
      intent: 'record_expense',
      entities: {
        item_name: null,
        canonical_item: null,
        amount_paise: Math.round(amount * 100),
        price_mode: 'total',
        currency: kb.inferredCurrency || defaultCurrency,
        category: 'Other',
      },
      source_span: clause.trim(),
      confidence: 0.9,
      needs_clarification: false,
      clarification_question: null,
    };
  }

  const canon = canonicalizeItem(rawItem);
  const category = inferExpenseCategoryV2(canon.display, kb.inferredCategory);
  if (!hasCurrencyOrVerb && category === 'Other') {
    return null;
  }

  return {
    intent: 'record_expense',
    entities: {
      item_name: canon.display,
      canonical_item: canon.canonical,
      amount_paise: Math.round(amount * 100),
      price_mode: 'total',
      currency: kb.inferredCurrency || defaultCurrency,
      category,
    },
    source_span: clause.trim(),
    confidence: 0.96,
    needs_clarification: false,
    clarification_question: null,
  };
}

function parseInlineCorrectionSpan(params: {
  span: string;
  defaultCurrency: string;
  kb: RetrievedKnowledgeContext;
  recentActions?: RecentConversationActionHint[];
  pendingClarification?: PendingClarificationHint | null;
}): SunioV2Action[] | null {
  const { span, defaultCurrency, kb, recentActions, pendingClarification } = params;
  const norm = replaceNumberWords(span);
  const currency = kb.inferredCurrency || defaultCurrency;
  const hasCorrectionCue =
    kb.hasCorrectionCue ||
    /(?:\b(?:actually|sorry|i\s*mean|wait|nahi|nai|na|not|instead|matlab)\b|नहीं|আসলে|না|నిజానికి|కాదు|ನಿಜವಾಗಿಯೂ|ಅಲ್ಲ)/iu.test(
      norm
    );
  const isIncrementalExpenseAdd =
    /\b(?:aur|extra|more|bhi)\b/i.test(norm) &&
    /\b(?:add|jod|jodo)\s*(?:kar|karo|do|de|dena)?\b/i.test(norm) &&
    !/\b(?:nahi|nai|na|instead|not|list|grocery)\b/i.test(norm);

  if (!hasCorrectionCue && !isIncrementalExpenseAdd) return null;

  if (
    !isIncrementalExpenseAdd &&
    (/\b(?:plus|minus|multiply|into|divide)\b|\d\s*[+\-*/]\s*\d/i.test(norm))
  ) {
    return null;
  }

  const nums = [
    ...norm.matchAll(/(?<![\p{L}\p{M}\p{N}])(\d+(?:\.\d+)?)(?![\p{L}\p{M}\p{N}])/gu),
  ].map((m) => Number(m[1]));

  const hasExplicitLoanCue =
    /(?:\b(?:lent|loaned|loan|udhaar|udhar|karza)\b|उधार|कर्ज|উধার|ধার|అప్పు|ಸಾಲ)/iu.test(norm);
  const hasTransferVerb =
    /(?:\b(?:diye|diya|given|gave)\b|दिए|दिया|দিয়েছি|ఇచ్చాను|ಕೊಟ್ಟೆ)/iu.test(norm);

  // Cross-turn correction or incremental add: 1 number in current turn ("Nahi 35 ka tha", "Aur 20 rupaye add kar")
  if (nums.length === 1 && (recentActions?.length || pendingClarification)) {
    const newAmt = nums[0];
    if (Number.isFinite(newAmt) && newAmt > 0) {
      if (
        pendingClarification &&
        !pendingClarification.person &&
        typeof pendingClarification.amountPaise === 'number' &&
        pendingClarification.amountPaise > 0 &&
        (!recentActions || recentActions.length === 0 || hasTransferVerb || hasExplicitLoanCue)
      ) {
        return [
          {
            intent: 'unknown_or_clarify',
            entities: {
              amount_paise: Math.round(newAmt * 100),
              currency: pendingClarification.currency || currency,
            },
            source_span: span.trim(),
            confidence: 0.94,
            needs_clarification: true,
            clarification_question: `Who did you lend ${pendingClarification.currency || currency} ${newAmt} to?`,
          },
        ];
      }

      const cleanedItem = cleanExpenseItemLabel(span);
      const targetCanon = cleanedItem ? canonicalizeItem(cleanedItem) : null;
      const matchingRecent = targetCanon
        ? recentActions?.find(
            (a) =>
              (a.section === 'expenses' || a.section === 'money_lent') &&
              (a.label.toLowerCase() === targetCanon.display.toLowerCase() ||
                a.label.toLowerCase() === targetCanon.canonical)
          )
        : undefined;
      const targetRecent =
        matchingRecent ||
        (hasExplicitLoanCue || hasTransferVerb
          ? recentActions?.find((a) => a.section === 'money_lent')
          : undefined) ||
        recentActions?.find((a) => a.section === 'expenses' || a.section === 'money_lent');

      if (targetRecent?.section === 'expenses') {
        const display =
          isIncrementalExpenseAdd && (!cleanedItem || /\b(?:rupaye|add|aur|kar)\b/i.test(cleanedItem))
            ? targetRecent.label
            : targetCanon?.display || targetRecent.label;
        const cat = inferExpenseCategoryV2(display, kb.inferredCategory);
        const resolvedPaise =
          isIncrementalExpenseAdd && typeof targetRecent.amountPaise === 'number'
            ? targetRecent.amountPaise + Math.round(newAmt * 100)
            : Math.round(newAmt * 100);
        return [
          {
            intent: 'update_expense',
            entities: {
              item_name: display,
              canonical_item: display.toLowerCase(),
              amount_paise: resolvedPaise,
              currency,
              category: cat,
              target_record_id: String(targetRecent.id),
            },
            source_span: span.trim(),
            confidence: 0.94,
            needs_clarification: false,
            clarification_question: null,
          },
        ];
      }

      if (targetRecent?.section === 'money_lent') {
        const resolvedPaise =
          isIncrementalExpenseAdd && typeof targetRecent.amountPaise === 'number'
            ? targetRecent.amountPaise + Math.round(newAmt * 100)
            : Math.round(newAmt * 100);
        return [
          {
            intent: 'lend_money',
            entities: {
              person: targetRecent.label,
              amount_paise: resolvedPaise,
              currency,
              target_record_id: String(targetRecent.id),
            },
            source_span: span.trim(),
            confidence: 0.93,
            needs_clarification: false,
            clarification_question: null,
          },
        ];
      }
    }
  }

  if (nums.length < 2) return null;

  const fwdMatch = norm.match(
    /(\d+(?:\.\d+)?).*?(?:\b(?:actually|sorry|i\s*mean|nahi|nai|na|instead|matlab)\b|नहीं|আসলে|না|నిజానికి|కాదు|ನಿಜವಾಗಿಯೂ|ಅಲ್ಲ).*?(\d+(?:\.\d+)?)/iu
  );
  const revMatch = norm.match(
    /(?:\b(?:actually|sorry|i\s*mean)\b).*?(\d+(?:\.\d+)?)\s+\bnot\b\s+(\d+(?:\.\d+)?)/i
  );

  const oldAmount = revMatch
    ? Number(revMatch[2])
    : fwdMatch
    ? Number(fwdMatch[1])
    : nums[0];
  const finalAmount = revMatch
    ? Number(revMatch[1])
    : fwdMatch
    ? Number(fwdMatch[2])
    : nums[nums.length - 1];

  if (!Number.isFinite(finalAmount) || finalAmount <= 0) return null;

  const strippedItem = cleanExpenseItemLabel(span);
  const nonExpenseTransferOnly =
    (hasExplicitLoanCue || hasTransferVerb) && !strippedItem;

  // Lending / transfer correction ("Rajeyo ko 500 udhaar diye, actually 800 diye", "500 diye, actually 800 diye.")
  if (nonExpenseTransferOnly) {
    const personMatch =
      span.match(/\b(?:lent|loaned|to)\s+([A-Za-z\u0900-\u0D7F]+)\b/i) ||
      span.match(/^([A-Za-z\u0900-\u0D7F]+)\s+(?:ko|को|কে|కు|ಗೆ)\b/i);
    const rawPerson = personMatch?.[1]?.trim();
    const invalidPerson =
      !rawPerson ||
      /^(?:i|me|my|maine|main|aaj|today|rupaye|rupees?|rs|inr|usd|actually|sorry|nahi|nai)$/i.test(
        rawPerson
      );
    const person = !invalidPerson && rawPerson ? titleCase(rawPerson) : null;

    if (person) {
      const existingLent = recentActions?.find(
        (a) => a.section === 'money_lent' && a.label.toLowerCase() === person.toLowerCase()
      );
      return [
        {
          intent: 'lend_money',
          entities: {
            person,
            amount_paise: Math.round(finalAmount * 100),
            currency,
            ...(existingLent ? { target_record_id: String(existingLent.id) } : {}),
          },
          source_span: span.trim(),
          confidence: 0.95,
          needs_clarification: false,
          clarification_question: null,
        },
      ];
    }

    const oldPaise = Math.round(oldAmount * 100);
    const matchingRecentLent =
      recentActions?.find(
        (a) => a.section === 'money_lent' && a.amountPaise === oldPaise
      ) || recentActions?.find((a) => a.section === 'money_lent');

    if (matchingRecentLent) {
      return [
        {
          intent: 'lend_money',
          entities: {
            person: matchingRecentLent.label,
            amount_paise: Math.round(finalAmount * 100),
            currency,
            target_record_id: String(matchingRecentLent.id),
          },
          source_span: span.trim(),
          confidence: 0.94,
          needs_clarification: false,
          clarification_question: null,
        },
      ];
    }

    return [
      {
        intent: 'unknown_or_clarify',
        entities: {
          amount_paise: Math.round(finalAmount * 100),
          currency,
        },
        source_span: span.trim(),
        confidence: 0.93,
        needs_clarification: true,
        clarification_question: `Who did you lend ${currency} ${finalAmount} to?`,
      },
    ];
  }

  // Two-number follow-up correction without an item name ("Actually 500 nahi, 800 the.")
  if (!strippedItem) {
    const oldPaise = Math.round(oldAmount * 100);
    const matchingRecent =
      recentActions?.find(
        (a) =>
          (a.section === 'expenses' || a.section === 'money_lent') &&
          a.amountPaise === oldPaise
      ) || recentActions?.find((a) => a.section === 'expenses' || a.section === 'money_lent');

    if (matchingRecent?.section === 'money_lent') {
      return [
        {
          intent: 'lend_money',
          entities: {
            person: matchingRecent.label,
            amount_paise: Math.round(finalAmount * 100),
            currency,
            target_record_id: String(matchingRecent.id),
          },
          source_span: span.trim(),
          confidence: 0.94,
          needs_clarification: false,
          clarification_question: null,
        },
      ];
    }

    if (matchingRecent?.section === 'expenses') {
      return [
        {
          intent: 'update_expense',
          entities: {
            item_name: matchingRecent.label,
            canonical_item: matchingRecent.label.toLowerCase(),
            amount_paise: Math.round(finalAmount * 100),
            currency,
            category: inferExpenseCategoryV2(matchingRecent.label, kb.inferredCategory),
            target_record_id: String(matchingRecent.id),
          },
          source_span: span.trim(),
          confidence: 0.94,
          needs_clarification: false,
          clarification_question: null,
        },
      ];
    }

    if (
      pendingClarification &&
      !pendingClarification.person &&
      typeof pendingClarification.amountPaise === 'number'
    ) {
      return [
        {
          intent: 'unknown_or_clarify',
          entities: {
            amount_paise: Math.round(finalAmount * 100),
            currency: pendingClarification.currency || currency,
          },
          source_span: span.trim(),
          confidence: 0.93,
          needs_clarification: true,
          clarification_question: `Who did you lend ${pendingClarification.currency || currency} ${finalAmount} to?`,
        },
      ];
    }
  }

  const canon = strippedItem ? canonicalizeItem(strippedItem) : null;
  const cat = inferExpenseCategoryV2(canon?.display || null, kb.inferredCategory);

  return [
    {
      intent: 'record_expense',
      entities: {
        item_name: canon ? canon.display : null,
        canonical_item: canon ? canon.canonical : null,
        amount_paise: Math.round(finalAmount * 100),
        currency,
        category: cat,
      },
      source_span: span.trim(),
      confidence: 0.95,
      needs_clarification: false,
      clarification_question: null,
    },
  ];
}

function parseLendingOrAmbiguousSpan(
  span: string,
  defaultCurrency: string,
  kb: RetrievedKnowledgeContext
): SunioV2Action | null {
  const norm = replaceNumberWords(span).trim();
  const lower = norm.toLowerCase();

  // Repayment cue
  if (/\b(?:repaid|returned|wapas|vapas|settled|paid\s+back)\b/i.test(lower)) {
    const personMatch =
      span.match(/\b([A-Za-z\u0900-\u0D7F]+)\s+(?:ne|repaid|returned|settled|paid\s+back)\b/i) ||
      span.match(/\bfrom\s+([A-Za-z\u0900-\u0D7F]+)\b/i);
    const person = personMatch?.[1]?.trim();
    if (person && !/^(?:i|me|my|aaj|today|rupaye|rs|money)$/i.test(person)) {
      const nums = [
        ...norm.matchAll(/(?<![\p{L}\p{M}\p{N}])(\d+(?:\.\d+)?)(?![\p{L}\p{M}\p{N}])/gu),
      ];
      const amount = nums.length === 1 ? Number(nums[0][1]) : null;
      return {
        intent: 'record_repayment',
        entities: {
          person: titleCase(person),
          amount_paise: amount && amount > 0 ? Math.round(amount * 100) : null,
          currency: kb.inferredCurrency || defaultCurrency,
        },
        source_span: span.trim(),
        confidence: 0.93,
        needs_clarification: false,
        clarification_question: null,
      };
    }
  }

  // Rule 10: Clear lending cues ONLY ("udhaar", "udhar", "karza", "lent", "loaned", "loan")
  const hasExplicitLoanCue =
    /(?:\b(?:lent|loaned|loan|udhaar|udhar|karza)\b|उधार|कर्ज|উধার|ধার|అప్పు|ಸಾಲ)/iu.test(lower);
  const hasTransferVerb =
    /(?:\b(?:diye|diya|given|gave)\b|दिए|दिया|দিয়েছি|ఇచ్చాను|ಕೊಟ್ಟೆ)/iu.test(lower);

  if (!hasExplicitLoanCue && !hasTransferVerb) return null;

  const nums = [...norm.matchAll(/(?<![\p{L}\p{M}\p{N}])(\d+(?:\.\d+)?)(?![\p{L}\p{M}\p{N}])/gu)];
  const personMatch =
    span.match(/\b(?:lent|loaned|gave)\s+(?:to\s+)?([A-Za-z\u0900-\u0D7F]+)/i) ||
    span.match(/\b([A-Za-z\u0900-\u0D7F]+)\s+(?:ko|को|কে|కు|ಗೆ)\b/iu) ||
    span.match(/\b(?:to)\s+([A-Za-z\u0900-\u0D7F]+)\b/i);

  const NON_PERSON_RECIPIENT_RE =
    /^(?:i|me|my|aaj|today|rupaye|rupees?|rs|inr|usd|money|amount|someone|udhaar|udhar|karza|loan|lent|loaned|shop|dukaan|dukan|store|petrol|diesel|auto|cab|taxi|rickshaw|driver|doctor|clinic|hospital|chemist|pharmacy|landlord|kiraya|rent|maid|cook|vegetable|sabzi|fruit|grocery|groceries|milk|milkman|doodh|doodhwala|zomato|swiggy|amazon|flipkart|uber|ola|rapido|electricity|bijli|bill|recharge|wifi|college|school|fees|hotel|restaurant|cafe|coffee|chai|tea)$/i;

  const person = personMatch?.[1]?.trim();
  const validPerson =
    person && !NON_PERSON_RECIPIENT_RE.test(person)
      ? titleCase(person)
      : null;

  if (!validPerson) {
    const cleanedNonPersonItem = cleanExpenseItemLabel(span);
    if (hasExplicitLoanCue || (hasTransferVerb && !cleanedNonPersonItem)) {
      const currency = kb.inferredCurrency || defaultCurrency;
      if (nums.length === 1) {
        const amount = Number(nums[0][1]);
        if (Number.isFinite(amount) && amount > 0) {
          return {
            intent: 'unknown_or_clarify',
            entities: {
              amount_paise: Math.round(amount * 100),
              currency,
            },
            source_span: span.trim(),
            confidence: 0.92,
            needs_clarification: true,
            clarification_question: `Who did you lend ${currency} ${amount} to?`,
          };
        }
      }
      if (nums.length === 0 && hasExplicitLoanCue) {
        return {
          intent: 'unknown_or_clarify',
          entities: {
            currency,
          },
          source_span: span.trim(),
          confidence: 0.9,
          needs_clarification: true,
          clarification_question: 'Who did you lend money to, and how much?',
        };
      }
    }
    return null;
  }

  if (nums.length !== 1) {
    if (hasExplicitLoanCue) {
      return {
        intent: 'unknown_or_clarify',
        entities: { person: validPerson },
        source_span: span.trim(),
        confidence: 0.9,
        needs_clarification: true,
        clarification_question: `How much did you lend to ${validPerson}?`,
      };
    }
    return null;
  }

  const amount = Number(nums[0][1]);
  if (!Number.isFinite(amount) || amount <= 0) return null;

  return {
    intent: 'lend_money',
    entities: {
      person: validPerson,
      amount_paise: Math.round(amount * 100),
      currency: kb.inferredCurrency || defaultCurrency,
    },
    source_span: span.trim(),
    confidence: hasExplicitLoanCue ? 0.97 : 0.94,
    needs_clarification: false,
    clarification_question: null,
  };
}

function parseReminderSpan(
  span: string,
  timezoneOffsetMinutes: number,
  nowMs: number,
  recentActions?: RecentConversationActionHint[],
  pendingClarification?: PendingClarificationHint | null
): SunioV2Action | null {
  const details = parseSmartReminderDetails(span, timezoneOffsetMinutes, nowMs);
  if (!details) return null;

  const explicitReminder =
    /(?:\b(?:remind(?:er)?|alarm|yaad|alert|schedule)\b|याद|মনে\s*করিয়ে|గుర్తు|ನೆನಪಿಸು)/iu.test(
      span
    );
  const impliedReminder =
    /(?:\b(?:leni\s*hai|lena\s*hai|karna\s*hai|karni\s*hai|uthna|submit|medicine|dawai|call|meeting|appointment|wake)\b|लेनी\s*है|करना\s*है|दवाई)/iu.test(
      span
    );

  if (!explicitReminder && !impliedReminder) return null;
  if (
    /(?:\b(?:kharch|spent|paid|rupaye|rupees?|rs\.?|inr)\b|₹)/i.test(span) &&
    !explicitReminder
  ) {
    return null;
  }

  let title = cleanReminderTitle(span);
  if (!title) {
    const hasPersonPronoun = /\b(?:usko|usse|unko|unhe|him|her|them)\b/iu.test(span);
    const hasThingPronoun = /\b(?:isko|isse|ye|yeh|woh|wo|that|it)\b/iu.test(span);
    if (hasPersonPronoun || hasThingPronoun) {
      const lentTarget = recentActions?.find((a) => a.section === 'money_lent');
      if (hasPersonPronoun && lentTarget?.label) {
        title = `Follow up with ${lentTarget.label}`;
      } else if (hasPersonPronoun && pendingClarification?.person) {
        title = `Follow up with ${pendingClarification.person}`;
      } else if (recentActions && recentActions.length > 0) {
        const primary = recentActions[0];
        if (primary.section === 'money_lent') {
          title = `Follow up with ${primary.label}`;
        } else if (primary.section === 'reminders') {
          title = primary.label;
        } else {
          title = `Follow up: ${primary.label}`;
        }
      }
    }
  }

  if (!title) {
    const localMs = Date.parse(details.dueIso) - timezoneOffsetMinutes * 60 * 1000;
    const dt = new Date(localMs);
    const nowLocal = new Date(nowMs - timezoneOffsetMinutes * 60 * 1000);
    const targetYmd = dt.toISOString().slice(0, 10);
    const todayYmd = nowLocal.toISOString().slice(0, 10);
    const tmrwYmd = new Date(nowLocal.getTime() + 86400000).toISOString().slice(0, 10);
    let h = dt.getUTCHours();
    const m = dt.getUTCMinutes();
    const ampm = h >= 12 ? 'PM' : 'AM';
    h = h % 12 || 12;
    const tStr = m === 0 ? `${h} ${ampm}` : `${h}:${String(m).padStart(2, '0')} ${ampm}`;
    const dayStr = targetYmd === todayYmd ? 'today' : targetYmd === tmrwYmd ? 'tomorrow' : `on ${targetYmd}`;
    return {
      intent: 'unknown_or_clarify',
      entities: {
        due_at_local: details.dueAtLocal,
        relative_minutes: details.relativeMinutes,
      },
      source_span: span.trim(),
      confidence: 0.9,
      needs_clarification: true,
      clarification_question: `What should I remind you about ${dayStr} at ${tStr}?`,
    };
  }
  return {
    intent: 'create_reminder',
    entities: {
      title,
      due_at_local: details.dueAtLocal,
      relative_minutes: details.relativeMinutes,
    },
    source_span: span.trim(),
    confidence: 0.96,
    needs_clarification: false,
    clarification_question: null,
  };
}

function parseThoughtSpan(span: string): SunioV2Action | null {
  const trimmed = span.trim();
  const m = trimmed.match(
    /^(?:(?:save|add|record|write)\s+(?:a\s+|this\s+)?(?:note|thought|idea)|note|thought|idea)\s*[:\-]\s*(.+)$/i
  );
  if (m && m[1].trim().length >= 3) {
    return {
      intent: 'save_thought',
      entities: { content: m[1].trim() },
      source_span: trimmed,
      confidence: 0.95,
      needs_clarification: false,
      clarification_question: null,
    };
  }
  const hasClockOrReminderVerb =
    /\b(?:\d{1,2}(?::\d{2})?\s*(?:am|pm|baje)|reminder|alarm|yaad\s*dila)\b/i.test(trimmed);
  if (
    !hasClockOrReminderVerb &&
    /\b(?:ye|yeh|meri|ek|this)\s+baat\s+yaad\s+rakhna\b|\byaad\s+rakhna\b/i.test(trimmed)
  ) {
    return {
      intent: 'save_thought',
      entities: { content: trimmed },
      source_span: trimmed,
      confidence: 0.92,
      needs_clarification: false,
      clarification_question: null,
    };
  }
  return null;
}

function splitMajorSemanticSpans(rawText: string): string[] {
  const protectedDecimals = rawText.replace(/(\d)\.(\d)/g, '$1__DEC__$2');
  const sentences = protectedDecimals
    .split(/[.!?\n;।]+/)
    .map((s) => s.replace(/__DEC__/g, '.').trim())
    .filter(Boolean);

  const majorSpans: string[] = [];

  for (const sentence of sentences) {
    const tokens = sentence
      .replace(/(\d)\.(\d)/g, '$1__DEC__$2')
      .split(/(\s*,\s*(?:aur|and|और|এবং|আর|మరియు|ಮತ್ತು)?\s*|\s+\b(?:aur|and)\b\s+|\s+(?:और|এবং|আর|మరియు|ಮತ್ತು)\s+)/iu);

    if (tokens.length === 1) {
      majorSpans.push(sentence);
      continue;
    }

    let current = tokens[0].replace(/__DEC__/g, '.').trim();
    for (let i = 1; i < tokens.length; i += 2) {
      const sep = tokens[i];
      const nextPart = (tokens[i + 1] || '').replace(/__DEC__/g, '.').trim();
      if (!nextPart) continue;

      const nextStartsWithCorrection =
        /^(?:nahi|nai|na|actually|sorry|i\s+mean|matlab|instead|not|नहीं|আসলে|না|నిజానికి|కాదు|ನಿಜವಾಗಿಯೂ|ಅಲ್ಲ)\b/iu.test(
          nextPart
        );
      if (nextStartsWithCorrection) {
        current = `${current}${sep}${nextPart}`;
        continue;
      }

      // Do not split Hinglish incremental math like "Isme 20 aur jod do"
      if (/^(?:jod|jodo|add|plus|minus|ghata|ghatao|kam\s*kar|multiply|guna|divide|bhaag)\b/i.test(nextPart)) {
        current = `${current}${sep}${nextPart}`;
        continue;
      }

      const leftHasExpenseVerb =
        /(?:\b(?:liya|li|liye|kharid(?:a|i|e)?|kharch(?:a)?|spent|spend|paid|bought|purchased|laga(?:\s*(?:diye|diya|gaye|gaya))?|tha|thi|the)\b|लिया|ली|लिए|खर्च|खरीदा|खरीदे|কিনেছি|ఖర్చు|కొన్నాను|ಖರ್ಚು|ಕೊಂಡೆ)/iu.test(
          current
        );
      const leftHasReminderCue =
        /(?:\b(?:remind(?:er)?|yaad\s*dila(?:na|o|de|dena|do)?|yaad\s*rakhna|alarm)\b|याद|মনে\s*করিয়ে|గుర్తు|ನೆನಪಿಸು)/iu.test(
          current
        );
      const leftHasGroceryCue =
        /(?:\b(?:lena\s*hai|leni\s*hai|lene\s*hain|lana\s*hai|chahiye|mangwana|add\s+kar(?:\s*(?:dijiye|do|de|dena|diyo|karo))?|daal\s*(?:do|de|dena)|dal\s*(?:do|de|dena)|le\s*aana|bhi\s+(?:lena|lana)|list\s+se\s+hata|list\s+se\s+tick)\b|लेना\s*है|কিনতে\s*হবে|కొనాలి|ಕೊಳ್ಳಬೇಕು)/iu.test(
          current
        );
      const leftHasLentCue =
        /(?:\b(?:udhaar|udhar|karza|lent|loaned|repaid|wapas|vapas|diye|diya)\b|उधार|ধার|అప్పు|ಸಾಲ)/iu.test(
          current
        );
      const leftComplete =
        leftHasExpenseVerb || leftHasReminderCue || leftHasGroceryCue || leftHasLentCue;

      const rightNormAsr = normalizeAsrCurrencyTerms(replaceNumberWords(nextPart));

      const rightIsBareListDirective =
        /^(?:(?:grocery|shopping)\s+list\s+(?:se|mein|me)|list\s+(?:se|mein|me))\s+(?:tick|complete|cut|done|hata|hatao|remove|delete|add|daal|dal)/iu.test(
          nextPart
        );
      if (rightIsBareListDirective) {
        current = `${current}${sep}${nextPart}`;
        continue;
      }

      const rightIsBareExpenseDirective =
        /^(?:(?:vah|woh|wo|ye|yeh|isko|isse|in\s+sab|sab)\s+)?(?:(?:in|into|to)\s+)?(?:my\s+|the\s+)?(?:expense|expenses|kharcha|kharch)\s*(?:list|tracker|mein|me|pe|par)?\s*(?:add|save|daal|dal|log|record)?\s*(?:kar(?:o|\s*(?:de|do|dena|dijiye|diyo))?)?$/iu.test(
          nextPart.trim()
        );
      if (rightIsBareExpenseDirective) {
        current = `${current}${sep}${nextPart}`;
        continue;
      }

      const rightIsCombinedTotalClause =
        /^(?:total|in\s+total|sab\s+mila(?:ke|kar)|kul)\s+(?:rs\.?|inr|₹|\$)?\s*\d+(?:\.\d+)?(?:\s*(?:rupaye|rupees?|rs\.?|inr))?$/iu.test(
          rightNormAsr.trim()
        );
      if (rightIsCombinedTotalClause || isPriceModifierContinuationClause(nextPart)) {
        current = `${current}${sep}${nextPart}`;
        continue;
      }

      const rightIsBareReminderDirective =
        /^(?:(?:reminder|alarm)\s*(?:laga(?:\s*(?:do|de|dena|diyo))?|set\s*kar(?:\s*(?:do|de|dena))?|rakh(?:\s*(?:do|de))?)?|yaad\s*dila(?:na|o|\s*de(?:na)?)?)$/iu.test(
          nextPart
        );
      if (rightIsBareReminderDirective) {
        current = `${current}${sep}${nextPart}`;
        continue;
      }

      const rightHasReminderCue =
        /(?:\b(?:remind(?:er)?|yaad\s*dila(?:na|o|de|dena|do)?|yaad\s*rakhna|alarm)\b|याद|মনে\s*করিয়ে|గుర్తు|ನೆನಪಿಸು)/iu.test(
          nextPart
        ) ||
        (/\b(?:\d{1,2}(?::\d{2})?\s*(?:am|pm|baje|बजे)|(?:minute|min|hour|hr|ghante)\s*baad|after\s+\d+)\b/iu.test(
          nextPart
        ) &&
          !/(?:\b(?:rupaye|rupees?|rs\.?|inr|kharch|spent|liya|li)\b|₹)/i.test(rightNormAsr));

      const rightHasGroceryCue =
        !/\b(?:expense|expenses|kharcha|kharch)\b/i.test(rightNormAsr) &&
        /(?:\b(?:lena\s*hai|leni\s*hai|lene\s*hain|lana\s*hai|chahiye|mangwana|add\s+kar(?:\s*(?:dijiye|do|de|dena|diyo|karo))?|daal\s*(?:do|de|dena)|dal\s*(?:do|de|dena)|le\s*aana|bhi\s+(?:lena|lana)|list\s+se\s+hata|list\s+se\s+tick|grocery\s+list)\b|लेना\s*है|কিনতে\s*হবে|కొనాలి|ಕೊಳ್ಳಬೇಕು)/iu.test(
          nextPart
        );
      const rightHasLentCue =
        /(?:\b(?:udhaar|udhar|karza|lent|loaned|repaid|wapas|vapas|diye|diya)\b|उधार|ধার|అప్పు|ಸಾಲ)/iu.test(
          nextPart
        ) && !/\b(?:laga\s*diye|kharch)\b/i.test(nextPart);
      const rightHasExpenseCue =
        /(?:\b(?:liya|li|liye|kharid(?:a|i|e)?|kharch(?:a)?|spent|spend|paid|bought|purchased|laga(?:\s*(?:diye|diya|gaye|gaya))?|rupaye|rupees?|rs\.?|inr)\b|\d+(?:\.\d+)?\s*(?:ka|ki|ke)\b|₹|\$)/iu.test(
          rightNormAsr
        );

      const shouldSplit =
        rightHasReminderCue ||
        rightHasLentCue ||
        (rightHasGroceryCue && leftComplete) ||
        (leftComplete && rightHasExpenseCue) ||
        (leftHasReminderCue && (rightHasExpenseCue || rightHasGroceryCue));

      if (shouldSplit) {
        if (current.trim()) majorSpans.push(current.trim());
        current = nextPart;
      } else {
        current = `${current}${sep}${nextPart}`;
      }
    }
    if (current.trim()) majorSpans.push(current.trim());
  }

  return majorSpans;
}

function splitRunOnExpenseClauseByAmounts(rawClause: string): string[] {
  const norm = normalizeAsrCurrencyTerms(replaceNumberWords(rawClause))
    .replace(/\s+/g, ' ')
    .trim();
  const amtRe =
    /(?:(?:₹|rs\.?|inr|usd|\$)\s*)?(?<![\p{L}\p{M}\p{N}])\d+(?:\.\d+)?(?![\p{L}\p{M}\p{N}])(?:\s*(?:rupaye|rupees?|rs\.?|inr|dollars?|usd))?(?:\s*(?:ka|ki|ke|ko|mein|me|for|only))?/giu;
  const matches = [...norm.matchAll(amtRe)].map((m) => ({
    start: m.index ?? 0,
    end: (m.index ?? 0) + m[0].length,
    text: m[0],
  }));

  if (matches.length < 2) return [norm];

  const splits: string[] = [];
  let segStart = 0;
  const verbBoundaryRe =
    /\b(?:liya\s+tha|li\s+thi|liye\s+the|kharida\s+tha|kharidi\s+thi|kharide\s+the|liya|li|liye|kharida|kharidi|kharide|kharch(?:a)?\s*(?:kiya|hue|hua)?|spent|paid|bought|purchased)\b/i;

  for (let i = 0; i < matches.length - 1; i++) {
    const curr = matches[i];
    const next = matches[i + 1];
    const beforeCurr = norm.slice(segStart, curr.start).trim();
    const gap = norm.slice(curr.end, next.start);
    const hasItemBefore = Boolean(cleanExpenseItemLabel(beforeCurr));

    const gapVerbMatch = gap.match(verbBoundaryRe);
    if (gapVerbMatch && typeof gapVerbMatch.index === 'number') {
      const verbEndInGap = gapVerbMatch.index + gapVerbMatch[0].length;
      const cutAt = curr.end + verbEndInGap;
      const piece = norm.slice(segStart, cutAt).trim();
      if (piece) splits.push(piece);
      segStart = cutAt;
    } else if (hasItemBefore) {
      const piece = norm.slice(segStart, curr.end).trim();
      if (piece) splits.push(piece);
      segStart = curr.end;
    }
  }

  const tail = norm.slice(segStart).trim();
  if (tail) splits.push(tail);
  return splits.length > 0 ? splits : [norm];
}

function parseExpenseGroupSpan(params: {
  span: string;
  kb: RetrievedKnowledgeContext;
  defaultCurrency: string;
  todayYmd: string;
  recentActions?: RecentConversationActionHint[];
  pendingClarification?: PendingClarificationHint | null;
}): SunioV2Action[] | null {
  const { span, kb, defaultCurrency, todayYmd, recentActions, pendingClarification } = params;

  const correctionActions = parseInlineCorrectionSpan({
    span,
    defaultCurrency,
    kb,
    recentActions,
    pendingClarification,
  });
  if (correctionActions) return correctionActions;

  const normSpan = normalizeAsrCurrencyTerms(replaceNumberWords(span)).trim();
  const groupIsYesterday = /(?:\b(?:yesterday)\b|बीता\s*कल)/i.test(normSpan);
  const inheritedDateYmd = groupIsYesterday ? shiftLocalYmd(todayYmd, -1) : todayYmd;

  // Strip explicit trailing/standalone expense container directive ("vah expense mein add kar de", "kharcha add kar", "expense save kar")
  const EXPENSE_DIRECTIVE_RE =
    /(?:\s*,?\s*(?:\b(?:vah|woh|wo|ye|yeh|isko|isse|in\s+sab|sab)\s+)?(?:(?:in|into|to)\s+)?(?:my\s+|the\s+)?(?:expense|expenses|kharcha|kharch)\s*(?:list|tracker|mein|me|pe|par)?\s*(?:add|save|daal|dal|log|record)\s*(?:kar(?:o|\s*(?:de|do|dena|dijiye|diyo))?)?\.?)+$/iu;
  const hasExplicitExpenseDirective =
    /\b(?:expense|expenses|kharcha)\s*(?:mein|me|pe|par)?\s*(?:add|save|daal|dal|log|record)\b|\b(?:expense|expenses|kharcha)\s+(?:add|save|record)\b/i.test(
      normSpan
    );
  const cleanedGroupSpan = normSpan.replace(EXPENSE_DIRECTIVE_RE, '').trim() || normSpan;

  // Combined-total expense ("Maine milk aur chips kharide, total 120 rupaye.")
  const combinedTotalMatch = cleanedGroupSpan.match(
    /^(.+?)[,\s]+(?:total|in\s+total|sab\s+mila(?:ke|kar)|kul)\s+(?:rs\.?|inr|₹|\$)?\s*(\d+(?:\.\d+)?)\s*(?:rupaye|rupees?|rs\.?|inr|dollars?|usd)?\.?$/iu
  );
  if (combinedTotalMatch) {
    const leftItemsRaw = combinedTotalMatch[1].trim();
    const totalAmount = Number(combinedTotalMatch[2]);
    const leftHasDigits = /\d/.test(leftItemsRaw);
    if (!leftHasDigits && Number.isFinite(totalAmount) && totalAmount > 0) {
      const itemLabels = leftItemsRaw
        .split(/(?:\s*,\s*|\s+\baur\b\s+|\s+\band\b\s+|\s*&\s*)/iu)
        .map((part) => cleanExpenseItemLabel(part))
        .filter((x): x is string => Boolean(x))
        .map((x) => canonicalizeItem(x));
      if (itemLabels.length > 0) {
        const display = itemLabels.map((c) => c.display).join(' & ');
        const canonical = itemLabels.map((c) => c.canonical).join(' & ');
        const category = inferExpenseCategoryV2(itemLabels[0].display, kb.inferredCategory);
        return [
          {
            intent: 'record_expense',
            entities: {
              item_name: display,
              canonical_item: canonical,
              amount_paise: Math.round(totalAmount * 100),
              currency: kb.inferredCurrency || defaultCurrency,
              category,
            },
            source_span: span.trim(),
            confidence: 0.95,
            needs_clarification: false,
            clarification_question: null,
          },
        ];
      }
    }
  }

  const commaClauses = mergeQuantityAndPriceClauses(
    cleanedGroupSpan
      .replace(/(\d)\.(\d)/g, '$1__DEC__$2')
      .split(/(?:\s*,\s*(?:aur|and|और|এবং|আর|మరియు|ಮತ್ತು)?\s*|\s+\b(?:aur|and)\b\s+|\s+(?:और|এবং|আর|మరియు|ಮತ್ತು)\s+)/iu)
      .map((c) => c.replace(/__DEC__/g, '.').trim())
      .filter(Boolean)
  );

  const wholeHasExpenseVerb =
    hasExplicitExpenseDirective ||
    /(?:\b(?:liya|li|liye|kharid(?:a|i|e)?|kharch(?:a)?|spent|spend|paid|bought|purchased|tha|thi|the|rupaye|rupees?|rs\.?|inr)\b|₹|\$|लिया|ली|लिए|खर्च|खर्चा|खरीदा|खरीदे|টাকা|খরচ|কিনেছি|రూపాయలు|ఖర్చు|కొన్నాను|ರೂಪಾಯಿ|ಖರ್ಚು|ಕೊಂಡೆ)/iu.test(
      normSpan
    );

  const subClauses: string[] = [];
  for (const cc of commaClauses) {
    const preResolved = resolveExpenseQuantityAndPrice(cc, defaultCurrency, wholeHasExpenseVerb);
    if (preResolved.status !== 'not_expense') {
      subClauses.push(cc);
      continue;
    }
    const numCount = [
      ...cc.matchAll(/(?<![\p{L}\p{M}\p{N}])(\d+(?:\.\d+)?)(?![\p{L}\p{M}\p{N}])/gu),
    ].length;
    if (numCount >= 2) {
      subClauses.push(...splitRunOnExpenseClauseByAmounts(cc));
    } else {
      subClauses.push(cc);
    }
  }

  const actions: SunioV2Action[] = [];
  for (const sub of subClauses) {
    const act = parseSingleExpenseSubClause({
      clause: sub,
      inheritedExpenseVerb: wholeHasExpenseVerb,
      inheritedDateYmd,
      defaultCurrency,
      kb,
    });
    if (act) actions.push(act);
  }

  return actions.length > 0 ? actions : null;
}

export function convertV2ActionsToOperations(params: {
  actions: SunioV2Action[];
  defaultCurrency: string;
  todayYmd: string;
  localTimeHm: string;
  timezoneOffsetMinutes: number;
  nowMs?: number;
}): DeterministicOperation[] {
  const {
    actions,
    defaultCurrency,
    todayYmd,
    localTimeHm,
    timezoneOffsetMinutes,
    nowMs = Date.now(),
  } = params;
  const ops: DeterministicOperation[] = [];

  for (const act of actions) {
    const e = act.entities || {};
    if (act.intent === 'record_expense') {
      const unitPricePaise =
        typeof e.unit_price_paise === 'number' && Number.isFinite(e.unit_price_paise) && e.unit_price_paise > 0
          ? Math.round(e.unit_price_paise)
          : undefined;
      const qtyVal = typeof e.quantity === 'number' && Number.isFinite(e.quantity) && e.quantity > 0 ? e.quantity : undefined;
      const paise =
        e.price_mode === 'unit' && unitPricePaise && qtyVal
          ? Math.round(qtyVal * unitPricePaise)
          : typeof e.amount_paise === 'number'
          ? Math.round(e.amount_paise)
          : 0;
      if (paise <= 0) continue;
      const amount = Number((paise / 100).toFixed(2));
      const itemDisplay = e.item_name?.trim() || 'Unspecified';
      ops.push({
        type: 'expense_add',
        item: itemDisplay,
        canonicalItem: e.canonical_item?.trim() || (e.item_name ? e.item_name.trim().toLowerCase() : ''),
        amount,
        amountPaise: paise,
        unitPrice: unitPricePaise ? Number((unitPricePaise / 100).toFixed(2)) : undefined,
        unitPricePaise,
        priceMode: e.price_mode ?? (unitPricePaise ? 'unit' : 'total'),
        unitQuantity: qtyVal,
        unit: e.unit?.trim() || undefined,
        currency: (e.currency || defaultCurrency || 'INR').toUpperCase(),
        category: mapV2CategoryToUiCategory(e.category),
        date: todayYmd,
        expense_time: localTimeHm,
      });
    } else if (act.intent === 'update_expense') {
      const unitPricePaise =
        typeof e.unit_price_paise === 'number' && Number.isFinite(e.unit_price_paise) && e.unit_price_paise > 0
          ? Math.round(e.unit_price_paise)
          : undefined;
      const qtyVal =
        typeof e.quantity === 'number' && Number.isFinite(e.quantity) && e.quantity > 0
          ? e.quantity
          : undefined;
      const paise =
        e.price_mode === 'unit' && unitPricePaise && qtyVal
          ? Math.round(qtyVal * unitPricePaise)
          : typeof e.amount_paise === 'number'
          ? Math.round(e.amount_paise)
          : undefined;
      ops.push({
        type: 'expense_update',
        targetId: e.target_record_id ? Number(e.target_record_id) : undefined,
        matchQuery: e.item_name?.trim() || e.canonical_item?.trim() || undefined,
        item: e.item_name?.trim() || undefined,
        canonicalItem: e.canonical_item?.trim() || undefined,
        amount: paise && paise > 0 ? Number((paise / 100).toFixed(2)) : undefined,
        amountPaise: paise,
        unitPrice: unitPricePaise ? Number((unitPricePaise / 100).toFixed(2)) : undefined,
        unitPricePaise,
        priceMode: e.price_mode ?? undefined,
        unitQuantity: qtyVal,
        unit: e.unit?.trim() || undefined,
        category: e.category ? mapV2CategoryToUiCategory(e.category) : undefined,
        currency: e.currency?.trim().toUpperCase() || undefined,
      });
    } else if (act.intent === 'delete_expense') {
      ops.push({
        type: 'expense_delete',
        targetId: e.target_record_id ? Number(e.target_record_id) : undefined,
        matchQuery: e.item_name?.trim() || undefined,
        item: e.item_name?.trim() || undefined,
      });
    } else if (act.intent === 'create_reminder') {
      const title = e.title?.trim();
      let dueIso: string | null = null;
      if (typeof e.relative_minutes === 'number' && Number.isFinite(e.relative_minutes) && e.relative_minutes > 0) {
        dueIso = new Date(nowMs + Math.round(e.relative_minutes * 60 * 1000)).toISOString();
      } else if (e.due_at_local) {
        dueIso = resolveLocalDateTimeToIso(e.due_at_local, timezoneOffsetMinutes, nowMs);
      }
      if (!dueIso) {
        dueIso = new Date(nowMs + 60 * 60 * 1000).toISOString();
      }
      if (e.target_record_id) {
        ops.push({
          type: 'reminder_update',
          targetId: Number(e.target_record_id),
          title: title || undefined,
          due_at: dueIso,
        });
      } else {
        if (!title) continue;
        ops.push({
          type: 'reminder_add',
          title,
          due_at: dueIso,
        });
      }
    } else if (act.intent === 'complete_reminder') {
      ops.push({
        type: 'reminder_complete',
        targetId: e.target_record_id ? Number(e.target_record_id) : undefined,
        title: e.title?.trim() || undefined,
        matchQuery: e.title?.trim() || undefined,
      });
    } else if (act.intent === 'add_grocery_item') {
      const item = e.item_name?.trim();
      if (!item) continue;
      const qtyVal = typeof e.quantity === 'number' && Number.isFinite(e.quantity) ? e.quantity : undefined;
      const unitStr = e.unit?.trim() || '';
      const qtyDisplay =
        qtyVal !== undefined ? (unitStr ? `${qtyVal} ${unitStr}` : String(qtyVal)) : unitStr;
      let neededDate: string | undefined;
      if (e.needed_on_local_date) {
        const rawNeed = e.needed_on_local_date.trim().toLowerCase();
        if (rawNeed === 'tomorrow' || rawNeed === 'kal') {
          neededDate = shiftLocalYmd(todayYmd, 1);
        } else if (rawNeed === 'today' || rawNeed === 'aaj') {
          neededDate = todayYmd;
        } else if (/^\d{4}-\d{2}-\d{2}$/.test(rawNeed)) {
          neededDate = rawNeed;
        }
      }
      if (e.target_record_id) {
        ops.push({
          type: 'grocery_update',
          targetId: Number(e.target_record_id),
          item,
          ...(qtyDisplay ? { quantity: qtyDisplay } : {}),
          ...(neededDate ? { needed_date: neededDate } : {}),
        });
        continue;
      }
      ops.push({
        type: 'grocery_add',
        item,
        canonicalItem: e.canonical_item?.trim() || item.toLowerCase(),
        quantity: qtyDisplay,
        quantityValue: qtyVal,
        unit: unitStr || undefined,
        needed_date: neededDate,
        category: 'Groceries',
      });
    } else if (act.intent === 'remove_grocery_item') {
      const item = e.item_name?.trim();
      if (!item) continue;
      ops.push({
        type: 'grocery_remove',
        targetId: e.target_record_id ? Number(e.target_record_id) : undefined,
        item,
        matchQuery: e.canonical_item?.trim() || item,
      });
    } else if (act.intent === 'complete_grocery_item') {
      const item = e.item_name?.trim();
      if (!item) continue;
      ops.push({
        type: 'grocery_complete',
        targetId: e.target_record_id ? Number(e.target_record_id) : undefined,
        item,
        matchQuery: e.canonical_item?.trim() || item,
      });
    } else if (act.intent === 'lend_money') {
      const paise = typeof e.amount_paise === 'number' ? Math.round(e.amount_paise) : 0;
      const person = e.person?.trim();
      if (e.target_record_id && paise > 0) {
        ops.push({
          type: 'money_lent_update',
          targetId: Number(e.target_record_id),
          person: person || undefined,
          amount: Number((paise / 100).toFixed(2)),
          amountPaise: paise,
          currency: (e.currency || defaultCurrency || 'INR').toUpperCase(),
        });
        continue;
      }
      if (!person || paise <= 0) continue;
      ops.push({
        type: 'money_lent_add',
        person,
        amount: Number((paise / 100).toFixed(2)),
        amountPaise: paise,
        currency: (e.currency || defaultCurrency || 'INR').toUpperCase(),
        date: todayYmd,
      });
    } else if (act.intent === 'undo_last_action') {
      const targetId = e.target_record_id ? Number(e.target_record_id) : undefined;
      const sectionHint = e.category?.toLowerCase() || '';
      if (sectionHint === 'groceries' || e.item_name && !e.amount_paise && e.canonical_item === 'grocery_delete') {
        ops.push({
          type: 'grocery_remove',
          targetId,
          item: e.item_name?.trim() || undefined,
          matchQuery: e.item_name?.trim() || undefined,
        });
      } else if (sectionHint === 'health' && e.title) {
        ops.push({
          type: 'reminder_delete',
          targetId,
          title: e.title.trim(),
          matchQuery: e.title.trim(),
        });
      } else if (e.person) {
        ops.push({
          type: 'money_lent_delete',
          targetId,
          person: e.person.trim(),
          matchQuery: e.person.trim(),
        });
      } else if (e.content) {
        ops.push({
          type: 'thought_delete',
          targetId,
          content: e.content.trim(),
          matchQuery: e.content.trim(),
        });
      } else {
        ops.push({
          type: 'expense_delete',
          targetId,
          item: e.item_name?.trim() || undefined,
          matchQuery: e.item_name?.trim() || undefined,
        });
      }
    } else if (act.intent === 'record_repayment') {
      const person = e.person?.trim();
      if (!person && !e.target_record_id) continue;
      ops.push({
        type: 'money_lent_repaid',
        targetId: e.target_record_id ? Number(e.target_record_id) : undefined,
        person,
        matchQuery: person,
      });
    } else if (act.intent === 'save_thought') {
      const content = e.content?.trim();
      if (!content) continue;
      ops.push({
        type: 'thought_add',
        content,
        topic: 'General',
      });
    }
  }

  return ops;
}

function parseContextualEditOrDeleteSpan(params: {
  span: string;
  recentActions?: RecentConversationActionHint[];
  timezoneOffsetMinutes?: number;
}): SunioV2Action | null {
  const { span, recentActions, timezoneOffsetMinutes = -330 } = params;
  const lower = span.trim().toLowerCase();
  if (!recentActions || recentActions.length === 0) return null;

  const hasPronounRef =
    /\b(?:isko|isse|usko|usse|ye|yeh|woh|wo|last(?:\s+(?:wala|wali|wale|entry|record|item))?|pichhla|pichla|pichli|recent)\b/i.test(
      lower
    );

  const isDelete =
    (hasPronounRef &&
      /\b(?:hata(?:\s*do|\s*de|\s*dena|\s*o)?|delete|remove|cancel|nikal\s*do|nikaal\s*do)\b/i.test(
        lower
      )) ||
    /^(?:isko\s+hata(?:\s*do|\s*de)?|hata\s*(?:do|de)|undo|delete\s+(?:this|that|it|last))$/i.test(
      lower
    );

  if (isDelete) {
    const preferredSection: RecentConversationActionHint['section'] | null =
      /\b(?:remind(?:er)?|alarm)\b/i.test(lower)
        ? 'reminders'
        : /\b(?:grocery|list|item)\b/i.test(lower)
        ? 'grocery'
        : /\b(?:expense|entry|spending)\b/i.test(lower)
        ? 'expenses'
        : /\b(?:lent|loan|udhaar|udhar)\b/i.test(lower)
        ? 'money_lent'
        : /\b(?:thought|note)\b/i.test(lower)
        ? 'thoughts'
        : null;
    const target =
      (preferredSection ? recentActions.find((a) => a.section === preferredSection) : undefined) ||
      recentActions[0];
    if (target.section === 'expenses') {
      return {
        intent: 'delete_expense',
        entities: {
          item_name: target.label,
          target_record_id: String(target.id),
        },
        source_span: span.trim(),
        confidence: 0.94,
        needs_clarification: false,
        clarification_question: null,
      };
    }
    if (target.section === 'grocery') {
      return {
        intent: 'remove_grocery_item',
        entities: {
          item_name: target.label,
          target_record_id: String(target.id),
        },
        source_span: span.trim(),
        confidence: 0.94,
        needs_clarification: false,
        clarification_question: null,
      };
    }
    if (target.section === 'money_lent') {
      return {
        intent: 'undo_last_action',
        entities: {
          person: target.label,
          target_record_id: String(target.id),
        },
        source_span: span.trim(),
        confidence: 0.94,
        needs_clarification: false,
        clarification_question: null,
      };
    }
    if (target.section === 'reminders') {
      return {
        intent: 'undo_last_action',
        entities: {
          title: target.label,
          category: 'Health',
          target_record_id: String(target.id),
        },
        source_span: span.trim(),
        confidence: 0.94,
        needs_clarification: false,
        clarification_question: null,
      };
    }
    if (target.section === 'thoughts') {
      return {
        intent: 'undo_last_action',
        entities: {
          content: target.label,
          target_record_id: String(target.id),
        },
        source_span: span.trim(),
        confidence: 0.94,
        needs_clarification: false,
        clarification_question: null,
      };
    }
  }

  const isVagueEdit =
    hasPronounRef &&
    /\b(?:change|update|edit|badal|badlo|modify)\b/i.test(lower) &&
    !/\d+(?:\.\d+)?/.test(replaceNumberWords(lower));

  if (isVagueEdit) {
    const target = recentActions[0];
    return {
      intent: 'unknown_or_clarify',
      entities: {
        item_name: target.section === 'expenses' || target.section === 'grocery' ? target.label : null,
        person: target.section === 'money_lent' ? target.label : null,
        title: target.section === 'reminders' ? target.label : null,
        target_record_id: String(target.id),
      },
      source_span: span.trim(),
      confidence: 0.85,
      needs_clarification: true,
      clarification_question: `What update should I make to "${target.label}"? Tell me the new amount, name, or time.`,
    };
  }

  // Day/weekday reschedule for recent reminder or grocery item (e.g. "Actually kal nahi, Sunday ko.")
  const hasDayPivot =
    /\b(?:actually|nahi|nai|na|instead|not)\b/i.test(lower);
  const namedWeekdayMatch = hasDayPivot
    ? lower.match(
        /\b(sunday|monday|tuesday|wednesday|thursday|friday|saturday|ravivar|somvar|mangalvar|budhvar|guruvar|shukravar|shanivar)\b/i
      )
    : null;
  const postNegationDayMatch = !namedWeekdayMatch && hasDayPivot
    ? lower.match(
        /\b(?:nahi|nai|na|instead|not)\b[, ]*\b(parson|kal|aaj|tomorrow|today)\b/i
      )
    : null;
  const dayToken = (namedWeekdayMatch?.[1] || postNegationDayMatch?.[1] || '').toLowerCase();
  if (dayToken) {
    const schedulableTarget = recentActions.find(
      (a) => a.section === 'reminders' || a.section === 'grocery'
    );
    if (schedulableTarget) {
      const weekdayMap: Record<string, number> = {
        sunday: 0,
        ravivar: 0,
        monday: 1,
        somvar: 1,
        tuesday: 2,
        mangalvar: 2,
        wednesday: 3,
        budhvar: 3,
        thursday: 4,
        guruvar: 4,
        friday: 5,
        shukravar: 5,
        saturday: 6,
        shanivar: 6,
      };
      const nowLocal = new Date(Date.now() - timezoneOffsetMinutes * 60 * 1000);
      const todayYmd = nowLocal.toISOString().slice(0, 10);
      let targetYmd = todayYmd;
      if (dayToken === 'kal' || dayToken === 'tomorrow') {
        targetYmd = shiftLocalYmd(todayYmd, 1);
      } else if (dayToken === 'parson') {
        targetYmd = shiftLocalYmd(todayYmd, 2);
      } else if (dayToken in weekdayMap) {
        const desiredDow = weekdayMap[dayToken];
        const currentDow = nowLocal.getUTCDay();
        let diff = (desiredDow - currentDow + 7) % 7;
        if (diff === 0) diff = 7;
        targetYmd = shiftLocalYmd(todayYmd, diff);
      }

      if (schedulableTarget.section === 'reminders') {
        let hourStr = '09';
        let minStr = '00';
        if (schedulableTarget.dueAt && !Number.isNaN(Date.parse(schedulableTarget.dueAt))) {
          const prevLocal = new Date(
            Date.parse(schedulableTarget.dueAt) - timezoneOffsetMinutes * 60 * 1000
          );
          hourStr = String(prevLocal.getUTCHours()).padStart(2, '0');
          minStr = String(prevLocal.getUTCMinutes()).padStart(2, '0');
        }
        return {
          intent: 'create_reminder',
          entities: {
            title: schedulableTarget.label,
            due_at_local: `${targetYmd} ${hourStr}:${minStr}`,
            target_record_id: String(schedulableTarget.id),
          },
          source_span: span.trim(),
          confidence: 0.92,
          needs_clarification: false,
          clarification_question: null,
        };
      }

      if (schedulableTarget.section === 'grocery') {
        return {
          intent: 'add_grocery_item',
          entities: {
            item_name: schedulableTarget.label,
            canonical_item: schedulableTarget.label.toLowerCase(),
            needed_on_local_date: targetYmd,
            category: 'Groceries',
            target_record_id: String(schedulableTarget.id),
          },
          source_span: span.trim(),
          confidence: 0.92,
          needs_clarification: false,
          clarification_question: null,
        };
      }
    }
  }

  return null;
}

function tryResolvePendingClarificationSpan(params: {
  raw: string;
  pendingClarification: PendingClarificationHint | null | undefined;
  defaultCurrency: string;
}): SunioV2Action | null {
  const { raw, pendingClarification, defaultCurrency } = params;
  if (!pendingClarification) return null;
  const cleaned = raw.trim();
  if (!cleaned || cleaned.includes('?')) return null;

  const stopRe =
    /^(?:hi|hello|hey|ok|okay|yes|no|nahi|nai|na|cancel|stop|nevermind|never\s+mind|forget\s+it|nothing)$/i;
  if (stopRe.test(cleaned)) return null;

  // Case 1: Pending lending clarification waiting for recipient name
  if (pendingClarification.amountPaise && pendingClarification.amountPaise > 0 && !pendingClarification.person) {
    const candidateMatch = cleaned.match(
      /^(?:maine\s+|i\s+(?:lent|gave)\s+(?:to\s+)?)?(?:to\s+)?([A-Za-z\u0900-\u0D7F]+(?:\s+(?!(?:ko|को|কে|కు|ಗೆ|diya|diye|lent|gave)\b)[A-Za-z\u0900-\u0D7F]+)?)(?:\s+(?:ko|को|কে|కు|ಗೆ))?(?:\s+(?:diya|diye|lent|gave))?$/iu
    );
    const candidate = candidateMatch?.[1]?.trim();
    const invalidNames =
      /^(?:i|me|my|you|he|she|it|they|we|someone|anyone|usko|usse|unko|unhe|isko|isse|actually|nahi|nai|na|kal|aaj|tomorrow|today|yaad|remind|reminder|potato|milk|rupaye|rupees|rs|inr|usd|money|amount|expense|grocery|add|kar)$/i;
    const isCommandPhrase =
      /\b(?:actually|nahi|nai|kal|aaj|tomorrow|today|yaad|remind|reminder|kilo|kg|gram|add|kar|hata|delete|cancel|change|update)\b/i.test(
        cleaned
      );
    if (
      candidate &&
      candidate.length >= 2 &&
      candidate.split(/\s+/).length <= 3 &&
      !isCommandPhrase &&
      !invalidNames.test(candidate) &&
      !/\d/.test(candidate)
    ) {
      return {
        intent: 'lend_money',
        entities: {
          person: titleCase(candidate),
          amount_paise: pendingClarification.amountPaise,
          currency: pendingClarification.currency || defaultCurrency,
        },
        source_span: cleaned,
        confidence: 0.94,
        needs_clarification: false,
        clarification_question: null,
      };
    }
  }

  // Case 2: Pending lending clarification waiting for amount
  if (pendingClarification.person && (!pendingClarification.amountPaise || pendingClarification.amountPaise <= 0)) {
    const norm = replaceNumberWords(cleaned);
    const nums = [...norm.matchAll(/(?<![\p{L}\p{M}\p{N}])(\d+(?:\.\d+)?)(?![\p{L}\p{M}\p{N}])/gu)];
    if (nums.length === 1 && norm.split(/\s+/).length <= 5) {
      const amount = Number(nums[0][1]);
      if (Number.isFinite(amount) && amount > 0) {
        return {
          intent: 'lend_money',
          entities: {
            person: pendingClarification.person,
            amount_paise: Math.round(amount * 100),
            currency: pendingClarification.currency || defaultCurrency,
          },
          source_span: cleaned,
          confidence: 0.94,
          needs_clarification: false,
          clarification_question: null,
        };
      }
    }
  }

  // Case 3: Pending reminder clarification waiting for task title
  if (pendingClarification.dueAtLocal && !pendingClarification.title) {
    const looksLikeNewCommand =
      /\b(?:rupaye|rupees|rs|inr|kharch|spent|liya|liye|udhaar|udhar|lent|kilo|kg|add\s+kar|actually|nahi)\b|\d+\s*(?:baje|am|pm)\b/i.test(
        cleaned
      );
    const looksLikeGibberish =
      /[bcdfghjklmnpqrstvwxyz]{5,}/i.test(cleaned) ||
      (/\b[a-z]{6,}\b/i.test(cleaned) && !/[aeiou]/i.test(cleaned));
    if (!looksLikeNewCommand && !looksLikeGibberish && cleaned.length >= 2 && cleaned.length <= 120) {
      return {
        intent: 'create_reminder',
        entities: {
          title: cleaned.charAt(0).toUpperCase() + cleaned.slice(1),
          due_at_local: pendingClarification.dueAtLocal,
          relative_minutes: pendingClarification.relativeMinutes ?? null,
        },
        source_span: cleaned,
        confidence: 0.92,
        needs_clarification: false,
        clarification_question: null,
      };
    }
  }

  // Case 4: Pending expense missing price (Case B follow-up, e.g. "30 rupaye" or "20 each" or "60 total")
  if (
    pendingClarification.itemName &&
    pendingClarification.priceMode === 'missing' &&
    (!pendingClarification.amountPaise || pendingClarification.amountPaise <= 0)
  ) {
    const norm = normalizeAsrCurrencyTerms(replaceNumberWords(cleaned));
    const nums = [...norm.matchAll(/(?<![\p{L}\p{M}\p{N}])(\d+(?:\.\d+)?)(?![\p{L}\p{M}\p{N}])/gu)];
    if (nums.length === 1 && norm.split(/\s+/).length <= 8) {
      const enteredVal = Number(nums[0][1]);
      if (Number.isFinite(enteredVal) && enteredVal > 0) {
        const qty = pendingClarification.quantity ?? 1;
        const unit = pendingClarification.unit ?? null;
        const isEachFollowUp =
          /\b(?:each|apiece|per\s+\w+|har\s*1|har\s*ek|ek\s*ka)\b/i.test(norm);
        const unitPricePaise = isEachFollowUp ? Math.round(enteredVal * 100) : null;
        const totalPaise = isEachFollowUp && unitPricePaise ? Math.round(qty * unitPricePaise) : Math.round(enteredVal * 100);
        const priceMode: PriceMode = isEachFollowUp ? 'unit' : 'total';
        const canon = canonicalizeItem(pendingClarification.itemName);
        return {
          intent: 'record_expense',
          entities: {
            item_name: canon.display,
            canonical_item: pendingClarification.canonicalItem || canon.canonical,
            category: pendingClarification.category || inferExpenseCategoryV2(canon.display),
            quantity: pendingClarification.quantity ?? null,
            unit,
            unit_price_paise: unitPricePaise,
            amount_paise: totalPaise,
            price_mode: priceMode,
            currency: pendingClarification.currency || defaultCurrency,
          },
          source_span: cleaned,
          confidence: 0.94,
          needs_clarification: false,
          clarification_question: null,
        };
      }
    }
  }

  // Case 5: Pending ambiguous total-vs-each expense (Case D follow-up, e.g. "total", "combined", "each", "har ek")
  if (
    pendingClarification.itemName &&
    pendingClarification.priceMode === 'ambiguous' &&
    typeof pendingClarification.candidateAmountPaise === 'number' &&
    pendingClarification.candidateAmountPaise > 0 &&
    typeof pendingClarification.quantity === 'number' &&
    pendingClarification.quantity > 1
  ) {
    const norm = normalizeAsrCurrencyTerms(replaceNumberWords(cleaned)).toLowerCase();
    const qty = pendingClarification.quantity;
    const candidatePaise = pendingClarification.candidateAmountPaise;
    const isTotalReply =
      /\b(?:total|in\s+total|combined|all\s+together|all\s+of\s+them|dono|teeno|sab\s+mila(?:ke|kar)|milake|kul)\b/i.test(
        norm
      );
    const isEachReply =
      /\b(?:each|apiece|per\s+\w+|har\s*1|har\s*ek|single|one|ek\s*ka|separate)\b/i.test(norm);
    const explicitNums = [...norm.matchAll(/(?<![\p{L}\p{M}\p{N}])(\d+(?:\.\d+)?)(?![\p{L}\p{M}\p{N}])/gu)].map((m) =>
      Number(m[1])
    );

    if (isTotalReply !== isEachReply) {
      const canon = canonicalizeItem(pendingClarification.itemName);
      if (isEachReply) {
        const unitPaise =
          explicitNums.length === 1 && explicitNums[0] > 0
            ? Math.round(explicitNums[0] * 100)
            : candidatePaise;
        return {
          intent: 'record_expense',
          entities: {
            item_name: canon.display,
            canonical_item: pendingClarification.canonicalItem || canon.canonical,
            category: pendingClarification.category || inferExpenseCategoryV2(canon.display),
            quantity: qty,
            unit: pendingClarification.unit ?? null,
            unit_price_paise: unitPaise,
            amount_paise: Math.round(qty * unitPaise),
            price_mode: 'unit',
            currency: pendingClarification.currency || defaultCurrency,
          },
          source_span: cleaned,
          confidence: 0.95,
          needs_clarification: false,
          clarification_question: null,
        };
      }
      const totalPaise =
        explicitNums.length === 1 && explicitNums[0] > 0
          ? Math.round(explicitNums[0] * 100)
          : candidatePaise;
      return {
        intent: 'record_expense',
        entities: {
          item_name: canon.display,
          canonical_item: pendingClarification.canonicalItem || canon.canonical,
          category: pendingClarification.category || inferExpenseCategoryV2(canon.display),
          quantity: qty,
          unit: pendingClarification.unit ?? null,
          unit_price_paise: null,
          amount_paise: totalPaise,
          price_mode: 'total',
          currency: pendingClarification.currency || defaultCurrency,
        },
        source_span: cleaned,
        confidence: 0.95,
        needs_clarification: false,
        clarification_question: null,
      };
    }
  }

  return null;
}

export function parseUtteranceV2Deterministically(params: {
  rawText: string;
  kb: RetrievedKnowledgeContext;
  defaultCurrency: string;
  todayYmd: string;
  localTimeHm: string;
  timezoneOffsetMinutes: number;
  nowMs?: number;
  language: AppLanguage;
  recentActions?: RecentConversationActionHint[];
  pendingClarification?: PendingClarificationHint | null;
}): DeterministicParseResult | null {
  const raw = params.rawText.trim();
  const nowMs = params.nowMs ?? Date.now();
  if (!raw || raw.length > 600) return null;

  // Defer explicit open-ended workspace questions & ambiguous multi-record edits when not cleanly matched
  if (raw.includes('?')) return null;

  // Follow-up resolution for a preceding pending clarification turn (e.g. "Who did you lend INR 500 to?" -> "Rajeyo ko", or "total" / "each")
  const followUpAction = tryResolvePendingClarificationSpan({
    raw,
    pendingClarification: params.pendingClarification,
    defaultCurrency: params.defaultCurrency,
  });

  if (!followUpAction) {
    if (/\b(?:kitna|kitne|how\s+much|what|who|kaun|kya)\b/i.test(raw)) {
      return null;
    }
    const normalizedForTotalCheck = normalizeAsrCurrencyTerms(replaceNumberWords(raw));
    const hasNumericTotalCue =
      /\b(?:total|in\s+total|sab\s+mila(?:ke|kar)|milake|milakar|kul|combined)\s+(?:rs\.?|inr|₹|\$)?\s*\d+(?:\.\d+)?|\d+(?:\.\d+)?\s*(?:rupaye|rupees?|rs\.?|inr)?\s+(?:total|in\s+total|sab\s+mila(?:ke|kar)|kul)\b/i.test(
        normalizedForTotalCheck
      );
    if (
      /\btotal\b/i.test(raw) &&
      (/\btotal\s+(?:expense|expenses|spending|kharch|kharcha|batao|bata|check|show)\b/i.test(raw) ||
        !hasNumericTotalCue)
    ) {
      return null;
    }
  }
  if (followUpAction) {
    const v2Output: SunioV2ParserOutput = {
      actions: [followUpAction],
      needs_clarification: false,
      clarification_question: null,
    };
    const operations = convertV2ActionsToOperations({
      actions: [followUpAction],
      defaultCurrency: params.defaultCurrency,
      todayYmd: params.todayYmd,
      localTimeHm: params.localTimeHm,
      timezoneOffsetMinutes: params.timezoneOffsetMinutes,
      nowMs,
    });
    const firstTitle =
      followUpAction.entities.person || followUpAction.entities.title || 'Update';
    return {
      ruleLabel: `v2_followup_${followUpAction.intent}`,
      transcript: raw,
      reasoning: 'Resolved missing detail from previous clarification prompt.',
      needsClarification: false,
      clarificationQuestion: '',
      replyText: `Done. ${operations.length} update saved.`,
      conversationTitle: String(firstTitle).slice(0, 40),
      operations,
      v2Output,
      mathEquation: null,
    };
  }

  const spans = splitMajorSemanticSpans(raw);
  if (spans.length === 0) return null;

  const actions: SunioV2Action[] = [];
  let mathEquation: string | null = null;
  let sharedGroceryDate: string | null = null;
  let resolvedSpanCount = 0;

  for (const span of spans) {
    // 1) Pure calculation span (never treat phone numbers or dates as arithmetic)
    const looksLikePhoneOrDate =
      /(?:\+\d{1,3}[\s.-]?)?\b\d{8,15}\b|(?:\+\d{1,3}[\s.-]?)?\d{3,5}[\s.-]\d{4,6}|\b(?:\d{4}[-/]\d{1,2}[-/]\d{1,2}|\d{1,2}[-/]\d{1,2}[-/]\d{2,4})\b|\b(?:phone|mobile|mob|number|no\.?|contact|date|birthday|bday)\b/i.test(
        span
      );
    const hasActionCue =
      /(?:\b(?:expense|spent|spend|kharch|kharida|kharidi|liya|li|liye|bought|paid|pay|rupaye|rupees?|rs\.?|inr|usd|lent|loaned|udhaar|udhar|diya|diye|remind|yaad|kal|tomorrow|aaj|baje|minute|hour|grocery|groceries|milk|doodh|bread|aloo|matar|tamatar|chocolate|petrol|list)\b|₹|\$)/iu.test(
        span
      );
    if (!hasActionCue && !looksLikePhoneOrDate) {
      const preCalc = parseLiveUtteranceDeterministically(span);
      if (
        preCalc &&
        preCalc.mathSteps.length >= 1 &&
        preCalc.mathEquation &&
        preCalc.mathResultPaise !== null &&
        preCalc.items.length === 0
      ) {
        mathEquation = preCalc.mathEquation;
        actions.push({
          intent: 'calculate',
          entities: { expression: span },
          source_span: span,
          confidence: 0.98,
          needs_clarification: false,
          clarification_question: null,
        });
        resolvedSpanCount += 1;
        continue;
      }
    }

    // 1b) Contextual delete / vague update ("isko hata", "last wala change kar")
    const ctxEditOrDelete = parseContextualEditOrDeleteSpan({
      span,
      recentActions: params.recentActions,
      timezoneOffsetMinutes: params.timezoneOffsetMinutes,
    });
    if (ctxEditOrDelete) {
      actions.push(ctxEditOrDelete);
      resolvedSpanCount += 1;
      continue;
    }

    // 2) Thought / note span
    const thought = parseThoughtSpan(span);
    if (thought) {
      actions.push(thought);
      resolvedSpanCount += 1;
      continue;
    }

    // 3) Reminder span
    const rem = parseReminderSpan(
      span,
      params.timezoneOffsetMinutes,
      nowMs,
      params.recentActions,
      params.pendingClarification
    );
    if (rem) {
      actions.push(rem);
      resolvedSpanCount += 1;
      continue;
    }

    // 4) Lending / repayment / ambiguous transfer span
    const hasCorrectionCueOnSpan =
      /(?:\b(?:actually|sorry|i\s*mean|wait|nahi|nai|na|not|instead|matlab)\b|नहीं|আসলে|না|నిజానికి|కాదు|ನಿಜವಾಗಿಯೂ|ಅಲ್ಲ)/iu.test(
        span
      );
    if (!hasCorrectionCueOnSpan) {
      const lentOrClarify = parseLendingOrAmbiguousSpan(
        span,
        params.defaultCurrency,
        params.kb
      );
      if (lentOrClarify) {
        actions.push(lentOrClarify);
        resolvedSpanCount += 1;
        continue;
      }
    }

    // 5) Grocery add / remove / complete span
    const groceryResult = parseGroceryManagementSpan(span, params.todayYmd, sharedGroceryDate);
    if (groceryResult && groceryResult.actions.length > 0) {
      if (groceryResult.neededDate) sharedGroceryDate = groceryResult.neededDate;
      actions.push(...groceryResult.actions);
      resolvedSpanCount += 1;
      continue;
    }

    // 6) Expense group / product-level / inline correction span
    const expActions = parseExpenseGroupSpan({
      span,
      kb: params.kb,
      defaultCurrency: params.defaultCurrency,
      todayYmd: params.todayYmd,
      recentActions: params.recentActions,
      pendingClarification: params.pendingClarification,
    });
    if (expActions && expActions.length > 0) {
      actions.push(...expActions);
      resolvedSpanCount += 1;
      continue;
    }
  }

  if (resolvedSpanCount !== spans.length || actions.length === 0) {
    return null;
  }

  const clarifyActions = actions.filter(
    (a) => a.needs_clarification || a.intent === 'unknown_or_clarify'
  );
  const needsClarification = clarifyActions.length > 0;
  const clarificationQuestion =
    clarifyActions.find((a) => a.clarification_question)?.clarification_question || '';

  const v2Output: SunioV2ParserOutput = {
    actions,
    needs_clarification: needsClarification,
    clarification_question: needsClarification ? clarificationQuestion || null : null,
  };

  const operations = convertV2ActionsToOperations({
    actions,
    defaultCurrency: params.defaultCurrency,
    todayYmd: params.todayYmd,
    localTimeHm: params.localTimeHm,
    timezoneOffsetMinutes: params.timezoneOffsetMinutes,
    nowMs,
  });

  const firstTitle =
    actions[0]?.entities.item_name ||
    actions[0]?.entities.title ||
    actions[0]?.entities.person ||
    actions[0]?.entities.content ||
    (mathEquation ? `Calc: ${mathEquation}` : 'Update');

  const count = operations.length;
  const replyText =
    count > 0 && needsClarification
      ? `Saved ${count} clear update${count === 1 ? '' : 's'}. ${clarificationQuestion}`
      : needsClarification
      ? clarificationQuestion
      : count > 0
      ? `Done. ${count} ${count === 1 ? 'update' : 'updates'} saved.`
      : mathEquation || 'Done.';

  return {
    ruleLabel: actions.length > 1 ? 'v2_multi_action_segmented' : `v2_${actions[0].intent}`,
    transcript: raw,
    reasoning: `Segmented into ${actions.length} independent v2 action(s).`,
    needsClarification,
    clarificationQuestion,
    replyText,
    conversationTitle: String(firstTitle).slice(0, 40),
    operations,
    v2Output,
    mathEquation,
  };
}

export function tryFastDeterministicPipeline(params: {
  rawText: string;
  kb: RetrievedKnowledgeContext;
  defaultCurrency: string;
  todayYmd: string;
  localTimeHm: string;
  timezoneOffsetMinutes: number;
  nowMs?: number;
  language: AppLanguage;
  recentActions?: RecentConversationActionHint[];
  pendingClarification?: PendingClarificationHint | null;
}): DeterministicParseResult | null {
  return parseUtteranceV2Deterministically(params);
}
