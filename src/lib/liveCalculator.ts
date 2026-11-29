export type CalcOperator = '+' | '-' | '*' | '/';

export interface LiveCalcStep {
  id: string;
  operator: CalcOperator;
  amountPaise: number;
  amount: number;
  label?: string;
}

export interface LiveCalculatedItem {
  id: string;
  label: string;
  amountPaise: number;
  amount: number;
  kind: 'expense' | 'money_lent';
  detail?: string;
}

export interface LiveCalculationResult {
  hasCalculation: boolean;
  recognizedExpression: string | null;
  mathEquation: string | null;
  mathResultPaise: number | null;
  mathResult: number | null;
  mathSteps: LiveCalcStep[];
  items: LiveCalculatedItem[];
  runningExpensePaise: number;
  runningExpenseTotal: number;
  runningLentPaise: number;
  runningLentTotal: number;
  mathPreview: string | null;
}

const CORRECTION_PREFIX_RE =
  /^(?:actually|sorry|wait|oops|no|nahi|na|nah|i mean|matlab|correction|change that to|make it|update that to)\b/i;

const REMOVE_LAST_RE =
  /\b(?:hata\s*do|hatado|remove|delete|cancel|nikal\s*do|nikaal\s*do)\b/i;

const FOLLOW_UP_OP_RE =
  /\b(?:isme|issme|usme|ab|fir|phir|then|and|aur|now)\b/i;

const LENT_KEYWORDS_RE = /\b(lent|lend|udhaar|udhar|borrowed|diya|diye|owes|loan)\b/i;
const EXPENSE_SPEND_HINT_RE =
  /(?:₹|rs\.?|rupaye|rupees?|bucks?|spent|spend|paid|pay|kharch|bought|liya|liye|ka\b|ki\b|ke\b)/i;
const REMINDER_OR_NON_EXPENSE_RE =
  /\b(remind|reminder|yaad|alarm|schedule|meeting|appointment|kal|tomorrow|minutes?|mins?|hours?|hrs?|baje|am|pm|phone|mobile|number|call|contact|dial|birthday|date|otp|pin|code|address|flat|room|floor|sector|block|gate|house|apt|apartment|suite|plot|password|passcode|pincode|zip|seat|platform|train|flight)\b/i;

function toPaise(val: number): number {
  if (!Number.isFinite(val)) return 0;
  return Math.round(val * 100);
}

export function formatPaiseAmount(paise: number): string {
  const num = paise / 100;
  if (paise % 100 === 0) return String(num);
  return num.toFixed(2).replace(/\.?0+$/, '');
}

export function opSymbol(op: CalcOperator): string {
  if (op === '-') return '−';
  if (op === '*') return '×';
  if (op === '/') return '÷';
  return '+';
}

const MULTILINGUAL_NUMBER_WORDS: Record<string, string> = {
  zero: '0', one: '1', two: '2', three: '3', four: '4', five: '5',
  six: '6', seven: '7', eight: '8', nine: '9', ten: '10',
  eleven: '11', twelve: '12', thirteen: '13', fourteen: '14', fifteen: '15',
  sixteen: '16', seventeen: '17', eighteen: '18', nineteen: '19', twenty: '20',
  thirty: '30', forty: '40', fifty: '50', sixty: '60', seventy: '70', eighty: '80', ninety: '90', hundred: '100', thousand: '1000',
  shunya: '0', ek: '1', do: '2', teen: '3', char: '4', chaar: '4', paanch: '5', panch: '5',
  chhe: '6', che: '6', saat: '7', aath: '8', nau: '9', das: '10',
  gyarah: '11', barah: '12', terah: '13', chaudah: '14', pandrah: '15',
  solah: '16', satrah: '17', atharah: '18', unnis: '19', bees: '20',
  ikkes: '21', baees: '22', pachees: '25', pachhees: '25', pachis: '25', tees: '30',
  chalis: '40', chaalis: '40', paitalis: '45', pachas: '50', pachaas: '50', pachpan: '55',
  sath: '60', sattar: '70', pachhattar: '75', assi: '80', nabbe: '90', sau: '100', hazaar: '1000', hazar: '1000',
  'शून्य': '0', 'एक': '1', 'दो': '2', 'तीन': '3', 'चार': '4', 'पाँच': '5', 'पांच': '5',
  'छह': '6', 'सात': '7', 'आठ': '8', 'नौ': '9', 'दस': '10',
  'ग्यारह': '11', 'बारह': '12', 'तेरह': '13', 'चौदह': '14', 'पंद्रह': '15',
  'सोलह': '16', 'सत्रह': '17', 'अठारह': '18', 'उन्नीस': '19', 'बीस': '20',
  'तीस': '30', 'चालीस': '40', 'पचास': '50', 'साठ': '60', 'सत्तर': '70', 'अस्सी': '80', 'नब्बे': '90', 'सौ': '100',
  'শূন্য': '0', 'এক': '1', 'দুই': '2', 'তিন': '3', 'চার': '4', 'পাঁচ': '5',
  'ছয়': '6', 'সাত': '7', 'আট': '8', 'নয়': '9', 'দশ': '10',
  'এগারো': '11', 'বারো': '12', 'তেরো': '13', 'চৌদ্দ': '14', 'পনেরো': '15',
  'ষোলো': '16', 'সতেরো': '17', 'আঠারো': '18', 'উনিশ': '19', 'কুড়ি': '20', 'বিশ': '20',
  'సున్నా': '0', 'ఒకటి': '1', 'రెండు': '2', 'మూడు': '3', 'నాలుగు': '4', 'ఐదు': '5',
  'ఆరు': '6', 'ఏడు': '7', 'ఎనిమిది': '8', 'తొమ్మిది': '9', 'పది': '10',
  'పదకొండు': '11', 'పన్నెండు': '12', 'పదమూడు': '13', 'పద్నాలుగు': '14', 'పదిహేను': '15',
  'పదహారు': '16', 'పదిహేడు': '17', 'పద్దెనిమిది': '18', 'పందొమ్మిది': '19', 'ఇరవై': '20',
  'ಸೊನ್ನೆ': '0', 'ಒಂದು': '1', 'ಎರಡು': '2', 'ಮೂರು': '3', 'ನಾಲ್ಕು': '4', 'ಐದು': '5',
  'ಆರು': '6', 'ಏಳು': '7', 'ಎಂಟು': '8', 'ಒಂಬತ್ತು': '9', 'ಹತ್ತು': '10',
  'ಹನ್ನೊಂದು': '11', 'ಹನ್ನೆರಡು': '12', 'ಹದಿಮೂರು': '13', 'ಹದಿನಾಲ್ಕು': '14', 'ಹದಿನೈದು': '15',
  'ಹದಿನಾರು': '16', 'ಹದಿನೇಳು': '17', 'ಹದಿನೆಂಟು': '18', 'ಹತ್ತೊಂಬತ್ತು': '19', 'ಇಪ್ಪತ್ತು': '20',
};

const HINGLISH_MULT_ONES: Record<string, number> = {
  ek: 1, one: 1, do: 2, two: 2, teen: 3, three: 3, char: 4, chaar: 4, four: 4,
  paanch: 5, panch: 5, five: 5, chhe: 6, che: 6, six: 6, saat: 7, seven: 7,
  aath: 8, eight: 8, nau: 9, nine: 9,
};

const HINDI_IMP_PREV_RE =
  /^(?:kar|jod|ghata|kam|daal|dal|hata|nikal|nikaal|badal|change|update|edit|delete|remove|cancel|set|add|minus|multiply|divide|laga|bhej|de|le|rakh|bata|likh|tick)$/i;

function replaceStandaloneNumberWords(input: string): string {
  const expanded = input.replace(
    /\b(ek|one|do|two|teen|three|char|chaar|four|paanch|panch|five|chhe|che|six|saat|seven|aath|eight|nau|nine)\s+(sau|hundred|hazaar|hazar|thousand)\b/gi,
    (_, nWord: string, multWord: string) => {
      const base = HINGLISH_MULT_ONES[nWord.toLowerCase()];
      if (!base) return `${nWord} ${multWord}`;
      const mult = /haza+r|thousand/i.test(multWord) ? 1000 : 100;
      return String(base * mult);
    }
  );
  const parts = expanded.split(/([\s.,!?;:()]+)/);
  let lastWord = '';
  return parts
    .map((part) => {
      if (/^[\s.,!?;:()]+$/.test(part)) return part;
      const lower = part.toLowerCase();
      let mapped = MULTILINGUAL_NUMBER_WORDS[lower] ?? part;
      if (lower === 'do' && HINDI_IMP_PREV_RE.test(lastWord)) {
        mapped = part;
      }
      lastWord = lower;
      return mapped;
    })
    .join('');
}

function stripNonCalcNumbers(input: string): string {
  return replaceStandaloneNumberWords(input)
    // Formatted or grouped phone numbers: +91 98765-43210, 98765-43210, 98765 43210, (987) 654-3210
    .replace(/(?:\+\d{1,3}[\s.-]?)?\(?\d{3,5}\)?[\s.-]\d{3,5}(?:[\s.-]\d{3,5})?\b/g, (full) => {
      const digitsOnly = full.replace(/\D/g, '');
      return digitsOnly.length >= 8 ? ' ' : full;
    })
    // Phone numbers (8-15 consecutive digits, optional country code)
    .replace(/(?:\+\d{1,3}[\s-]?)?\b\d{8,15}\b/g, ' ')
    // Explicitly labeled phone / contact / PIN / address / identifier numbers
    .replace(/\b(?:phone|mobile|mob|contact|call|dial|whatsapp|number|no\.?|otp|pin)\s*(?:is|hai|:|-)?\s*\+?\d[\d\s-]{4,16}\b/gi, ' ')
    .replace(/\b(?:flat|room|floor|sector|block|gate|house|apt|apartment|suite|plot|seat|platform|bus|train|flight|order|password|passcode|pincode|zip|code|pin|id)\s*(?:no\.?|number|is|hai|#|:|-)?\s*[A-Z0-9-]*\d+[A-Z0-9-]*\b/gi, ' ')
    // Full dates: YYYY-MM-DD, YYYY/MM/DD, DD-MM-YYYY, DD/MM/YYYY, DD-MM-YY, DD/MM/YY
    .replace(/\b(?:\d{4}[-/]\d{1,2}[-/]\d{1,2}|\d{1,2}[-/]\d{1,2}[-/]\d{2,4})\b/g, ' ')
    // Context-qualified short dates like "date 29/11", "on 12-05", "tarikh 15/08"
    .replace(/\b(?:date|on|from|till|until|tarikh|tareekh|birthday|bday|due|meeting|exam)\s+(?:is\s+)?\d{1,2}[-/]\d{1,2}\b/gi, ' ')
    // Clock times like "8 baje", "10:30 am", "5 pm", "14:30"
    .replace(/\b\d{1,2}:\d{2}(?:\s*(?:am|pm))?\b/gi, ' ')
    .replace(/\b\d{1,2}\s*(?:am|pm|baje)\b/gi, ' ')
    // Durations & ordinals like "10 minutes", "25th"
    .replace(/\b\d+\s*(?:minutes?|mins?|hours?|hrs?|days?|weeks?|months?|years?)\b/gi, ' ')
    .replace(/\b\d+(?:st|nd|rd|th)\b/gi, ' ');
}

function normalizeMathOperators(input: string): string {
  return input
    .toLowerCase()
    .replace(/[−–—]/g, '-')
    .replace(/[×✕]/g, '*')
    .replace(/÷/g, '/')
    .replace(/\b(?:plus|add|jodo|jod\s*do)\b|(?:जोड़ो|জোড়া|যোগ|కూడు|కలుపు|ಕೂಡಿಸು|ಸೇರಿಸು)/gi, ' + ')
    .replace(/\b(?:minus|subtract|ghatao|kam\s*kar(?:\s*do)?)\b|(?:घटाओ|कम\s*करो|বিয়োগ|বাদ\s*দাও|తీసివేయి|తగ్గించు|ಕಳೆ)/gi, ' - ')
    .replace(/\b(?:multiplied\s+by|multiply(?:\s+by|\s+kar(?:\s+do)?)?|into|guna|times)\b|(?:गुना|গুণ|గుణించు|ಗುಣಿಸು)/gi, ' * ')
    .replace(/\b(?:divided\s+by|divide(?:\s+by|\s+kar(?:\s+do)?)?|bhaag(?:\s+do)?)\b|(?:भाग|ভাগ|భాగించు|ಭಾಗಿಸು)/gi, ' / ')
    .replace(/(\d+(?:\.\d+)?)\s*x\s*(\d+(?:\.\d+)?)/gi, '$1 * $2')
    .replace(/\s+/g, ' ')
    .trim();
}

function hasExplicitMathKeyword(clause: string): boolean {
  return /\b(?:plus|add|jodo|jod\s*do|minus|subtract|ghatao|kam\s*kar|into|multiply|guna|times|divide|bhaag|divided\s+by|total\s+kitna|calculate|hisab)\b|(?:जोड़ो|घटाओ|गुना|भाग|যোগ|বিয়োগ|গুণ|ভাগ|కూడు|తీసివేయి|గుణించు|భాగించు|ಕೂಡಿಸು|ಕಳೆ|ಗುಣಿಸು|ಭಾಗಿಸು)|[+\-*/×÷=]/i.test(
    clause
  );
}

function evaluateStandardPrecedence(tokens: string[]): number | null {
  // Returns integer paise
  const values: number[] = [];
  const ops: string[] = [];

  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i];
    if (i % 2 === 0) {
      const n = Number(t);
      if (!Number.isFinite(n)) return null;
      if (ops.length > 0 && (ops[ops.length - 1] === '*' || ops[ops.length - 1] === '/')) {
        const op = ops.pop()!;
        const prevPaise = values.pop()!;
        if (op === '/' && n === 0) return null;
        const nextVal = op === '*' ? Math.round(prevPaise * n) : Math.round(prevPaise / n);
        values.push(nextVal);
      } else {
        values.push(toPaise(n));
      }
    } else {
      ops.push(t);
    }
  }

  let accPaise = values[0];
  for (let i = 0; i < ops.length; i++) {
    accPaise = ops[i] === '+' ? accPaise + values[i + 1] : accPaise - values[i + 1];
  }
  return Number.isFinite(accPaise) ? accPaise : null;
}

export function evaluateCalcSteps(steps: LiveCalcStep[]): {
  equation: string | null;
  resultPaise: number | null;
} {
  if (steps.length === 0) {
    return { equation: null, resultPaise: null };
  }

  if (steps.length === 1 && steps[0].label === '__incremental__') {
    const numStr = formatPaiseAmount(steps[0].amountPaise);
    const resultPaise =
      steps[0].operator === '-' ? -steps[0].amountPaise : steps[0].amountPaise;
    const eq =
      steps[0].operator === '-'
        ? `−${numStr}`
        : `${opSymbol(steps[0].operator)} ${numStr}`;
    return { equation: eq, resultPaise };
  }

  // Evaluate sequentially (calculator accumulator semantics for voice steps)
  let accPaise = steps[0].operator === '-' ? -steps[0].amountPaise : steps[0].amountPaise;
  let exprParts: string[] = [
    steps[0].operator === '-' ? `−${formatPaiseAmount(steps[0].amountPaise)}` : formatPaiseAmount(steps[0].amountPaise),
  ];

  let prevWasAddSub = true;
  for (let i = 1; i < steps.length; i++) {
    const st = steps[i];
    const numStr = formatPaiseAmount(st.amountPaise);
    if (st.operator === '+') {
      accPaise += st.amountPaise;
      exprParts.push(`+ ${numStr}`);
      prevWasAddSub = true;
    } else if (st.operator === '-') {
      accPaise -= st.amountPaise;
      exprParts.push(`− ${numStr}`);
      prevWasAddSub = true;
    } else if (st.operator === '*') {
      const factor = st.amountPaise / 100;
      accPaise = Math.round(accPaise * factor);
      if (prevWasAddSub && exprParts.length > 1) {
        exprParts = [`(${exprParts.join(' ')}) × ${numStr}`];
      } else {
        exprParts.push(`× ${numStr}`);
      }
      prevWasAddSub = false;
    } else if (st.operator === '/') {
      const divisor = st.amountPaise / 100;
      if (divisor !== 0) {
        accPaise = Math.round(accPaise / divisor);
      }
      if (prevWasAddSub && exprParts.length > 1) {
        exprParts = [`(${exprParts.join(' ')}) ÷ ${numStr}`];
      } else {
        exprParts.push(`÷ ${numStr}`);
      }
      prevWasAddSub = false;
    }
  }

  const eq = `${exprParts.join(' ')} = ${formatPaiseAmount(accPaise)}`;
  return { equation: eq, resultPaise: accPaise };
}

function extractPostOpFromNaturalClause(clause: string): {
  operator: CalcOperator;
  value: number;
} | null {
  const sanitized = stripNonCalcNumbers(clause);
  const normalized = normalizeMathOperators(sanitized);

  // Pattern A: "20 -" or "- 20" or "20 *" or "5 * se" or "ab 5 * kar" -> operator + single number
  const opNum = normalized.match(/([+\-*/])\s*(\d+(?:\.\d+)?)/);
  if (opNum) {
    return { operator: opNum[1] as CalcOperator, value: Number(opNum[2]) };
  }
  const numOp = normalized.match(/(\d+(?:\.\d+)?)\s*(?:se|by|ko)?\s*([+\-*/])/);
  if (numOp) {
    return { operator: numOp[2] as CalcOperator, value: Number(numOp[1]) };
  }
  return null;
}

function cleanItemLabel(clause: string): string {
  const cleaned = clause
    .replace(CORRECTION_PREFIX_RE, '')
    .replace(/(?:₹|rs\.?|inr|usd|\$)\s*\d+(?:\.\d+)?/gi, '')
    .replace(
      /\b\d+(?:\.\d+)?\s*(?:rupaye|rupees?|rs\.?|inr|bucks?|kg|grams?|gm|g|ml|litres?|ltr|packets?|packs?|pcs?|pieces?|dozens?|cups?|coffees?|items?)\b/gi,
      ''
    )
    .replace(/\b\d+(?:\.\d+)?\b/g, '')
    .replace(
      /\b(aaj|today|spent|spend|paid|pay|bought|liya|liye|li|kiya|kiye|laga|lag|gaye|gaya|par|pe|mein|me|tha|thi|the|hai|actually|sorry|wait|nahi|only|isme|issme|usme|woh|wo|ye|yeh|isko|ka|ki|ke|ko|se|for|at|per|each|apiece|plus|minus|into|times|divided|by|jod|jodo|ghatao|kar|do|de)\b/gi,
      ''
    )
    .replace(/[+\-*/%()=]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  if (!cleaned) return 'Item';
  return cleaned.charAt(0).toUpperCase() + cleaned.slice(1);
}

function extractClauseAmount(clause: string): { amountPaise: number; detail?: string } | null {
  const sanitized = stripNonCalcNumbers(clause);

  // 1) Unit price multiplication: "2 kg aloo at 30 per kg", "3 coffees 120 each"
  const unitMulMatch = sanitized.match(
    /(\d+(?:\.\d+)?)\s*(?:kg|g|l|ltr|litres?|pcs?|pieces?|packets?|packs?|dozens?|cups?|coffees?|items?|x|\*)?\s*(?:.*?)\b(?:at|@|for)?\s*(?:₹|rs\.?|inr|\$)?\s*(\d+(?:\.\d+)?)\s*(?:per\s+\w+|each|apiece)\b/i
  );
  if (unitMulMatch) {
    const qty = Number(unitMulMatch[1]);
    const unit = Number(unitMulMatch[2]);
    if (Number.isFinite(qty) && Number.isFinite(unit) && qty > 0 && unit > 0) {
      return {
        amountPaise: Math.round(qty * toPaise(unit)),
        detail: `${qty} × ${unit}`,
      };
    }
  }

  // 2) "X nahi Y" inline correction inside single clause
  const inlineCorrection = sanitized.match(
    /(\d+(?:\.\d+)?)\s+(?:nahi|na|not|instead of|->)\s+(?:₹|rs\.?|inr|\$)?\s*(\d+(?:\.\d+)?)/i
  );
  if (inlineCorrection) {
    const corrected = Number(inlineCorrection[2]);
    if (Number.isFinite(corrected) && corrected > 0) {
      return { amountPaise: toPaise(corrected) };
    }
  }

  // 3) Currency-prefixed or Hinglish price suffix
  const explicitPriceMatches = [
    ...sanitized.matchAll(
      /(?:₹|rs\.?|inr|usd|\$)\s*(\d+(?:\.\d+)?)|(\d+(?:\.\d+)?)\s*(?:rupaye|rupees?|rs\.?|inr|bucks?|ka|ki|ke|only)\b|\b(?:for|paid|spent|worth|total)\s+(?:₹|rs\.?|inr|\$)?\s*(\d+(?:\.\d+)?)/gi
    ),
  ];
  if (explicitPriceMatches.length > 0) {
    const last = explicitPriceMatches[explicitPriceMatches.length - 1];
    const num = Number(last[1] || last[2] || last[3]);
    if (Number.isFinite(num) && num > 0) {
      return { amountPaise: toPaise(num) };
    }
  }

  // 4) Fallback standalone number if not reminder/non-expense
  if (!REMINDER_OR_NON_EXPENSE_RE.test(sanitized)) {
    const withoutQtyUnits = sanitized.replace(
      /\b\d+(?:\.\d+)?\s*(?:kg|grams?|gm|ml|litres?|ltr|packets?|pcs?)\b/gi,
      ' '
    );
    const nums = [...withoutQtyUnits.matchAll(/\b(\d+(?:\.\d+)?)\b/g)];
    if (nums.length > 0) {
      const val = Number(nums[nums.length - 1][1]);
      if (Number.isFinite(val) && val > 0 && val < 10000000) {
        return { amountPaise: toPaise(val) };
      }
    }
  }

  return null;
}

export function parseLiveUtteranceDeterministically(transcript: string): LiveCalculationResult {
  if (!transcript.trim()) {
    return {
      hasCalculation: false,
      recognizedExpression: null,
      mathEquation: null,
      mathResultPaise: null,
      mathResult: null,
      mathSteps: [],
      items: [],
      runningExpensePaise: 0,
      runningExpenseTotal: 0,
      runningLentPaise: 0,
      runningLentTotal: 0,
      mathPreview: null,
    };
  }

  // Normalize binary & Hinglish incremental math phrasing before splitting on "and"/"aur"
  // e.g. "add 50 and 30", "20 aur jod do", "multiply 20 and 5", "divide 100 by 4"
  const preNormalized = replaceStandaloneNumberWords(transcript)
    .replace(/(\d)\.(\d)/g, '$1__DEC__$2')
    .replace(/\b(?:aur)\s+(?=(?:jod|jodo|add|plus|minus|ghata|ghatao|kam\s*kar|multiply|guna|divide|bhaag)\b)/gi, '')
    .replace(/\b(?:add|jodo)\s+(\d+(?:__DEC__\d+)?)\s+(?:and|aur|&)\s+(\d+(?:__DEC__\d+)?)\b/gi, '$1 + $2')
    .replace(/\b(?:multiply)\s+(\d+(?:__DEC__\d+)?)\s+(?:and|by|aur|&)\s+(\d+(?:__DEC__\d+)?)\b/gi, '$1 * $2')
    .replace(/\b(?:divide)\s+(\d+(?:__DEC__\d+)?)\s+(?:by|aur)\s+(\d+(?:__DEC__\d+)?)\b/gi, '$1 / $2')
    .replace(/\b(?:subtract|minus)\s+(\d+(?:__DEC__\d+)?)\s+from\s+(\d+(?:__DEC__\d+)?)\b/gi, '$2 - $1');

  // Split continuous natural speech / pauses / conjunctions into clauses
  // Do NOT split on '.' inside decimal numbers like "12.50"
  const clauses = preNormalized
    .split(/(?:\.\.\.+|[.!?\n;]+|,(?=\s*(?:nahi|na|not|actually|sorry|wait|i\s+mean|matlab|\d+\s*(?:plus|minus|jod|ghata|into|multiply|divide)|[+\-*/]))|\b(?:aur|and|then|phir)\b)/i)
    .map((c) => c.replace(/__DEC__/g, '.').trim())
    .filter(Boolean);

  const mathSteps: LiveCalcStep[] = [];
  const items: LiveCalculatedItem[] = [];
  const recognizedClauses: string[] = [];

  for (let clauseIdx = 0; clauseIdx < clauses.length; clauseIdx++) {
    const clause = clauses[clauseIdx];
    const sanitized = stripNonCalcNumbers(clause);

    // 1) Check removal / undo command on calculator or items ("Nahi, last 20 hata do")
    if (REMOVE_LAST_RE.test(sanitized)) {
      const numMatch = sanitized.match(/\b(\d+(?:\.\d+)?)\b/);
      const targetPaise = numMatch ? toPaise(Number(numMatch[1])) : null;
      if (mathSteps.length > 0) {
        if (targetPaise !== null) {
          let foundIdx = -1;
          for (let i = mathSteps.length - 1; i >= 0; i--) {
            if (mathSteps[i].amountPaise === targetPaise) {
              foundIdx = i;
              break;
            }
          }
          if (foundIdx >= 0) {
            mathSteps.splice(foundIdx, 1);
            recognizedClauses.push(clause);
            continue;
          }
        } else {
          mathSteps.pop();
          recognizedClauses.push(clause);
          continue;
        }
      }
      if (items.length > 0) {
        if (targetPaise !== null) {
          const idx = [...items].reverse().findIndex((i) => i.amountPaise === targetPaise);
          if (idx >= 0) {
            items.splice(items.length - 1 - idx, 1);
          }
        } else {
          items.pop();
        }
        recognizedClauses.push(clause);
        continue;
      }
    }

    // 2) Percentage expression like "200 + 10%" (must precede plain expression matcher)
    const normalizedMath = normalizeMathOperators(sanitized);
    const pctMatch = normalizedMath.match(/(\d+(?:\.\d+)?)\s*([+-])\s*(\d+(?:\.\d+)?)\s*%/);
    if (pctMatch) {
      const base = Number(pctMatch[1]);
      const op = pctMatch[2] as '+' | '-';
      const pct = Number(pctMatch[3]);
      if (Number.isFinite(base) && Number.isFinite(pct)) {
        const deltaPaise = Math.round((toPaise(base) * pct) / 100);
        mathSteps.push({
          id: `step-${clauseIdx}-base`,
          operator: '+',
          amountPaise: toPaise(base),
          amount: base,
        });
        mathSteps.push({
          id: `step-${clauseIdx}-pct`,
          operator: op,
          amountPaise: deltaPaise,
          amount: deltaPaise / 100,
          label: `${pct}%`,
        });
        recognizedClauses.push(clause);
        continue;
      }
    }

    // 3) Check pure arithmetic expression inside this clause (e.g., "100 plus 50", "60 + 30 * 2")
    const fullExprMatch = normalizedMath.match(
      /^[^0-9%]*?(\d+(?:\.\d+)?(?:\s*[+\-*/]\s*\d+(?:\.\d+)?)+)[^0-9%]*$/
    );
    const hasExpenseOrLentContext =
      LENT_KEYWORDS_RE.test(clause) ||
      (EXPENSE_SPEND_HINT_RE.test(clause) && cleanItemLabel(clause) !== 'Item');

    if (fullExprMatch && !hasExpenseOrLentContext) {
      const tokens = fullExprMatch[1].replace(/\s+/g, '').match(/\d+(?:\.\d+)?|[+\-*/]/g);
      if (tokens && tokens.length >= 3) {
        // Check if expression has mixed precedence in one utterance (e.g. 10 + 5 * 2)
        const hasMulDiv = tokens.some((t) => t === '*' || t === '/');
        const hasAddSub = tokens.some((t) => t === '+' || t === '-');
        if (hasMulDiv && hasAddSub && mathSteps.length === 0) {
          const singleResPaise = evaluateStandardPrecedence(tokens);
          if (singleResPaise !== null) {
            mathSteps.push({
              id: `step-${clauseIdx}-0`,
              operator: '+',
              amountPaise: singleResPaise,
              amount: singleResPaise / 100,
              label: fullExprMatch[1],
            });
            recognizedClauses.push(clause);
            continue;
          }
        }

        // Sequential tokens
        for (let i = 0; i < tokens.length; i += 2) {
          const op: CalcOperator = i === 0 ? '+' : (tokens[i - 1] as CalcOperator);
          const val = Number(tokens[i]);
          if (Number.isFinite(val)) {
            const p = toPaise(val);
            mathSteps.push({
              id: `step-${clauseIdx}-${i}`,
              operator: op,
              amountPaise: p,
              amount: p / 100,
            });
          }
        }
        recognizedClauses.push(clause);
        continue;
      }
    }

    // 4) Check follow-up incremental operator on existing math steps (or standalone incremental math like "Isme 20 aur jod do, nahi 10 minus kar do")
    if (hasExplicitMathKeyword(clause)) {
      const postOp = extractPostOpFromNaturalClause(clause);
      if (postOp && Number.isFinite(postOp.value)) {
        if (
          mathSteps.length === 0 &&
          items.length === 1 &&
          items[0].kind === 'expense' &&
          items[0].label === 'Item'
        ) {
          const seedItem = items.pop()!;
          mathSteps.push({
            id: `step-seed-0`,
            operator: '+',
            amountPaise: seedItem.amountPaise,
            amount: seedItem.amount,
          });
        }
        const p = toPaise(postOp.value);
        if (mathSteps.length > 0 && CORRECTION_PREFIX_RE.test(clause) && mathSteps.length === 1 && mathSteps[0].label === '__incremental__') {
          mathSteps[0] = {
            id: `step-${clauseIdx}-replace`,
            operator: postOp.operator,
            amountPaise: p,
            amount: p / 100,
            label: '__incremental__',
          };
          recognizedClauses.push(clause);
          continue;
        }
        if (
          mathSteps.length > 0 &&
          (CORRECTION_PREFIX_RE.test(clause) || FOLLOW_UP_OP_RE.test(clause) || !hasExpenseOrLentContext)
        ) {
          mathSteps.push({
            id: `step-${clauseIdx}-follow`,
            operator: postOp.operator,
            amountPaise: p,
            amount: p / 100,
          });
          recognizedClauses.push(clause);
          continue;
        }
        if (mathSteps.length === 0 && !hasExpenseOrLentContext) {
          mathSteps.push({
            id: `step-${clauseIdx}-inc`,
            operator: postOp.operator,
            amountPaise: p,
            amount: p / 100,
            label: '__incremental__',
          });
          recognizedClauses.push(clause);
          continue;
        }
      }
    }

    // 5) Skip reminder-only / grocery-only / explicit-math clauses without expense money
    const isReminderOnly =
      /\b(remind|reminder|yaad dila|yaad rakhna|alarm)\b/i.test(clause) &&
      !/(?:₹|rs\.?|rupaye|rupees?|spent|paid|kharch)/i.test(clause);
    if (isReminderOnly) continue;
    if (hasExplicitMathKeyword(clause) && !hasExpenseOrLentContext) continue;

    // 6) Expense / Money Lent item extraction
    const extracted = extractClauseAmount(clause);
    if (!extracted) continue;

    const isCorrection = CORRECTION_PREFIX_RE.test(clause);
    const isLent = LENT_KEYWORDS_RE.test(clause);
    const label = cleanItemLabel(clause);

    if (isCorrection && items.length > 0) {
      const labelWords = label
        .toLowerCase()
        .split(/\s+/)
        .filter((w) => w.length > 2 && w !== 'item');
      let targetIdx = -1;
      for (let i = items.length - 1; i >= 0; i--) {
        const existingLower = items[i].label.toLowerCase();
        if (labelWords.some((w) => existingLower.includes(w))) {
          targetIdx = i;
          break;
        }
      }
      if (targetIdx === -1) {
        targetIdx = items.length - 1;
      }

      items[targetIdx] = {
        ...items[targetIdx],
        amountPaise: extracted.amountPaise,
        amount: extracted.amountPaise / 100,
        detail: extracted.detail,
        label: label !== 'Item' ? label : items[targetIdx].label,
      };
    } else {
      items.push({
        id: `item-${clauseIdx}`,
        label,
        amountPaise: extracted.amountPaise,
        amount: extracted.amountPaise / 100,
        kind: isLent ? 'money_lent' : 'expense',
        detail: extracted.detail,
      });
    }
  }

  let runningExpensePaise = 0;
  let runningLentPaise = 0;
  for (const it of items) {
    if (it.kind === 'expense') runningExpensePaise += it.amountPaise;
    if (it.kind === 'money_lent') runningLentPaise += it.amountPaise;
  }

  // If mathSteps was built from explicit math clauses, evaluate it;
  // Otherwise, if multiple expense items exist, compose an itemized equation too!
  let mathEquation: string | null = null;
  let mathResultPaise: number | null = null;
  if (mathSteps.length > 0) {
    const res = evaluateCalcSteps(mathSteps);
    mathEquation = res.equation;
    mathResultPaise = res.resultPaise;
  } else if (items.filter((i) => i.kind === 'expense').length >= 2) {
    const expItems = items.filter((i) => i.kind === 'expense');
    mathEquation = `${expItems.map((i) => formatPaiseAmount(i.amountPaise)).join(' + ')} = ${formatPaiseAmount(
      runningExpensePaise
    )}`;
    mathResultPaise = runningExpensePaise;
  }

  const recognizedExpression =
    recognizedClauses.length > 0
      ? recognizedClauses.join(' · ')
      : mathSteps.length > 0
      ? mathSteps.map((s, idx) => (idx === 0 ? formatPaiseAmount(s.amountPaise) : `${opSymbol(s.operator)} ${formatPaiseAmount(s.amountPaise)}`)).join(' ')
      : null;

  const hasCalculation = Boolean(
    mathSteps.length > 0 || items.length > 0 || mathEquation
  );

  return {
    hasCalculation,
    recognizedExpression,
    mathEquation,
    mathResultPaise,
    mathResult: mathResultPaise !== null ? mathResultPaise / 100 : null,
    mathSteps,
    items,
    runningExpensePaise,
    runningExpenseTotal: Number((runningExpensePaise / 100).toFixed(2)),
    runningLentPaise,
    runningLentTotal: Number((runningLentPaise / 100).toFixed(2)),
    mathPreview: mathEquation,
  };
}
