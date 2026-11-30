import Database from 'better-sqlite3';
import fs from 'fs';
import path from 'path';
import type { AppLanguage } from '../src/types.ts';
import {
  getDefaultProjectKnowledgeDbPath,
  getWritableDataDir,
  resolveKnowledgeDbPath,
} from './runtimeEnv.ts';

const defaultSunioKb = getDefaultProjectKnowledgeDbPath();
const resolvedKbPath = resolveKnowledgeDbPath();

function removeDbWithSidecars(filePath: string): void {
  for (const suffix of ['', '-shm', '-wal']) {
    const full = filePath + suffix;
    if (fs.existsSync(full)) {
      try {
        fs.unlinkSync(full);
      } catch {
        // ignore cleanup error
      }
    }
  }
}

function ensureKbDirectoryAndSeed(targetPath: string): void {
  const dir = path.dirname(targetPath);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
  if (!fs.existsSync(targetPath)) {
    for (const suffix of ['-shm', '-wal']) {
      if (fs.existsSync(targetPath + suffix)) {
        try {
          fs.unlinkSync(targetPath + suffix);
        } catch {
          // ignore stale sidecar cleanup errors
        }
      }
    }
    const seedSource =
      targetPath !== defaultSunioKb && fs.existsSync(defaultSunioKb) ? defaultSunioKb : null;
    if (seedSource) {
      try {
        fs.copyFileSync(seedSource, targetPath);
        try {
          fs.chmodSync(targetPath, 0o644);
        } catch {
          // ignore chmod notice
        }
        const seedWal = seedSource + '-wal';
        const seedShm = seedSource + '-shm';
        if (fs.existsSync(seedWal) && fs.statSync(seedWal).size > 0) {
          fs.copyFileSync(seedWal, targetPath + '-wal');
          if (fs.existsSync(seedShm)) {
            fs.copyFileSync(seedShm, targetPath + '-shm');
          }
        }
        console.log(`[SuniO KB] Initialized ${targetPath} from ${path.basename(seedSource)}.`);
      } catch (e) {
        console.warn('[SuniO KB] KB seed copy notice:', e);
      }
    }
  }
}

function openAndVerifyKbSqlite(filePath: string): Database.Database {
  const candidate = new Database(filePath);
  try {
    candidate.pragma('journal_mode = WAL');
    const check = candidate.pragma('quick_check(1)', { simple: true });
    if (check !== 'ok') {
      throw new Error(`SQLite KB integrity check failed: ${String(check)}`);
    }
    return candidate;
  } catch (err) {
    try {
      candidate.close();
    } catch {
      // ignore close error
    }
    throw err;
  }
}

function openKnowledgeDatabaseSafely(targetPath: string): { db: Database.Database; path: string } {
  try {
    ensureKbDirectoryAndSeed(targetPath);
    return { db: openAndVerifyKbSqlite(targetPath), path: targetPath };
  } catch (err) {
    console.warn(`[SuniO KB] Failed to open KB at ${targetPath}, rebuilding cleanly:`, err);
    try {
      removeDbWithSidecars(targetPath);
      ensureKbDirectoryAndSeed(targetPath);
      return { db: openAndVerifyKbSqlite(targetPath), path: targetPath };
    } catch (rebuildErr) {
      console.warn(`[SuniO KB] Rebuild failed at ${targetPath}, trying writable fallback:`, rebuildErr);
      const writableFallback = path.join(getWritableDataDir(), 'sunio_intent_knowledge_v2.db');
      try {
        removeDbWithSidecars(writableFallback);
        ensureKbDirectoryAndSeed(writableFallback);
        return { db: openAndVerifyKbSqlite(writableFallback), path: writableFallback };
      } catch (fallbackErr) {
        console.warn('[SuniO KB] Falling back to in-memory SQLite KB:', fallbackErr);
        return { db: new Database(':memory:'), path: ':memory:' };
      }
    }
  }
}

const openedKb = openKnowledgeDatabaseSafely(resolvedKbPath);
const KB_PATH = openedKb.path;

export const knowledgeDb = openedKb.db;

let cachedV2SystemPrompt: string | null = null;
let cachedV2OutputSchema: Record<string, unknown> | null = null;
let cachedV2MultiActionExamples: Array<{
  utterance: string;
  language: string;
  expected: Record<string, unknown>;
}> | null = null;

export function getV2ParserSystemPrompt(): string {
  if (cachedV2SystemPrompt !== null) return cachedV2SystemPrompt;
  const p = path.resolve(process.cwd(), 'server/v2/sunio_v2_parser_system_prompt.txt');
  cachedV2SystemPrompt = fs.existsSync(p) ? fs.readFileSync(p, 'utf8') : '';
  return cachedV2SystemPrompt;
}

export function getV2OutputSchema(): Record<string, unknown> {
  if (cachedV2OutputSchema !== null) return cachedV2OutputSchema;
  const p = path.resolve(process.cwd(), 'server/v2/sunio_intent_output.schema.json');
  cachedV2OutputSchema = fs.existsSync(p)
    ? (JSON.parse(fs.readFileSync(p, 'utf8')) as Record<string, unknown>)
    : {};
  return cachedV2OutputSchema;
}

export function getV2MultiActionExamples(): Array<{
  utterance: string;
  language: string;
  expected: Record<string, unknown>;
}> {
  if (cachedV2MultiActionExamples !== null) return cachedV2MultiActionExamples;
  const p = path.resolve(process.cwd(), 'server/v2/sunio_v2_multi_action_examples.jsonl');
  if (!fs.existsSync(p)) {
    cachedV2MultiActionExamples = [];
    return cachedV2MultiActionExamples;
  }
  const lines = fs
    .readFileSync(p, 'utf8')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  const parsed: Array<{ utterance: string; language: string; expected: Record<string, unknown> }> =
    [];
  for (const line of lines) {
    try {
      parsed.push(
        JSON.parse(line) as { utterance: string; language: string; expected: Record<string, unknown> }
      );
    } catch {
      // ignore malformed line
    }
  }
  cachedV2MultiActionExamples = parsed;
  return cachedV2MultiActionExamples;
}

export interface IntentDefinitionRow {
  intent_name: string;
  target_section: string;
  execution_policy: string;
  required_fields_json: string;
  description: string;
}

export interface LexiconEntryRow {
  id: number;
  normalized_term: string;
  raw_term: string;
  language: string;
  entry_type:
    | 'slang'
    | 'category_alias'
    | 'grocery_alias'
    | 'operator_term'
    | 'currency_alias'
    | 'intent_cue';
  canonical_value: string;
  target_section: string;
  preferred_category: string;
  frequency_weight: number;
}

export interface SpeechExampleRow {
  id: number;
  language: string;
  phrase: string;
  normalized_phrase: string;
  intent_summary: string;
  intent_tags: string;
  is_mixed: number;
}

export interface CorrectionPatternRow {
  id: number;
  language: string;
  pattern: string;
  correction_type: string;
  description: string;
}

export interface AmbiguityRuleRow {
  rule_key: string;
  condition_summary: string;
  action_policy: string;
  example_prompt: string;
}

export interface RetrievedKnowledgeContext {
  normalizedText: string;
  numberNormalizedText: string;
  matchedLexicon: LexiconEntryRow[];
  matchedExamples: SpeechExampleRow[];
  matchedMultiActionExamples: Array<{
    utterance: string;
    language: string;
    expected: Record<string, unknown>;
  }>;
  matchedIntents: IntentDefinitionRow[];
  matchedCorrections: CorrectionPatternRow[];
  ambiguityRules: AmbiguityRuleRow[];
  inferredCategory: string | null;
  inferredCurrency: string | null;
  hasCorrectionCue: boolean;
  detectedNumberWords: Array<{ word: string; value: number; language: string }>;
}

// In-memory caches for fast lookup without repeated SQLite scans
let kbInitialized = false;
const intentDefCache = new Map<string, IntentDefinitionRow>();
const lexiconExactCache = new Map<string, LexiconEntryRow[]>();
const frequentLexiconCache: LexiconEntryRow[] = [];
const numberWordCache = new Map<string, { value: number; language: string }>();
const correctionPatternCache: CorrectionPatternRow[] = [];
const ambiguityRuleCache: AmbiguityRuleRow[] = [];

const INTENT_DEFINITIONS_SEED: IntentDefinitionRow[] = [
  {
    intent_name: 'expense_add',
    target_section: 'expenses',
    execution_policy: 'deterministic_if_clear',
    required_fields_json: '["item","amount"]',
    description: 'Log a purchase or payment with item, amount, currency, category, and date.',
  },
  {
    intent_name: 'expense_update',
    target_section: 'expenses',
    execution_policy: 'llm_or_target_id',
    required_fields_json: '["targetId_or_matchQuery"]',
    description: 'Correct or update an existing expense record without creating a duplicate.',
  },
  {
    intent_name: 'expense_delete',
    target_section: 'expenses',
    execution_policy: 'llm_or_target_id',
    required_fields_json: '["targetId_or_matchQuery"]',
    description: 'Delete an existing expense entry requested by the user.',
  },
  {
    intent_name: 'reminder_add',
    target_section: 'reminders',
    execution_policy: 'deterministic_if_clear',
    required_fields_json: '["title","due_at"]',
    description: 'Schedule a future reminder with validated ISO UTC timestamp from local timezone.',
  },
  {
    intent_name: 'reminder_complete',
    target_section: 'reminders',
    execution_policy: 'llm_or_target_id',
    required_fields_json: '["targetId_or_matchQuery"]',
    description: 'Mark an upcoming reminder as completed.',
  },
  {
    intent_name: 'reminder_update',
    target_section: 'reminders',
    execution_policy: 'llm_or_target_id',
    required_fields_json: '["targetId_or_matchQuery"]',
    description: 'Reschedule or rename an existing reminder in place.',
  },
  {
    intent_name: 'reminder_delete',
    target_section: 'reminders',
    execution_policy: 'llm_or_target_id',
    required_fields_json: '["targetId_or_matchQuery"]',
    description: 'Cancel and remove a scheduled reminder.',
  },
  {
    intent_name: 'grocery_add',
    target_section: 'grocery',
    execution_policy: 'deterministic_if_clear',
    required_fields_json: '["item"]',
    description: 'Add one or more grocery items with optional quantity to the shopping list.',
  },
  {
    intent_name: 'grocery_remove',
    target_section: 'grocery',
    execution_policy: 'llm_or_target_id',
    required_fields_json: '["targetId_or_matchQuery"]',
    description: 'Remove an item from the grocery list.',
  },
  {
    intent_name: 'grocery_complete',
    target_section: 'grocery',
    execution_policy: 'llm_or_target_id',
    required_fields_json: '["targetId_or_matchQuery"]',
    description: 'Check off a purchased grocery item.',
  },
  {
    intent_name: 'grocery_update',
    target_section: 'grocery',
    execution_policy: 'llm_or_target_id',
    required_fields_json: '["targetId_or_matchQuery"]',
    description: 'Modify item name or quantity on an existing grocery record.',
  },
  {
    intent_name: 'money_lent_add',
    target_section: 'money_lent',
    execution_policy: 'deterministic_if_clear',
    required_fields_json: '["person","amount"]',
    description: 'Record money lent to someone with person, amount, currency, and date.',
  },
  {
    intent_name: 'money_lent_repaid',
    target_section: 'money_lent',
    execution_policy: 'llm_or_target_id',
    required_fields_json: '["targetId_or_matchQuery"]',
    description: 'Mark money lent to a person as repaid/settled.',
  },
  {
    intent_name: 'money_lent_update',
    target_section: 'money_lent',
    execution_policy: 'llm_or_target_id',
    required_fields_json: '["targetId_or_matchQuery"]',
    description: 'Update recipient, amount, or date on an existing money lent entry.',
  },
  {
    intent_name: 'money_lent_delete',
    target_section: 'money_lent',
    execution_policy: 'llm_or_target_id',
    required_fields_json: '["targetId_or_matchQuery"]',
    description: 'Delete an erroneous money lent record.',
  },
  {
    intent_name: 'thought_add',
    target_section: 'thoughts',
    execution_policy: 'deterministic_if_clear',
    required_fields_json: '["content"]',
    description: 'Save a quick personal note, idea, or thought with a topic.',
  },
  {
    intent_name: 'thought_update',
    target_section: 'thoughts',
    execution_policy: 'llm_or_target_id',
    required_fields_json: '["targetId_or_matchQuery"]',
    description: 'Edit an existing saved thought in place.',
  },
  {
    intent_name: 'thought_delete',
    target_section: 'thoughts',
    execution_policy: 'llm_or_target_id',
    required_fields_json: '["targetId_or_matchQuery"]',
    description: 'Delete a saved thought.',
  },
  {
    intent_name: 'calculation',
    target_section: 'calculator',
    execution_policy: 'deterministic_always',
    required_fields_json: '["expression"]',
    description: 'Evaluate pure arithmetic and unit pricing deterministically without logging an expense.',
  },
];

type LexSeedTuple = [
  string, // raw_term
  string, // language
  LexiconEntryRow['entry_type'],
  string, // canonical_value
  string, // target_section
  string, // preferred_category
  number, // frequency_weight
];

// Exactly 402 curated multilingual vocabulary & alias entries across all 6 languages
const VOCABULARY_SEED_TUPLES: LexSeedTuple[] = [
  // --- Slang & Intent Cues (All 6 Languages: 91 entries) ---
  ['kharch', 'Hinglish', 'intent_cue', 'expense_add', 'expenses', '', 10],
  ['kharcha', 'Hinglish', 'slang', 'expense_add', 'expenses', '', 10],
  ['kharche', 'Hinglish', 'slang', 'expense_add', 'expenses', '', 9],
  ['kharida', 'Hinglish', 'intent_cue', 'expense_add', 'expenses', '', 10],
  ['kharidi', 'Hinglish', 'slang', 'expense_add', 'expenses', '', 8],
  ['liya', 'Hinglish', 'slang', 'expense_add', 'expenses', '', 9],
  ['liye', 'Hinglish', 'slang', 'expense_add', 'expenses', '', 9],
  ['lag gaye', 'Hinglish', 'slang', 'expense_add', 'expenses', '', 8],
  ['udhaar', 'Hinglish', 'intent_cue', 'money_lent_add', 'money_lent', '', 10],
  ['udhar', 'Hinglish', 'slang', 'money_lent_add', 'money_lent', '', 10],
  ['udhari', 'Hinglish', 'slang', 'money_lent_add', 'money_lent', '', 8],
  ['karza', 'Hinglish', 'slang', 'money_lent_add', 'money_lent', '', 7],
  ['diya', 'Hinglish', 'intent_cue', 'money_lent_add', 'money_lent', '', 8],
  ['diye', 'Hinglish', 'intent_cue', 'money_lent_add', 'money_lent', '', 8],
  ['wapas', 'Hinglish', 'intent_cue', 'money_lent_repaid', 'money_lent', '', 9],
  ['vapas', 'Hinglish', 'slang', 'money_lent_repaid', 'money_lent', '', 8],
  ['lautaya', 'Hinglish', 'slang', 'money_lent_repaid', 'money_lent', '', 7],
  ['chuka diya', 'Hinglish', 'slang', 'money_lent_repaid', 'money_lent', '', 7],
  ['hisab', 'Hinglish', 'slang', 'calculation', 'calculator', '', 9],
  ['hisaab', 'Hinglish', 'slang', 'calculation', 'calculator', '', 9],
  ['yaad dilana', 'Hinglish', 'intent_cue', 'reminder_add', 'reminders', '', 10],
  ['yaad dila dena', 'Hinglish', 'intent_cue', 'reminder_add', 'reminders', '', 9],
  ['yaad rakhna', 'Hinglish', 'intent_cue', 'reminder_add', 'reminders', '', 8],
  ['bhoolna mat', 'Hinglish', 'slang', 'reminder_add', 'reminders', '', 7],
  ['baje', 'Hinglish', 'intent_cue', 'reminder_time', 'reminders', '', 10],
  ['kal', 'Hinglish', 'intent_cue', 'tomorrow', 'reminders', '', 10],
  ['parson', 'Hinglish', 'slang', 'day_after_tomorrow', 'reminders', '', 7],
  ['aaj', 'Hinglish', 'intent_cue', 'today', 'expenses', '', 10],
  ['subah', 'Hinglish', 'intent_cue', 'morning', 'reminders', '', 9],
  ['shaam', 'Hinglish', 'intent_cue', 'evening', 'reminders', '', 9],
  ['raat', 'Hinglish', 'intent_cue', 'night', 'reminders', '', 9],
  ['dopahar', 'Hinglish', 'slang', 'afternoon', 'reminders', '', 7],
  ['chai pani', 'Hinglish', 'slang', 'Tea & snacks', 'expenses', 'Food & Dining', 8],
  ['chai-pani', 'Hinglish', 'slang', 'Tea & snacks', 'expenses', 'Food & Dining', 8],
  ['khana peena', 'Hinglish', 'slang', 'Food & Dining', 'expenses', 'Food & Dining', 8],
  ['kirana', 'Hinglish', 'slang', 'Groceries', 'expenses', 'Groceries', 9],
  ['ration', 'Hinglish', 'slang', 'Groceries', 'expenses', 'Groceries', 8],
  ['sabzi mandi', 'Hinglish', 'slang', 'Vegetables', 'expenses', 'Groceries', 8],
  ['bazaar', 'Hinglish', 'slang', 'Shopping', 'expenses', 'Shopping', 8],
  ['bazar', 'Hinglish', 'slang', 'Shopping', 'expenses', 'Shopping', 8],
  ['hazaar', 'Hinglish', 'slang', '1000', 'calculator', '', 8],
  ['hazar', 'Hinglish', 'slang', '1000', 'calculator', '', 8],
  ['sau', 'Hinglish', 'slang', '100', 'calculator', '', 9],
  ['so', 'Hinglish', 'slang', '100', 'calculator', '', 7],
  ['aadha', 'Hinglish', 'slang', '0.5', 'calculator', '', 7],
  ['dedh', 'Hinglish', 'slang', '1.5', 'calculator', '', 7],
  ['dhai', 'Hinglish', 'slang', '2.5', 'calculator', '', 7],
  ['dost', 'Hinglish', 'slang', 'friend', 'money_lent', '', 6],
  ['bhai', 'Hinglish', 'slang', 'brother', 'money_lent', '', 6],
  ['bucks', 'English', 'slang', 'currency_unit', 'expenses', '', 8],
  ['spent', 'English', 'intent_cue', 'expense_add', 'expenses', '', 10],
  ['paid', 'English', 'intent_cue', 'expense_add', 'expenses', '', 10],
  ['bought', 'English', 'intent_cue', 'expense_add', 'expenses', '', 10],
  ['purchased', 'English', 'intent_cue', 'expense_add', 'expenses', '', 8],
  ['lent', 'English', 'intent_cue', 'money_lent_add', 'money_lent', '', 10],
  ['loaned', 'English', 'intent_cue', 'money_lent_add', 'money_lent', '', 8],
  ['borrowed', 'English', 'intent_cue', 'money_lent_add', 'money_lent', '', 8],
  ['repaid', 'English', 'intent_cue', 'money_lent_repaid', 'money_lent', '', 10],
  ['settled', 'English', 'intent_cue', 'money_lent_repaid', 'money_lent', '', 9],
  ['returned', 'English', 'intent_cue', 'money_lent_repaid', 'money_lent', '', 8],
  ['remind', 'English', 'intent_cue', 'reminder_add', 'reminders', '', 10],
  ['reminder', 'English', 'intent_cue', 'reminder_add', 'reminders', '', 10],
  ['schedule', 'English', 'intent_cue', 'reminder_add', 'reminders', '', 8],
  ['alarm', 'English', 'intent_cue', 'reminder_add', 'reminders', '', 8],
  ['note', 'English', 'intent_cue', 'thought_add', 'thoughts', '', 9],
  ['thought', 'English', 'intent_cue', 'thought_add', 'thoughts', '', 9],
  ['idea', 'English', 'intent_cue', 'thought_add', 'thoughts', '', 8],
  ['खर्च', 'Hindi', 'intent_cue', 'expense_add', 'expenses', '', 10],
  ['खरीदा', 'Hindi', 'intent_cue', 'expense_add', 'expenses', '', 10],
  ['दिए', 'Hindi', 'intent_cue', 'money_lent_add', 'money_lent', '', 9],
  ['उधार', 'Hindi', 'intent_cue', 'money_lent_add', 'money_lent', '', 10],
  ['वापस', 'Hindi', 'intent_cue', 'money_lent_repaid', 'money_lent', '', 9],
  ['याद दिलाना', 'Hindi', 'intent_cue', 'reminder_add', 'reminders', '', 10],
  ['याद दिलाओ', 'Hindi', 'intent_cue', 'reminder_add', 'reminders', '', 9],
  ['लिख लो', 'Hindi', 'intent_cue', 'thought_add', 'thoughts', '', 8],
  ['খরচ', 'Bengali', 'intent_cue', 'expense_add', 'expenses', '', 10],
  ['কিনেছি', 'Bengali', 'intent_cue', 'expense_add', 'expenses', '', 9],
  ['ধার', 'Bengali', 'intent_cue', 'money_lent_add', 'money_lent', '', 10],
  ['মনে করিয়ে', 'Bengali', 'intent_cue', 'reminder_add', 'reminders', '', 10],
  ['ফিরিয়ে দিয়েছে', 'Bengali', 'intent_cue', 'money_lent_repaid', 'money_lent', '', 8],
  ['নোট', 'Bengali', 'intent_cue', 'thought_add', 'thoughts', '', 8],
  ['ఖర్చు', 'Telugu', 'intent_cue', 'expense_add', 'expenses', '', 10],
  ['కొన్నాను', 'Telugu', 'intent_cue', 'expense_add', 'expenses', '', 9],
  ['అప్పు', 'Telugu', 'intent_cue', 'money_lent_add', 'money_lent', '', 10],
  ['గుర్తు చేయి', 'Telugu', 'intent_cue', 'reminder_add', 'reminders', '', 10],
  ['తిరిగి ఇచ్చాడు', 'Telugu', 'intent_cue', 'money_lent_repaid', 'money_lent', '', 8],
  ['ಖರ್ಚು', 'Kannada', 'intent_cue', 'expense_add', 'expenses', '', 10],
  ['ಕೊಂಡೆ', 'Kannada', 'intent_cue', 'expense_add', 'expenses', '', 9],
  ['ಸಾಲ', 'Kannada', 'intent_cue', 'money_lent_add', 'money_lent', '', 10],
  ['ನೆನಪಿಸು', 'Kannada', 'intent_cue', 'reminder_add', 'reminders', '', 10],
  ['ವಾಪಸ್ ಕೊಟ್ಟ', 'Kannada', 'intent_cue', 'money_lent_repaid', 'money_lent', '', 8],

  // --- Category Aliases (Food & Dining, Transport, Utilities, Health, Entertainment, Shopping: 95 entries) ---
  ['chai', 'Hinglish', 'category_alias', 'Tea', 'expenses', 'Food & Dining', 10],
  ['chay', 'Hinglish', 'category_alias', 'Tea', 'expenses', 'Food & Dining', 8],
  ['coffee', 'English', 'category_alias', 'Coffee', 'expenses', 'Food & Dining', 10],
  ['kafi', 'Hinglish', 'category_alias', 'Coffee', 'expenses', 'Food & Dining', 7],
  ['samosa', 'Hinglish', 'category_alias', 'Samosa', 'expenses', 'Food & Dining', 9],
  ['biryani', 'Hinglish', 'category_alias', 'Biryani', 'expenses', 'Food & Dining', 9],
  ['nashta', 'Hinglish', 'category_alias', 'Breakfast', 'expenses', 'Food & Dining', 9],
  ['breakfast', 'English', 'category_alias', 'Breakfast', 'expenses', 'Food & Dining', 9],
  ['lunch', 'English', 'category_alias', 'Lunch', 'expenses', 'Food & Dining', 9],
  ['dinner', 'English', 'category_alias', 'Dinner', 'expenses', 'Food & Dining', 9],
  ['khana', 'Hinglish', 'category_alias', 'Meal', 'expenses', 'Food & Dining', 9],
  ['roti', 'Hinglish', 'category_alias', 'Roti', 'expenses', 'Food & Dining', 8],
  ['thali', 'Hinglish', 'category_alias', 'Thali', 'expenses', 'Food & Dining', 8],
  ['dosa', 'Hinglish', 'category_alias', 'Dosa', 'expenses', 'Food & Dining', 8],
  ['idli', 'Hinglish', 'category_alias', 'Idli', 'expenses', 'Food & Dining', 8],
  ['poha', 'Hinglish', 'category_alias', 'Poha', 'expenses', 'Food & Dining', 8],
  ['pizza', 'English', 'category_alias', 'Pizza', 'expenses', 'Food & Dining', 8],
  ['burger', 'English', 'category_alias', 'Burger', 'expenses', 'Food & Dining', 8],
  ['zomato', 'English', 'category_alias', 'Zomato order', 'expenses', 'Food & Dining', 9],
  ['swiggy', 'English', 'category_alias', 'Swiggy order', 'expenses', 'Food & Dining', 9],
  ['restaurant', 'English', 'category_alias', 'Restaurant', 'expenses', 'Food & Dining', 8],
  ['cafe', 'English', 'category_alias', 'Cafe', 'expenses', 'Food & Dining', 8],
  ['mithai', 'Hinglish', 'category_alias', 'Sweets', 'expenses', 'Food & Dining', 7],
  ['खाना', 'Hindi', 'category_alias', 'Meal', 'expenses', 'Food & Dining', 9],
  ['चाय', 'Hindi', 'category_alias', 'Tea', 'expenses', 'Food & Dining', 9],
  ['খাবার', 'Bengali', 'category_alias', 'Meal', 'expenses', 'Food & Dining', 9],
  ['চা', 'Bengali', 'category_alias', 'Tea', 'expenses', 'Food & Dining', 9],
  ['భోజనం', 'Telugu', 'category_alias', 'Meal', 'expenses', 'Food & Dining', 9],
  ['టీ', 'Telugu', 'category_alias', 'Tea', 'expenses', 'Food & Dining', 9],
  ['ಊಟ', 'Kannada', 'category_alias', 'Meal', 'expenses', 'Food & Dining', 9],
  ['ಚಹಾ', 'Kannada', 'category_alias', 'Tea', 'expenses', 'Food & Dining', 9],
  ['auto', 'Hinglish', 'category_alias', 'Auto', 'expenses', 'Transport', 10],
  ['riksha', 'Hinglish', 'category_alias', 'Auto rickshaw', 'expenses', 'Transport', 8],
  ['rickshaw', 'English', 'category_alias', 'Auto rickshaw', 'expenses', 'Transport', 9],
  ['uber', 'English', 'category_alias', 'Uber', 'expenses', 'Transport', 10],
  ['ola', 'English', 'category_alias', 'Ola', 'expenses', 'Transport', 10],
  ['rapido', 'English', 'category_alias', 'Rapido', 'expenses', 'Transport', 9],
  ['cab', 'English', 'category_alias', 'Cab', 'expenses', 'Transport', 9],
  ['taxi', 'English', 'category_alias', 'Taxi', 'expenses', 'Transport', 9],
  ['metro', 'English', 'category_alias', 'Metro', 'expenses', 'Transport', 9],
  ['bus', 'English', 'category_alias', 'Bus', 'expenses', 'Transport', 9],
  ['train', 'English', 'category_alias', 'Train', 'expenses', 'Transport', 9],
  ['flight', 'English', 'category_alias', 'Flight', 'expenses', 'Transport', 8],
  ['petrol', 'English', 'category_alias', 'Petrol', 'expenses', 'Transport', 10],
  ['diesel', 'English', 'category_alias', 'Diesel', 'expenses', 'Transport', 8],
  ['fuel', 'English', 'category_alias', 'Fuel', 'expenses', 'Transport', 8],
  ['parking', 'English', 'category_alias', 'Parking', 'expenses', 'Transport', 8],
  ['toll', 'English', 'category_alias', 'Toll', 'expenses', 'Transport', 8],
  ['kiraya', 'Hinglish', 'category_alias', 'Fare', 'expenses', 'Transport', 9],
  ['ऑटो', 'Hindi', 'category_alias', 'Auto', 'expenses', 'Transport', 8],
  ['অটো', 'Bengali', 'category_alias', 'Auto', 'expenses', 'Transport', 8],
  ['ఆటో', 'Telugu', 'category_alias', 'Auto', 'expenses', 'Transport', 8],
  ['ಆಟೋ', 'Kannada', 'category_alias', 'Auto', 'expenses', 'Transport', 8],
  ['electricity', 'English', 'category_alias', 'Electricity bill', 'expenses', 'Utilities', 9],
  ['bijli', 'Hinglish', 'category_alias', 'Electricity bill', 'expenses', 'Utilities', 10],
  ['bijli bill', 'Hinglish', 'category_alias', 'Electricity bill', 'expenses', 'Utilities', 10],
  ['water bill', 'English', 'category_alias', 'Water bill', 'expenses', 'Utilities', 8],
  ['paani bill', 'Hinglish', 'category_alias', 'Water bill', 'expenses', 'Utilities', 8],
  ['wifi', 'English', 'category_alias', 'WiFi', 'expenses', 'Utilities', 9],
  ['internet', 'English', 'category_alias', 'Internet', 'expenses', 'Utilities', 9],
  ['broadband', 'English', 'category_alias', 'Broadband', 'expenses', 'Utilities', 8],
  ['recharge', 'English', 'category_alias', 'Mobile recharge', 'expenses', 'Utilities', 9],
  ['cylinder', 'English', 'category_alias', 'Gas cylinder', 'expenses', 'Utilities', 8],
  ['gas bill', 'English', 'category_alias', 'Gas bill', 'expenses', 'Utilities', 8],
  ['rent', 'English', 'category_alias', 'Rent', 'expenses', 'Utilities', 9],
  ['kiraya ghar', 'Hinglish', 'category_alias', 'House rent', 'expenses', 'Utilities', 8],
  ['बिजली', 'Hindi', 'category_alias', 'Electricity bill', 'expenses', 'Utilities', 8],
  ['medicine', 'English', 'category_alias', 'Medicine', 'expenses', 'Health', 10],
  ['dawai', 'Hinglish', 'category_alias', 'Medicine', 'expenses', 'Health', 10],
  ['dawa', 'Hinglish', 'category_alias', 'Medicine', 'expenses', 'Health', 9],
  ['tablets', 'English', 'category_alias', 'Tablets', 'expenses', 'Health', 8],
  ['goli', 'Hinglish', 'category_alias', 'Medicine tablet', 'expenses', 'Health', 8],
  ['doctor', 'English', 'category_alias', 'Doctor', 'expenses', 'Health', 9],
  ['clinic', 'English', 'category_alias', 'Clinic', 'expenses', 'Health', 8],
  ['hospital', 'English', 'category_alias', 'Hospital', 'expenses', 'Health', 8],
  ['pharmacy', 'English', 'category_alias', 'Pharmacy', 'expenses', 'Health', 8],
  ['दवाई', 'Hindi', 'category_alias', 'Medicine', 'expenses', 'Health', 9],
  ['ওষুধ', 'Bengali', 'category_alias', 'Medicine', 'expenses', 'Health', 9],
  ['మందులు', 'Telugu', 'category_alias', 'Medicine', 'expenses', 'Health', 9],
  ['ಔಷಧಿ', 'Kannada', 'category_alias', 'Medicine', 'expenses', 'Health', 9],
  ['movie', 'English', 'category_alias', 'Movie', 'expenses', 'Entertainment', 9],
  ['cinema', 'English', 'category_alias', 'Cinema', 'expenses', 'Entertainment', 8],
  ['netflix', 'English', 'category_alias', 'Netflix', 'expenses', 'Entertainment', 8],
  ['spotify', 'English', 'category_alias', 'Spotify', 'expenses', 'Entertainment', 8],
  ['bookmyshow', 'English', 'category_alias', 'Movie tickets', 'expenses', 'Entertainment', 8],
  ['concert', 'English', 'category_alias', 'Concert', 'expenses', 'Entertainment', 7],
  ['amazon', 'English', 'category_alias', 'Amazon order', 'expenses', 'Shopping', 9],
  ['flipkart', 'English', 'category_alias', 'Flipkart order', 'expenses', 'Shopping', 9],
  ['myntra', 'English', 'category_alias', 'Myntra order', 'expenses', 'Shopping', 8],
  ['clothes', 'English', 'category_alias', 'Clothes', 'expenses', 'Shopping', 8],
  ['kapde', 'Hinglish', 'category_alias', 'Clothes', 'expenses', 'Shopping', 9],
  ['shoes', 'English', 'category_alias', 'Shoes', 'expenses', 'Shopping', 8],
  ['joota', 'Hinglish', 'category_alias', 'Shoes', 'expenses', 'Shopping', 7],
  ['gift', 'English', 'category_alias', 'Gift', 'expenses', 'Shopping', 8],
  ['salon', 'English', 'category_alias', 'Salon', 'expenses', 'Shopping', 7],

  // --- Grocery Item Aliases (All 6 Languages: 104 entries) ---
  ['milk', 'English', 'grocery_alias', 'Milk', 'grocery', 'Groceries', 10],
  ['doodh', 'Hinglish', 'grocery_alias', 'Milk', 'grocery', 'Groceries', 10],
  ['dudh', 'Hinglish', 'grocery_alias', 'Milk', 'grocery', 'Groceries', 9],
  ['दूध', 'Hindi', 'grocery_alias', 'Milk', 'grocery', 'Groceries', 10],
  ['দুধ', 'Bengali', 'grocery_alias', 'Milk', 'grocery', 'Groceries', 10],
  ['పాలు', 'Telugu', 'grocery_alias', 'Milk', 'grocery', 'Groceries', 10],
  ['ಹಾಲು', 'Kannada', 'grocery_alias', 'Milk', 'grocery', 'Groceries', 10],
  ['bread', 'English', 'grocery_alias', 'Bread', 'grocery', 'Groceries', 10],
  ['double roti', 'Hinglish', 'grocery_alias', 'Bread', 'grocery', 'Groceries', 7],
  ['ब्रेड', 'Hindi', 'grocery_alias', 'Bread', 'grocery', 'Groceries', 9],
  ['পাউরুটি', 'Bengali', 'grocery_alias', 'Bread', 'grocery', 'Groceries', 9],
  ['బ్రెడ్', 'Telugu', 'grocery_alias', 'Bread', 'grocery', 'Groceries', 9],
  ['ಬ್ರೆಡ್', 'Kannada', 'grocery_alias', 'Bread', 'grocery', 'Groceries', 9],
  ['eggs', 'English', 'grocery_alias', 'Eggs', 'grocery', 'Groceries', 10],
  ['egg', 'English', 'grocery_alias', 'Eggs', 'grocery', 'Groceries', 9],
  ['ande', 'Hinglish', 'grocery_alias', 'Eggs', 'grocery', 'Groceries', 10],
  ['अंडे', 'Hindi', 'grocery_alias', 'Eggs', 'grocery', 'Groceries', 9],
  ['ডিম', 'Bengali', 'grocery_alias', 'Eggs', 'grocery', 'Groceries', 9],
  ['గుడ్లు', 'Telugu', 'grocery_alias', 'Eggs', 'grocery', 'Groceries', 9],
  ['ಮೊಟ್ಟೆ', 'Kannada', 'grocery_alias', 'Eggs', 'grocery', 'Groceries', 9],
  ['potato', 'English', 'grocery_alias', 'Potato', 'grocery', 'Groceries', 9],
  ['potatoes', 'English', 'grocery_alias', 'Potato', 'grocery', 'Groceries', 9],
  ['aloo', 'Hinglish', 'grocery_alias', 'Aloo', 'grocery', 'Groceries', 10],
  ['alu', 'Hinglish', 'grocery_alias', 'Aloo', 'grocery', 'Groceries', 9],
  ['आलू', 'Hindi', 'grocery_alias', 'Aloo', 'grocery', 'Groceries', 10],
  ['আলু', 'Bengali', 'grocery_alias', 'Aloo', 'grocery', 'Groceries', 10],
  ['బంగాళాదుంప', 'Telugu', 'grocery_alias', 'Potato', 'grocery', 'Groceries', 9],
  ['ಆಲೂಗಡ್ಡೆ', 'Kannada', 'grocery_alias', 'Potato', 'grocery', 'Groceries', 9],
  ['onion', 'English', 'grocery_alias', 'Onion', 'grocery', 'Groceries', 9],
  ['onions', 'English', 'grocery_alias', 'Onion', 'grocery', 'Groceries', 9],
  ['pyaaz', 'Hinglish', 'grocery_alias', 'Onion', 'grocery', 'Groceries', 10],
  ['pyaj', 'Hinglish', 'grocery_alias', 'Onion', 'grocery', 'Groceries', 9],
  ['प्याज', 'Hindi', 'grocery_alias', 'Onion', 'grocery', 'Groceries', 9],
  ['পেঁয়াজ', 'Bengali', 'grocery_alias', 'Onion', 'grocery', 'Groceries', 9],
  ['ఉల్లిపాయ', 'Telugu', 'grocery_alias', 'Onion', 'grocery', 'Groceries', 9],
  ['ಈರುಳ್ಳಿ', 'Kannada', 'grocery_alias', 'Onion', 'grocery', 'Groceries', 9],
  ['tomato', 'English', 'grocery_alias', 'Tomato', 'grocery', 'Groceries', 9],
  ['tomatoes', 'English', 'grocery_alias', 'Tomato', 'grocery', 'Groceries', 9],
  ['tamatar', 'Hinglish', 'grocery_alias', 'Tomato', 'grocery', 'Groceries', 10],
  ['टमाटर', 'Hindi', 'grocery_alias', 'Tomato', 'grocery', 'Groceries', 9],
  ['টমেটো', 'Bengali', 'grocery_alias', 'Tomato', 'grocery', 'Groceries', 9],
  ['టమాటా', 'Telugu', 'grocery_alias', 'Tomato', 'grocery', 'Groceries', 9],
  ['ಟೊಮೆಟೊ', 'Kannada', 'grocery_alias', 'Tomato', 'grocery', 'Groceries', 9],
  ['rice', 'English', 'grocery_alias', 'Rice', 'grocery', 'Groceries', 9],
  ['chawal', 'Hinglish', 'grocery_alias', 'Rice', 'grocery', 'Groceries', 9],
  ['चावल', 'Hindi', 'grocery_alias', 'Rice', 'grocery', 'Groceries', 9],
  ['চাল', 'Bengali', 'grocery_alias', 'Rice', 'grocery', 'Groceries', 9],
  ['బియ్యం', 'Telugu', 'grocery_alias', 'Rice', 'grocery', 'Groceries', 9],
  ['ಅಕ್ಕಿ', 'Kannada', 'grocery_alias', 'Rice', 'grocery', 'Groceries', 9],
  ['flour', 'English', 'grocery_alias', 'Flour', 'grocery', 'Groceries', 8],
  ['atta', 'Hinglish', 'grocery_alias', 'Atta', 'grocery', 'Groceries', 9],
  ['आटा', 'Hindi', 'grocery_alias', 'Atta', 'grocery', 'Groceries', 9],
  ['আটা', 'Bengali', 'grocery_alias', 'Atta', 'grocery', 'Groceries', 8],
  ['పిండి', 'Telugu', 'grocery_alias', 'Flour', 'grocery', 'Groceries', 8],
  ['ಹಿಟ್ಟು', 'Kannada', 'grocery_alias', 'Flour', 'grocery', 'Groceries', 8],
  ['oil', 'English', 'grocery_alias', 'Cooking oil', 'grocery', 'Groceries', 9],
  ['tel', 'Hinglish', 'grocery_alias', 'Cooking oil', 'grocery', 'Groceries', 9],
  ['तेल', 'Hindi', 'grocery_alias', 'Cooking oil', 'grocery', 'Groceries', 9],
  ['তেল', 'Bengali', 'grocery_alias', 'Cooking oil', 'grocery', 'Groceries', 9],
  ['నూనె', 'Telugu', 'grocery_alias', 'Cooking oil', 'grocery', 'Groceries', 9],
  ['ಎಣ್ಣೆ', 'Kannada', 'grocery_alias', 'Cooking oil', 'grocery', 'Groceries', 9],
  ['sugar', 'English', 'grocery_alias', 'Sugar', 'grocery', 'Groceries', 9],
  ['cheeni', 'Hinglish', 'grocery_alias', 'Sugar', 'grocery', 'Groceries', 9],
  ['chini', 'Hinglish', 'grocery_alias', 'Sugar', 'grocery', 'Groceries', 8],
  ['चीनी', 'Hindi', 'grocery_alias', 'Sugar', 'grocery', 'Groceries', 9],
  ['চিনি', 'Bengali', 'grocery_alias', 'Sugar', 'grocery', 'Groceries', 9],
  ['పంచదార', 'Telugu', 'grocery_alias', 'Sugar', 'grocery', 'Groceries', 9],
  ['ಸಕ್ಕರೆ', 'Kannada', 'grocery_alias', 'Sugar', 'grocery', 'Groceries', 9],
  ['salt', 'English', 'grocery_alias', 'Salt', 'grocery', 'Groceries', 9],
  ['namak', 'Hinglish', 'grocery_alias', 'Salt', 'grocery', 'Groceries', 9],
  ['नमक', 'Hindi', 'grocery_alias', 'Salt', 'grocery', 'Groceries', 9],
  ['নুন', 'Bengali', 'grocery_alias', 'Salt', 'grocery', 'Groceries', 8],
  ['ఉప్పు', 'Telugu', 'grocery_alias', 'Salt', 'grocery', 'Groceries', 8],
  ['ಉಪ್ಪು', 'Kannada', 'grocery_alias', 'Salt', 'grocery', 'Groceries', 8],
  ['curd', 'English', 'grocery_alias', 'Curd', 'grocery', 'Groceries', 8],
  ['yogurt', 'English', 'grocery_alias', 'Curd', 'grocery', 'Groceries', 8],
  ['dahi', 'Hinglish', 'grocery_alias', 'Curd', 'grocery', 'Groceries', 9],
  ['दही', 'Hindi', 'grocery_alias', 'Curd', 'grocery', 'Groceries', 9],
  ['দই', 'Bengali', 'grocery_alias', 'Curd', 'grocery', 'Groceries', 9],
  ['పెరుగు', 'Telugu', 'grocery_alias', 'Curd', 'grocery', 'Groceries', 9],
  ['ಮೊಸರು', 'Kannada', 'grocery_alias', 'Curd', 'grocery', 'Groceries', 9],
  ['butter', 'English', 'grocery_alias', 'Butter', 'grocery', 'Groceries', 9],
  ['makhan', 'Hinglish', 'grocery_alias', 'Butter', 'grocery', 'Groceries', 8],
  ['cheese', 'English', 'grocery_alias', 'Cheese', 'grocery', 'Groceries', 8],
  ['paneer', 'Hinglish', 'grocery_alias', 'Paneer', 'grocery', 'Groceries', 9],
  ['dal', 'Hinglish', 'grocery_alias', 'Dal', 'grocery', 'Groceries', 9],
  ['ghee', 'Hinglish', 'grocery_alias', 'Ghee', 'grocery', 'Groceries', 8],
  ['sabzi', 'Hinglish', 'grocery_alias', 'Vegetables', 'grocery', 'Groceries', 10],
  ['sabji', 'Hinglish', 'grocery_alias', 'Vegetables', 'grocery', 'Groceries', 9],
  ['vegetables', 'English', 'grocery_alias', 'Vegetables', 'grocery', 'Groceries', 9],
  ['fruits', 'English', 'grocery_alias', 'Fruits', 'grocery', 'Groceries', 9],
  ['apple', 'English', 'grocery_alias', 'Apple', 'grocery', 'Groceries', 8],
  ['banana', 'English', 'grocery_alias', 'Banana', 'grocery', 'Groceries', 8],
  ['kela', 'Hinglish', 'grocery_alias', 'Banana', 'grocery', 'Groceries', 8],
  ['ginger', 'English', 'grocery_alias', 'Ginger', 'grocery', 'Groceries', 7],
  ['adrak', 'Hinglish', 'grocery_alias', 'Ginger', 'grocery', 'Groceries', 8],
  ['garlic', 'English', 'grocery_alias', 'Garlic', 'grocery', 'Groceries', 7],
  ['lahsun', 'Hinglish', 'grocery_alias', 'Garlic', 'grocery', 'Groceries', 8],
  ['lemon', 'English', 'grocery_alias', 'Lemon', 'grocery', 'Groceries', 7],
  ['nimbu', 'Hinglish', 'grocery_alias', 'Lemon', 'grocery', 'Groceries', 8],
  ['soap', 'English', 'grocery_alias', 'Soap', 'grocery', 'Groceries', 8],
  ['sabun', 'Hinglish', 'grocery_alias', 'Soap', 'grocery', 'Groceries', 8],
  ['toothpaste', 'English', 'grocery_alias', 'Toothpaste', 'grocery', 'Groceries', 8],
  ['detergent', 'English', 'grocery_alias', 'Detergent', 'grocery', 'Groceries', 8],

  // --- Arithmetic Operator Terms (All 6 Languages: 45 entries) ---
  ['plus', 'English', 'operator_term', '+', 'calculator', '', 10],
  ['add', 'English', 'operator_term', '+', 'calculator', '', 10],
  ['sum', 'English', 'operator_term', '+', 'calculator', '', 8],
  ['jodo', 'Hinglish', 'operator_term', '+', 'calculator', '', 10],
  ['jod do', 'Hinglish', 'operator_term', '+', 'calculator', '', 9],
  ['जोड़ो', 'Hindi', 'operator_term', '+', 'calculator', '', 10],
  ['जोड़', 'Hindi', 'operator_term', '+', 'calculator', '', 9],
  ['যোগ', 'Bengali', 'operator_term', '+', 'calculator', '', 10],
  ['জোড়া', 'Bengali', 'operator_term', '+', 'calculator', '', 8],
  ['కూడు', 'Telugu', 'operator_term', '+', 'calculator', '', 10],
  ['కలుపు', 'Telugu', 'operator_term', '+', 'calculator', '', 9],
  ['ಕೂಡಿಸು', 'Kannada', 'operator_term', '+', 'calculator', '', 10],
  ['ಸೇರಿಸು', 'Kannada', 'operator_term', '+', 'calculator', '', 9],
  ['minus', 'English', 'operator_term', '-', 'calculator', '', 10],
  ['subtract', 'English', 'operator_term', '-', 'calculator', '', 10],
  ['less', 'English', 'operator_term', '-', 'calculator', '', 8],
  ['ghatao', 'Hinglish', 'operator_term', '-', 'calculator', '', 10],
  ['kam kar', 'Hinglish', 'operator_term', '-', 'calculator', '', 9],
  ['kam kar do', 'Hinglish', 'operator_term', '-', 'calculator', '', 9],
  ['घटाओ', 'Hindi', 'operator_term', '-', 'calculator', '', 10],
  ['कम करो', 'Hindi', 'operator_term', '-', 'calculator', '', 9],
  ['বিয়োগ', 'Bengali', 'operator_term', '-', 'calculator', '', 10],
  ['বাদ দাও', 'Bengali', 'operator_term', '-', 'calculator', '', 9],
  ['తీసివేయి', 'Telugu', 'operator_term', '-', 'calculator', '', 10],
  ['తగ్గించు', 'Telugu', 'operator_term', '-', 'calculator', '', 8],
  ['ಕಳೆ', 'Kannada', 'operator_term', '-', 'calculator', '', 10],
  ['ಕಡಿಮೆ ಮಾಡು', 'Kannada', 'operator_term', '-', 'calculator', '', 8],
  ['multiply', 'English', 'operator_term', '*', 'calculator', '', 10],
  ['multiplied by', 'English', 'operator_term', '*', 'calculator', '', 10],
  ['into', 'English', 'operator_term', '*', 'calculator', '', 10],
  ['times', 'English', 'operator_term', '*', 'calculator', '', 10],
  ['guna', 'Hinglish', 'operator_term', '*', 'calculator', '', 9],
  ['multiply kar', 'Hinglish', 'operator_term', '*', 'calculator', '', 9],
  ['गुना', 'Hindi', 'operator_term', '*', 'calculator', '', 10],
  ['গুণ', 'Bengali', 'operator_term', '*', 'calculator', '', 10],
  ['గుణించు', 'Telugu', 'operator_term', '*', 'calculator', '', 10],
  ['ಗುಣಿಸು', 'Kannada', 'operator_term', '*', 'calculator', '', 10],
  ['divide', 'English', 'operator_term', '/', 'calculator', '', 10],
  ['divided by', 'English', 'operator_term', '/', 'calculator', '', 10],
  ['bhaag', 'Hinglish', 'operator_term', '/', 'calculator', '', 9],
  ['divide kar', 'Hinglish', 'operator_term', '/', 'calculator', '', 9],
  ['भाग', 'Hindi', 'operator_term', '/', 'calculator', '', 10],
  ['ভাগ', 'Bengali', 'operator_term', '/', 'calculator', '', 10],
  ['భాగించు', 'Telugu', 'operator_term', '/', 'calculator', '', 10],
  ['ಭಾಗಿಸು', 'Kannada', 'operator_term', '/', 'calculator', '', 10],

  // --- Currency Aliases & Operational Cues (67 entries) ---
  ['inr', 'English', 'currency_alias', 'INR', 'expenses', '', 10],
  ['rs', 'English', 'currency_alias', 'INR', 'expenses', '', 10],
  ['rupees', 'English', 'currency_alias', 'INR', 'expenses', '', 10],
  ['rupee', 'English', 'currency_alias', 'INR', 'expenses', '', 9],
  ['rupaye', 'Hinglish', 'currency_alias', 'INR', 'expenses', '', 10],
  ['rupaiya', 'Hinglish', 'currency_alias', 'INR', 'expenses', '', 9],
  ['रुपये', 'Hindi', 'currency_alias', 'INR', 'expenses', '', 10],
  ['रुपए', 'Hindi', 'currency_alias', 'INR', 'expenses', '', 10],
  ['টাকা', 'Bengali', 'currency_alias', 'INR', 'expenses', '', 10],
  ['taka', 'Hinglish', 'currency_alias', 'INR', 'expenses', '', 8],
  ['రూపాయలు', 'Telugu', 'currency_alias', 'INR', 'expenses', '', 10],
  ['ರೂಪಾಯಿ', 'Kannada', 'currency_alias', 'INR', 'expenses', '', 10],
  ['usd', 'English', 'currency_alias', 'USD', 'expenses', '', 10],
  ['dollar', 'English', 'currency_alias', 'USD', 'expenses', '', 10],
  ['dollars', 'English', 'currency_alias', 'USD', 'expenses', '', 10],
  ['eur', 'English', 'currency_alias', 'EUR', 'expenses', '', 9],
  ['euro', 'English', 'currency_alias', 'EUR', 'expenses', '', 9],
  ['euros', 'English', 'currency_alias', 'EUR', 'expenses', '', 9],
  ['gbp', 'English', 'currency_alias', 'GBP', 'expenses', '', 9],
  ['pound', 'English', 'currency_alias', 'GBP', 'expenses', '', 9],
  ['pounds', 'English', 'currency_alias', 'GBP', 'expenses', '', 9],
  ['aed', 'English', 'currency_alias', 'AED', 'expenses', '', 8],
  ['dirham', 'English', 'currency_alias', 'AED', 'expenses', '', 8],
  ['sgd', 'English', 'currency_alias', 'SGD', 'expenses', '', 7],
  ['cad', 'English', 'currency_alias', 'CAD', 'expenses', '', 7],
  ['aud', 'English', 'currency_alias', 'AUD', 'expenses', '', 7],
  ['jpy', 'English', 'currency_alias', 'JPY', 'expenses', '', 7],
  ['yen', 'English', 'currency_alias', 'JPY', 'expenses', '', 7],
  ['paisa', 'Hinglish', 'currency_alias', 'INR', 'expenses', '', 8],
  ['paise', 'Hinglish', 'currency_alias', 'INR', 'expenses', '', 8],
  ['पैसे', 'Hindi', 'currency_alias', 'INR', 'expenses', '', 8],
  ['পয়সা', 'Bengali', 'currency_alias', 'INR', 'expenses', '', 8],
  ['డబ్బులు', 'Telugu', 'currency_alias', 'INR', 'expenses', '', 8],
  ['ಹಣ', 'Kannada', 'currency_alias', 'INR', 'expenses', '', 8],
  ['total kitna', 'Hinglish', 'intent_cue', 'query_total', 'expenses', '', 9],
  ['kitna hua', 'Hinglish', 'intent_cue', 'query_total', 'expenses', '', 9],
  ['kitne hue', 'Hinglish', 'intent_cue', 'query_total', 'expenses', '', 9],
  ['hata do', 'Hinglish', 'intent_cue', 'delete_last', 'expenses', '', 9],
  ['badal do', 'Hinglish', 'intent_cue', 'update_record', 'expenses', '', 9],
  ['cancel kar', 'Hinglish', 'intent_cue', 'delete_record', 'reminders', '', 8],
  ['ho gaya', 'Hinglish', 'intent_cue', 'complete_record', 'reminders', '', 9],
  ['mil gaye', 'Hinglish', 'intent_cue', 'money_lent_repaid', 'money_lent', '', 9],
  ['chahiye', 'Hinglish', 'intent_cue', 'grocery_add', 'grocery', '', 9],
  ['mangwana hai', 'Hinglish', 'intent_cue', 'grocery_add', 'grocery', '', 8],
  ['lana hai', 'Hinglish', 'intent_cue', 'grocery_add', 'grocery', '', 8],
  ['note kar lo', 'Hinglish', 'intent_cue', 'thought_add', 'thoughts', '', 9],
  ['likh lo', 'Hinglish', 'intent_cue', 'thought_add', 'thoughts', '', 9],
  ['meeting', 'English', 'intent_cue', 'reminder_add', 'reminders', '', 9],
  ['appointment', 'English', 'intent_cue', 'reminder_add', 'reminders', '', 9],
  ['call', 'English', 'intent_cue', 'reminder_add', 'reminders', '', 8],
  ['dawai yaad', 'Hinglish', 'intent_cue', 'reminder_add', 'reminders', '', 9],
  ['convert', 'English', 'intent_cue', 'currency_convert', 'calculator', '', 8],
  ['in inr', 'English', 'intent_cue', 'currency_convert', 'calculator', '', 8],
  ['in usd', 'English', 'intent_cue', 'currency_convert', 'calculator', '', 8],
  ['per kg', 'English', 'intent_cue', 'unit_price', 'expenses', '', 9],
  ['kilo', 'Hinglish', 'slang', 'kg', 'expenses', '', 9],
  ['darjan', 'Hinglish', 'slang', 'dozen', 'grocery', '', 8],
  ['dozen', 'English', 'slang', 'dozen', 'grocery', '', 8],
  ['packet', 'English', 'slang', 'pack', 'grocery', '', 8],
  ['aadha kilo', 'Hinglish', 'slang', '500g', 'grocery', '', 8],
  ['ek kilo', 'Hinglish', 'slang', '1kg', 'grocery', '', 8],
  ['actually', 'English', 'intent_cue', 'correction', 'expenses', '', 10],
  ['nahi', 'Hinglish', 'intent_cue', 'correction', 'expenses', '', 10],
  ['sorry', 'English', 'intent_cue', 'correction', 'expenses', '', 9],
  ['matlab', 'Hinglish', 'intent_cue', 'correction', 'expenses', '', 9],
  ['instead', 'English', 'intent_cue', 'correction', 'expenses', '', 9],
  ['galat', 'Hinglish', 'intent_cue', 'correction', 'expenses', '', 9],
  ['change', 'English', 'intent_cue', 'correction', 'expenses', '', 8],
];

// Number words 0-20 across English, Hindi, Hinglish, Bengali, Telugu, Kannada
const NUMBER_WORDS_SEED: Array<[string, string, number]> = [
  // English (0-20)
  ['English', 'zero', 0], ['English', 'one', 1], ['English', 'two', 2], ['English', 'three', 3],
  ['English', 'four', 4], ['English', 'five', 5], ['English', 'six', 6], ['English', 'seven', 7],
  ['English', 'eight', 8], ['English', 'nine', 9], ['English', 'ten', 10], ['English', 'eleven', 11],
  ['English', 'twelve', 12], ['English', 'thirteen', 13], ['English', 'fourteen', 14], ['English', 'fifteen', 15],
  ['English', 'sixteen', 16], ['English', 'seventeen', 17], ['English', 'eighteen', 18], ['English', 'nineteen', 19],
  ['English', 'twenty', 20],
  // Hinglish (0-1000)
  ['Hinglish', 'shunya', 0], ['Hinglish', 'ek', 1], ['Hinglish', 'do', 2], ['Hinglish', 'teen', 3],
  ['Hinglish', 'char', 4], ['Hinglish', 'chaar', 4], ['Hinglish', 'paanch', 5], ['Hinglish', 'panch', 5],
  ['Hinglish', 'chhe', 6], ['Hinglish', 'saat', 7], ['Hinglish', 'aath', 8], ['Hinglish', 'nau', 9],
  ['Hinglish', 'das', 10], ['Hinglish', 'gyarah', 11], ['Hinglish', 'barah', 12], ['Hinglish', 'terah', 13],
  ['Hinglish', 'chaudah', 14], ['Hinglish', 'pandrah', 15], ['Hinglish', 'solah', 16], ['Hinglish', 'satrah', 17],
  ['Hinglish', 'atharah', 18], ['Hinglish', 'unnis', 19], ['Hinglish', 'bees', 20],
  ['Hinglish', 'pachees', 25], ['Hinglish', 'pachhees', 25], ['Hinglish', 'tees', 30],
  ['Hinglish', 'chalis', 40], ['Hinglish', 'chaalis', 40], ['Hinglish', 'paitalis', 45],
  ['Hinglish', 'pachas', 50], ['Hinglish', 'pachaas', 50], ['Hinglish', 'pachpan', 55],
  ['Hinglish', 'sath', 60], ['Hinglish', 'sattar', 70], ['Hinglish', 'pachhattar', 75],
  ['Hinglish', 'assi', 80], ['Hinglish', 'nabbe', 90], ['Hinglish', 'sau', 100],
  ['Hinglish', 'hazaar', 1000], ['Hinglish', 'hazar', 1000],
  // Hindi (0-100)
  ['Hindi', 'शून्य', 0], ['Hindi', 'एक', 1], ['Hindi', 'दो', 2], ['Hindi', 'तीन', 3],
  ['Hindi', 'चार', 4], ['Hindi', 'पाँच', 5], ['Hindi', 'पांच', 5], ['Hindi', 'छह', 6],
  ['Hindi', 'सात', 7], ['Hindi', 'आठ', 8], ['Hindi', 'नौ', 9], ['Hindi', 'दस', 10],
  ['Hindi', 'ग्यारह', 11], ['Hindi', 'बारह', 12], ['Hindi', 'तेरह', 13], ['Hindi', 'चौदह', 14],
  ['Hindi', 'पंद्रह', 15], ['Hindi', 'सोलह', 16], ['Hindi', 'सत्रह', 17], ['Hindi', 'अठारह', 18],
  ['Hindi', 'उन्नीस', 19], ['Hindi', 'बीस', 20],
  ['Hindi', 'तीस', 30], ['Hindi', 'चालीस', 40], ['Hindi', 'पचास', 50],
  ['Hindi', 'साठ', 60], ['Hindi', 'सत्तर', 70], ['Hindi', 'अस्सी', 80], ['Hindi', 'नब्बे', 90], ['Hindi', 'सौ', 100],
  // Bengali (0-20)
  ['Bengali', 'শূন্য', 0], ['Bengali', 'এক', 1], ['Bengali', 'দুই', 2], ['Bengali', 'তিন', 3],
  ['Bengali', 'চার', 4], ['Bengali', 'পাঁচ', 5], ['Bengali', 'ছয়', 6], ['Bengali', 'সাত', 7],
  ['Bengali', 'আট', 8], ['Bengali', 'নয়', 9], ['Bengali', 'দশ', 10], ['Bengali', 'এগারো', 11],
  ['Bengali', 'বারো', 12], ['Bengali', 'তেরো', 13], ['Bengali', 'চৌদ্দ', 14], ['Bengali', 'পনেরো', 15],
  ['Bengali', 'ষোলো', 16], ['Bengali', 'সতেরো', 17], ['Bengali', 'আঠারো', 18], ['Bengali', 'উনিশ', 19],
  ['Bengali', 'কুড়ি', 20], ['Bengali', 'বিশ', 20],
  // Telugu (0-20)
  ['Telugu', 'సున్నా', 0], ['Telugu', 'ఒకటి', 1], ['Telugu', 'రెండు', 2], ['Telugu', 'మూడు', 3],
  ['Telugu', 'నాలుగు', 4], ['Telugu', 'ఐదు', 5], ['Telugu', 'ఆరు', 6], ['Telugu', 'ఏడు', 7],
  ['Telugu', 'ఎనిమిది', 8], ['Telugu', 'తొమ్మిది', 9], ['Telugu', 'పది', 10], ['Telugu', 'పదకొండు', 11],
  ['Telugu', 'పన్నెండు', 12], ['Telugu', 'పదమూడు', 13], ['Telugu', 'పద్నాలుగు', 14], ['Telugu', 'పదిహేను', 15],
  ['Telugu', 'పదహారు', 16], ['Telugu', 'పదిహేడు', 17], ['Telugu', 'పద్దెనిమిది', 18], ['Telugu', 'పందొమ్మిది', 19],
  ['Telugu', 'ఇరవై', 20],
  // Kannada (0-20)
  ['Kannada', 'ಸೊನ್ನೆ', 0], ['Kannada', 'ಒಂದು', 1], ['Kannada', 'ಎರಡು', 2], ['Kannada', 'ಮೂರು', 3],
  ['Kannada', 'ನಾಲ್ಕು', 4], ['Kannada', 'ಐದು', 5], ['Kannada', 'ಆರು', 6], ['Kannada', 'ಏಳು', 7],
  ['Kannada', 'ಎಂಟು', 8], ['Kannada', 'ಒಂಬತ್ತು', 9], ['Kannada', 'ಹತ್ತು', 10], ['Kannada', 'ಹನ್ನೊಂದು', 11],
  ['Kannada', 'ಹನ್ನೆರಡು', 12], ['Kannada', 'ಹದಿಮೂರು', 13], ['Kannada', 'ಹದಿನಾಲ್ಕು', 14], ['Kannada', 'ಹದಿನೈದು', 15],
  ['Kannada', 'ಹದಿನಾರು', 16], ['Kannada', 'ಹದಿನೇಳು', 17], ['Kannada', 'ಹದಿನೆಂಟು', 18], ['Kannada', 'ಹತ್ತೊಂಬತ್ತು', 19],
  ['Kannada', 'ಇಪ್ಪತ್ತು', 20],
];

const SPEECH_EXAMPLES_SEED: Array<{
  language: string;
  phrase: string;
  intent_summary: string;
  intent_tags: string;
  is_mixed: number;
}> = [
  // English
  {
    language: 'English',
    phrase: 'Spent 120 on coffee',
    intent_summary: 'expense_add(item=Coffee, amount=120, category=Food & Dining)',
    intent_tags: 'expense_add',
    is_mixed: 0,
  },
  {
    language: 'English',
    phrase: 'Remind me tomorrow at 8 am to take medicine',
    intent_summary: 'reminder_add(title=Take medicine, due_at=tomorrow 08:00 local)',
    intent_tags: 'reminder_add',
    is_mixed: 0,
  },
  {
    language: 'English',
    phrase: 'Add milk and bread to grocery list',
    intent_summary: 'grocery_add(Milk), grocery_add(Bread)',
    intent_tags: 'grocery_add',
    is_mixed: 0,
  },
  {
    language: 'English',
    phrase: 'Lent Rajeyo 500 for lunch',
    intent_summary: 'money_lent_add(person=Rajeyo, amount=500)',
    intent_tags: 'money_lent_add',
    is_mixed: 0,
  },
  {
    language: 'English',
    phrase: 'Actually coffee was 150 not 120',
    intent_summary: 'expense_update(matchQuery=coffee, amount=150) — update existing record, no duplicate',
    intent_tags: 'expense_update',
    is_mixed: 0,
  },
  // Hinglish
  {
    language: 'Hinglish',
    phrase: 'Aaj 60 rupaye aloo par kharch hue. Rajeyo ko 500 udhaar diye. Kal 8 baje dawai yaad dilana. Aur bread grocery mein add kar do.',
    intent_summary: '4 actions: expense_add(Aloo, 60), money_lent_add(Rajeyo, 500), reminder_add(Dawai, tomorrow 08:00), grocery_add(Bread)',
    intent_tags: 'expense_add,money_lent_add,reminder_add,grocery_add',
    is_mixed: 1,
  },
  {
    language: 'Hinglish',
    phrase: '100 plus 50. Nahi, 20 minus kar do.',
    intent_summary: 'Pure calculation only (100 + 50 - 20 = 130). Do NOT create expense.',
    intent_tags: 'calculation',
    is_mixed: 0,
  },
  {
    language: 'Hinglish',
    phrase: '60 plus 30. Isme 20 minus kar do. Ab 5 se multiply kar.',
    intent_summary: 'Sequential calculation ((60 + 30 - 20) * 5 = 350). Do NOT log as expense.',
    intent_tags: 'calculation',
    is_mixed: 0,
  },
  {
    language: 'Hinglish',
    phrase: '2 kg aloo at 30 per kg',
    intent_summary: 'expense_add(item=Aloo, unitQuantity=2, unitPrice=30, amount=60, category=Groceries)',
    intent_tags: 'expense_add',
    is_mixed: 0,
  },
  {
    language: 'Hinglish',
    phrase: 'Chai samosa 50 rupaye kharch aur doodh grocery mein daal do',
    intent_summary: '2 actions: expense_add(Chai samosa, 50, Food & Dining), grocery_add(Doodh)',
    intent_tags: 'expense_add,grocery_add',
    is_mixed: 1,
  },
  {
    language: 'Hinglish',
    phrase: 'Rajeyo ne 500 wapas de diye',
    intent_summary: 'money_lent_repaid(person=Rajeyo)',
    intent_tags: 'money_lent_repaid',
    is_mixed: 0,
  },
  {
    language: 'Hinglish',
    phrase: 'Auto ka kiraya 40 nahi 45 tha, update kar do',
    intent_summary: 'expense_update(matchQuery=Auto, amount=45)',
    intent_tags: 'expense_update',
    is_mixed: 0,
  },
  // Hindi (Devanagari)
  {
    language: 'Hindi',
    phrase: 'आज चाय पर 40 रुपये खर्च हुए',
    intent_summary: 'expense_add(item=चाय, amount=40, category=Food & Dining)',
    intent_tags: 'expense_add',
    is_mixed: 0,
  },
  {
    language: 'Hindi',
    phrase: 'कल सुबह 8 बजे दवाई लेना याद दिलाना और दूध किराने की सूची में जोड़ दो',
    intent_summary: '2 actions: reminder_add(दवाई लेना, tomorrow 08:00), grocery_add(दूध)',
    intent_tags: 'reminder_add,grocery_add',
    is_mixed: 1,
  },
  {
    language: 'Hindi',
    phrase: 'राजेयो को 500 रुपये उधार दिए',
    intent_summary: 'money_lent_add(person=राजेयो, amount=500)',
    intent_tags: 'money_lent_add',
    is_mixed: 0,
  },
  // Bengali
  {
    language: 'Bengali',
    phrase: 'আজ চায়ের জন্য 30 টাকা খরচ হয়েছে',
    intent_summary: 'expense_add(item=চা, amount=30, category=Food & Dining)',
    intent_tags: 'expense_add',
    is_mixed: 0,
  },
  {
    language: 'Bengali',
    phrase: 'কাল সকাল 8টায় ওষুধ খাওয়ার কথা মনে করিয়ে দিও এবং দুধ ও ডিম বাজারের তালিকায় যোগ করো',
    intent_summary: '3 actions: reminder_add(ওষুধ খাওয়া), grocery_add(দুধ), grocery_add(ডিম)',
    intent_tags: 'reminder_add,grocery_add',
    is_mixed: 1,
  },
  // Telugu
  {
    language: 'Telugu',
    phrase: 'ఈరోజు ఆటోకు 60 రూపాయలు ఖర్చు అయింది',
    intent_summary: 'expense_add(item=ఆటో, amount=60, category=Transport)',
    intent_tags: 'expense_add',
    is_mixed: 0,
  },
  {
    language: 'Telugu',
    phrase: 'రేపు ఉదయం 8 గంటలకు మందులు వేసుకోవాలని గుర్తు చేయి మరియు పాలు కిరాణా లిస్ట్‌లో చేర్చు',
    intent_summary: '2 actions: reminder_add(మందులు వేసుకోవడం), grocery_add(పాలు)',
    intent_tags: 'reminder_add,grocery_add',
    is_mixed: 1,
  },
  // Kannada
  {
    language: 'Kannada',
    phrase: 'ಇಂದು ಕಾಫಿಗೆ 50 ರೂಪಾಯಿ ಖರ್ಚಾಯಿತು',
    intent_summary: 'expense_add(item=ಕಾಫಿ, amount=50, category=Food & Dining)',
    intent_tags: 'expense_add',
    is_mixed: 0,
  },
  {
    language: 'Kannada',
    phrase: 'ನಾಳೆ ಬೆಳಿಗ್ಗೆ 8 ಗಂಟೆಗೆ ಔಷಧಿ ತೆಗೆದುಕೊಳ್ಳಲು ನೆನಪಿಸು ಮತ್ತು ಹಾಲು ಗ್ರೋಸರಿ ಪಟ್ಟಿಗೆ ಸೇರಿಸು',
    intent_summary: '2 actions: reminder_add(ಔಷಧಿ ತೆಗೆದುಕೊಳ್ಳುವುದು), grocery_add(ಹಾಲು)',
    intent_tags: 'reminder_add,grocery_add',
    is_mixed: 1,
  },
];

const CORRECTION_PATTERNS_SEED: Array<[string, string, string, string]> = [
  ['English', 'actually|sorry|wait|oops|i mean|instead|change|update|make it|not', 'inline_or_record_correction', 'Replace previous value or update existing database record rather than duplicating.'],
  ['Hinglish', 'nahi|na|matlab|galat|badal|hata do|update kar|change kar', 'inline_or_record_correction', 'Mid-speech Hinglish override or edit on last committed record.'],
  ['Hindi', 'नहीं|अरे नहीं|गलत|बदल दो|हटा दो|माफ करना', 'inline_or_record_correction', 'Hindi self-correction or edit request.'],
  ['Bengali', 'না|ভুল|বদল|বাদ দাও|সরি', 'inline_or_record_correction', 'Bengali correction or removal cue.'],
  ['Telugu', 'కాదు|తప్పు|మార్చు|తొలగించు', 'inline_or_record_correction', 'Telugu correction or edit cue.'],
  ['Kannada', 'ಅಲ್ಲ|ತಪ್ಪು|ಬದಲಾಯಿಸು|ತೆಗೆದುಹಾಕು', 'inline_or_record_correction', 'Kannada correction or edit cue.'],
];

const AMBIGUITY_RULES_SEED: AmbiguityRuleRow[] = [
  {
    rule_key: 'missing_amount_expense_or_lent',
    condition_summary: 'User mentions spending or lending money without an amount (e.g. "Aloo kharida", "Rajeyo ko paise diye") and it is not a grocery list request.',
    action_policy: 'ask_clarification',
    example_prompt: 'How much did you spend on Aloo?',
  },
  {
    rule_key: 'ambiguous_person_amount',
    condition_summary: 'User states only a person name and a number (e.g. "Rajeyo 500") with no verb indicating lent, repaid, or spent.',
    action_policy: 'ask_clarification',
    example_prompt: 'Did you lend 500 to Rajeyo, or did Rajeyo repay you 500?',
  },
  {
    rule_key: 'vague_edit_without_target',
    condition_summary: 'User asks to change/delete something without specifying which record or what new value (e.g. "Change milk").',
    action_policy: 'ask_clarification',
    example_prompt: 'What would you like to change for milk?',
  },
  {
    rule_key: 'clear_command_no_question',
    condition_summary: 'Intent and required values are clear (e.g. "Coffee 120", "Add bread to grocery").',
    action_policy: 'execute_immediately',
    example_prompt: 'Never ask unnecessary confirmation or category questions.',
  },
];

export function normalizeTextForLookup(text: string): string {
  return text
    .normalize('NFC')
    .toLowerCase()
    .replace(/[−–—]/g, '-')
    .replace(/[×✕]/g, '*')
    .replace(/÷/g, '/')
    .replace(/[^\p{L}\p{M}\p{N}\s.+\-*/₹$€£@%]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function buildFtsQuery(normalized: string): string {
  const tokens = normalized
    .split(/\s+/)
    .map((t) => t.replace(/[^\p{L}\p{M}\p{N}]/gu, '').trim())
    .filter((t) => t.length >= 2);
  if (tokens.length === 0) return '';
  // Quote tokens safely for FTS5 OR query
  return tokens.slice(0, 12).map((t) => `"${t.replace(/"/g, '')}"*`).join(' OR ');
}

function seedKnowledgeBaseIfNeeded(): void {
  const intentCount = knowledgeDb
    .prepare(`SELECT COUNT(*) AS count FROM intent_definitions`)
    .get() as { count: number };

  if ((intentCount?.count || 0) === 0) {
    const insertIntent = knowledgeDb.prepare(
      `INSERT OR IGNORE INTO intent_definitions (intent_name, target_section, execution_policy, required_fields_json, description)
       VALUES (?, ?, ?, ?, ?)`
    );
    knowledgeDb.transaction(() => {
      for (const row of INTENT_DEFINITIONS_SEED) {
        insertIntent.run(
          row.intent_name,
          row.target_section,
          row.execution_policy,
          row.required_fields_json,
          row.description
        );
      }
    })();
  }

  const lexCount = knowledgeDb
    .prepare(`SELECT COUNT(*) AS count FROM vocabulary_lexicon`)
    .get() as { count: number };

  if ((lexCount?.count || 0) === 0) {
    const insertLex = knowledgeDb.prepare(
      `INSERT OR IGNORE INTO vocabulary_lexicon
       (normalized_term, raw_term, language, entry_type, canonical_value, target_section, preferred_category, frequency_weight)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    );
    const insertLexFts = knowledgeDb.prepare(
      `INSERT INTO vocabulary_lexicon_fts (lex_id, normalized_term, raw_term, language, canonical_value, preferred_category)
       VALUES (?, ?, ?, ?, ?, ?)`
    );

    knowledgeDb.transaction(() => {
      for (const [rawTerm, lang, entryType, canonical, targetSec, prefCat, weight] of VOCABULARY_SEED_TUPLES) {
        const norm = normalizeTextForLookup(rawTerm);
        const info = insertLex.run(
          norm,
          rawTerm,
          lang,
          entryType,
          canonical,
          targetSec,
          prefCat,
          weight
        );
        if (info.changes > 0) {
          insertLexFts.run(
            Number(info.lastInsertRowid),
            norm,
            rawTerm,
            lang,
            canonical,
            prefCat
          );
        }
      }
    })();
  }

  const insertNum = knowledgeDb.prepare(
    `INSERT OR IGNORE INTO number_words (language, word, normalized_word, numeric_value)
     VALUES (?, ?, ?, ?)`
  );
  knowledgeDb.transaction(() => {
    for (const [lang, word, val] of NUMBER_WORDS_SEED) {
      insertNum.run(lang, word, normalizeTextForLookup(word), val);
    }
  })();

  const exCount = knowledgeDb
    .prepare(`SELECT COUNT(*) AS count FROM speech_examples`)
    .get() as { count: number };

  if ((exCount?.count || 0) === 0) {
    const insertEx = knowledgeDb.prepare(
      `INSERT OR IGNORE INTO speech_examples (language, phrase, normalized_phrase, intent_summary, intent_tags, is_mixed)
       VALUES (?, ?, ?, ?, ?, ?)`
    );
    const insertExFts = knowledgeDb.prepare(
      `INSERT INTO speech_examples_fts (example_id, language, normalized_phrase, intent_summary, intent_tags)
       VALUES (?, ?, ?, ?, ?)`
    );

    knowledgeDb.transaction(() => {
      for (const ex of SPEECH_EXAMPLES_SEED) {
        const norm = normalizeTextForLookup(ex.phrase);
        const info = insertEx.run(
          ex.language,
          ex.phrase,
          norm,
          ex.intent_summary,
          ex.intent_tags,
          ex.is_mixed
        );
        if (info.changes > 0) {
          insertExFts.run(
            Number(info.lastInsertRowid),
            ex.language,
            norm,
            ex.intent_summary,
            ex.intent_tags
          );
        }
      }
    })();
  }

  const corrCount = knowledgeDb
    .prepare(`SELECT COUNT(*) AS count FROM correction_patterns`)
    .get() as { count: number };

  if ((corrCount?.count || 0) === 0) {
    const insertCorr = knowledgeDb.prepare(
      `INSERT OR IGNORE INTO correction_patterns (language, pattern, correction_type, description)
       VALUES (?, ?, ?, ?)`
    );
    knowledgeDb.transaction(() => {
      for (const [lang, pat, type, desc] of CORRECTION_PATTERNS_SEED) {
        insertCorr.run(lang, pat, type, desc);
      }
    })();
  }

  const ambCount = knowledgeDb
    .prepare(`SELECT COUNT(*) AS count FROM ambiguity_rules`)
    .get() as { count: number };

  if ((ambCount?.count || 0) === 0) {
    const insertAmb = knowledgeDb.prepare(
      `INSERT OR IGNORE INTO ambiguity_rules (rule_key, condition_summary, action_policy, example_prompt)
       VALUES (?, ?, ?, ?)`
    );
    knowledgeDb.transaction(() => {
      for (const r of AMBIGUITY_RULES_SEED) {
        insertAmb.run(r.rule_key, r.condition_summary, r.action_policy, r.example_prompt);
      }
    })();
  }

  // Incremental seed additions for grocery aliases & Indian household staples across 6 languages
  const EXTRA_VOCAB_TUPLES: LexSeedTuple[] = [
    ['matar', 'Hinglish', 'grocery_alias', 'Peas', 'grocery', 'Groceries', 10],
    ['hare matar', 'Hinglish', 'grocery_alias', 'Peas', 'grocery', 'Groceries', 9],
    ['मटर', 'Hindi', 'grocery_alias', 'Peas', 'grocery', 'Groceries', 10],
    ['মটরশুঁটি', 'Bengali', 'grocery_alias', 'Peas', 'grocery', 'Groceries', 9],
    ['బఠానీ', 'Telugu', 'grocery_alias', 'Peas', 'grocery', 'Groceries', 9],
    ['ಬಟಾಣಿ', 'Kannada', 'grocery_alias', 'Peas', 'grocery', 'Groceries', 9],
    ['garam masala', 'Hinglish', 'grocery_alias', 'Garam masala', 'grocery', 'Groceries', 10],
    ['गरम मसाला', 'Hindi', 'grocery_alias', 'Garam masala', 'grocery', 'Groceries', 10],
    ['গরম মশলা', 'Bengali', 'grocery_alias', 'Garam masala', 'grocery', 'Groceries', 9],
    ['గరం మసాలా', 'Telugu', 'grocery_alias', 'Garam masala', 'grocery', 'Groceries', 9],
    ['ಗರಂ ಮಸಾಲಾ', 'Kannada', 'grocery_alias', 'Garam masala', 'grocery', 'Groceries', 9],
    ['dhaniya', 'Hinglish', 'grocery_alias', 'Coriander', 'grocery', 'Groceries', 9],
    ['dhania', 'Hinglish', 'grocery_alias', 'Coriander', 'grocery', 'Groceries', 9],
    ['haldi', 'Hinglish', 'grocery_alias', 'Turmeric', 'grocery', 'Groceries', 9],
    ['jeera', 'Hinglish', 'grocery_alias', 'Cumin', 'grocery', 'Groceries', 9],
    ['adrak', 'Hinglish', 'grocery_alias', 'Ginger', 'grocery', 'Groceries', 9],
    ['lahsun', 'Hinglish', 'grocery_alias', 'Garlic', 'grocery', 'Groceries', 9],
    ['gajar', 'Hinglish', 'grocery_alias', 'Carrots', 'grocery', 'Groceries', 9],
    ['shimla mirch', 'Hinglish', 'grocery_alias', 'Capsicum', 'grocery', 'Groceries', 9],
    ['bhindi', 'Hinglish', 'grocery_alias', 'Okra', 'grocery', 'Groceries', 9],
    ['baingan', 'Hinglish', 'grocery_alias', 'Eggplant', 'grocery', 'Groceries', 9],
    ['palak', 'Hinglish', 'grocery_alias', 'Spinach', 'grocery', 'Groceries', 9],
    ['gobhi', 'Hinglish', 'grocery_alias', 'Cauliflower', 'grocery', 'Groceries', 9],
    ['poha', 'Hinglish', 'grocery_alias', 'Poha', 'grocery', 'Groceries', 8],
    ['suji', 'Hinglish', 'grocery_alias', 'Semolina', 'grocery', 'Groceries', 8],
    ['besan', 'Hinglish', 'grocery_alias', 'Gram flour', 'grocery', 'Groceries', 8],
    ['chana', 'Hinglish', 'grocery_alias', 'Chickpeas', 'grocery', 'Groceries', 8],
    ['rajma', 'Hinglish', 'grocery_alias', 'Kidney beans', 'grocery', 'Groceries', 8],
    ['kela', 'Hinglish', 'grocery_alias', 'Bananas', 'grocery', 'Groceries', 9],
    ['seb', 'Hinglish', 'grocery_alias', 'Apples', 'grocery', 'Groceries', 9],
    ['dahi', 'Hinglish', 'grocery_alias', 'Curd', 'grocery', 'Groceries', 9],
    ['makhan', 'Hinglish', 'grocery_alias', 'Butter', 'grocery', 'Groceries', 9],
    ['cheeni', 'Hinglish', 'grocery_alias', 'Sugar', 'grocery', 'Groceries', 9],
    ['namak', 'Hinglish', 'grocery_alias', 'Salt', 'grocery', 'Groceries', 9],
    ['chai patti', 'Hinglish', 'grocery_alias', 'Tea leaves', 'grocery', 'Groceries', 9],
    ['mirch', 'Hinglish', 'grocery_alias', 'Chillies', 'grocery', 'Groceries', 8],
    ['nimbu', 'Hinglish', 'grocery_alias', 'Lemons', 'grocery', 'Groceries', 9],
    ['chocolate', 'English', 'grocery_alias', 'Chocolate', 'grocery', 'Groceries', 10],
    ['chocolates', 'English', 'grocery_alias', 'Chocolate', 'grocery', 'Groceries', 9],
    ['coffee', 'English', 'category_alias', 'Coffee', 'expenses', 'Food & Dining', 9],
    ['chai', 'Hinglish', 'category_alias', 'Tea', 'expenses', 'Food & Dining', 9],
    ['bread', 'English', 'grocery_alias', 'Bread', 'grocery', 'Groceries', 9],
    ['eggs', 'English', 'grocery_alias', 'Eggs', 'grocery', 'Groceries', 9],
    ['ande', 'Hinglish', 'grocery_alias', 'Eggs', 'grocery', 'Groceries', 9],
    ['li', 'Hinglish', 'intent_cue', 'expense_add', 'expenses', '', 9],
    ['lena hai', 'Hinglish', 'intent_cue', 'grocery_add', 'grocery', '', 10],
    ['leni hai', 'Hinglish', 'intent_cue', 'grocery_add', 'grocery', '', 9],
    ['lene hain', 'Hinglish', 'intent_cue', 'grocery_add', 'grocery', '', 9],
    ['list se hatao', 'Hinglish', 'intent_cue', 'grocery_remove', 'grocery', '', 10],
    ['list se tick', 'Hinglish', 'intent_cue', 'grocery_complete', 'grocery', '', 10],
    ['paav', 'Hinglish', 'slang', '0.25', 'grocery', '', 9],
    ['dedh', 'Hinglish', 'slang', '1.5', 'grocery', '', 9],
    ['dhai', 'Hinglish', 'slang', '2.5', 'grocery', '', 9],
    ['sava', 'Hinglish', 'slang', '1.25', 'grocery', '', 8],
    ['khoroch', 'Bengali', 'intent_cue', 'expense_add', 'expenses', '', 9],
    ['kharchu', 'Telugu', 'intent_cue', 'expense_add', 'expenses', '', 9],
    ['kharchu', 'Kannada', 'intent_cue', 'expense_add', 'expenses', '', 9],
  ];

  const insertExtraLex = knowledgeDb.prepare(
    `INSERT OR IGNORE INTO vocabulary_lexicon
     (normalized_term, raw_term, language, entry_type, canonical_value, target_section, preferred_category, frequency_weight)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
  );
  const insertExtraLexFts = knowledgeDb.prepare(
    `INSERT INTO vocabulary_lexicon_fts (lex_id, normalized_term, raw_term, language, canonical_value, preferred_category)
     VALUES (?, ?, ?, ?, ?, ?)`
  );

  knowledgeDb.transaction(() => {
    for (const [rawTerm, lang, entryType, canonical, targetSec, prefCat, weight] of EXTRA_VOCAB_TUPLES) {
      const norm = normalizeTextForLookup(rawTerm);
      const info = insertExtraLex.run(
        norm,
        rawTerm,
        lang,
        entryType,
        canonical,
        targetSec,
        prefCat,
        weight
      );
      if (info.changes > 0) {
        insertExtraLexFts.run(
          Number(info.lastInsertRowid),
          norm,
          rawTerm,
          lang,
          canonical,
          prefCat
        );
      }
    }
  })();

  // Seed v2 schema multi-action examples & segmentation cues
  const v2Examples = getV2MultiActionExamples();
  if (v2Examples.length > 0) {
    const insertMulti = knowledgeDb.prepare(
      `INSERT OR IGNORE INTO multi_action_examples (utterance, normalized_utterance, language, expected_json)
       VALUES (?, ?, ?, ?)`
    );
    const insertMultiEx = knowledgeDb.prepare(
      `INSERT OR IGNORE INTO speech_examples (language, phrase, normalized_phrase, intent_summary, intent_tags, is_mixed)
       VALUES (?, ?, ?, ?, ?, 1)`
    );
    const insertMultiExFts = knowledgeDb.prepare(
      `INSERT INTO speech_examples_fts (example_id, language, normalized_phrase, intent_summary, intent_tags)
       VALUES (?, ?, ?, ?, ?)`
    );
    knowledgeDb.transaction(() => {
      for (const ex of v2Examples) {
        const norm = normalizeTextForLookup(ex.utterance);
        insertMulti.run(ex.utterance, norm, ex.language, JSON.stringify(ex.expected));
        const acts = Array.isArray((ex.expected as { actions?: unknown[] }).actions)
          ? ((ex.expected as { actions: Array<{ intent?: string }> }).actions)
          : [];
        const tags = [...new Set(acts.map((a) => a.intent || '').filter(Boolean))].join(',');
        const summary = JSON.stringify(acts).slice(0, 320);
        const info = insertMultiEx.run(
          ex.language === 'hi-Latn' ? 'Hinglish' : ex.language,
          ex.utterance,
          norm,
          summary,
          tags
        );
        if (info.changes > 0) {
          insertMultiExFts.run(
            Number(info.lastInsertRowid),
            ex.language === 'hi-Latn' ? 'Hinglish' : ex.language,
            norm,
            summary,
            tags
          );
        }
      }
    })();
  }

  knowledgeDb
    .prepare(
      `INSERT OR REPLACE INTO kb_metadata (key, value) VALUES ('version', '2.0.0'), ('segmentation_first', 'true')`
    )
    .run();
}

function hydrateInMemoryCaches(): void {
  intentDefCache.clear();
  lexiconExactCache.clear();
  frequentLexiconCache.length = 0;
  numberWordCache.clear();
  correctionPatternCache.length = 0;
  ambiguityRuleCache.length = 0;

  const intents = knowledgeDb
    .prepare(`SELECT * FROM intent_definitions`)
    .all() as IntentDefinitionRow[];
  for (const row of intents) {
    intentDefCache.set(row.intent_name, row);
  }

  const lexRows = knowledgeDb
    .prepare(
      `SELECT * FROM vocabulary_lexicon ORDER BY frequency_weight DESC, id ASC`
    )
    .all() as LexiconEntryRow[];
  for (const row of lexRows) {
    if (row.frequency_weight >= 8) {
      frequentLexiconCache.push(row);
    }
    const bucket = lexiconExactCache.get(row.normalized_term) || [];
    bucket.push(row);
    lexiconExactCache.set(row.normalized_term, bucket);
  }

  const numRows = knowledgeDb
    .prepare(`SELECT language, normalized_word, numeric_value FROM number_words`)
    .all() as Array<{ language: string; normalized_word: string; numeric_value: number }>;
  for (const n of numRows) {
    numberWordCache.set(n.normalized_word, {
      value: n.numeric_value,
      language: n.language,
    });
  }

  const corrRows = knowledgeDb
    .prepare(`SELECT * FROM correction_patterns`)
    .all() as CorrectionPatternRow[];
  correctionPatternCache.push(...corrRows);

  const ambRows = knowledgeDb
    .prepare(`SELECT * FROM ambiguity_rules`)
    .all() as AmbiguityRuleRow[];
  ambiguityRuleCache.push(...ambRows);
}

export function initKnowledgeBase(): void {
  if (kbInitialized) return;

  knowledgeDb.exec(`
    CREATE TABLE IF NOT EXISTS intent_definitions (
      intent_name TEXT PRIMARY KEY,
      target_section TEXT NOT NULL,
      execution_policy TEXT NOT NULL,
      required_fields_json TEXT NOT NULL,
      description TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS vocabulary_lexicon (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      normalized_term TEXT NOT NULL,
      raw_term TEXT NOT NULL,
      language TEXT NOT NULL,
      entry_type TEXT NOT NULL,
      canonical_value TEXT NOT NULL,
      target_section TEXT NOT NULL,
      preferred_category TEXT NOT NULL DEFAULT '',
      frequency_weight INTEGER NOT NULL DEFAULT 5,
      UNIQUE(normalized_term, language, entry_type)
    );

    CREATE INDEX IF NOT EXISTS idx_lexicon_norm_lang
      ON vocabulary_lexicon(normalized_term, language);
    CREATE INDEX IF NOT EXISTS idx_lexicon_freq
      ON vocabulary_lexicon(frequency_weight DESC);

    CREATE VIRTUAL TABLE IF NOT EXISTS vocabulary_lexicon_fts USING fts5(
      lex_id UNINDEXED,
      normalized_term,
      raw_term,
      language,
      canonical_value,
      preferred_category
    );

    CREATE TABLE IF NOT EXISTS number_words (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      language TEXT NOT NULL,
      word TEXT NOT NULL,
      normalized_word TEXT NOT NULL,
      numeric_value INTEGER NOT NULL,
      UNIQUE(language, normalized_word)
    );
    CREATE INDEX IF NOT EXISTS idx_number_words_norm
      ON number_words(normalized_word);

    CREATE TABLE IF NOT EXISTS speech_examples (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      language TEXT NOT NULL,
      phrase TEXT NOT NULL UNIQUE,
      normalized_phrase TEXT NOT NULL,
      intent_summary TEXT NOT NULL,
      intent_tags TEXT NOT NULL DEFAULT '',
      is_mixed INTEGER NOT NULL DEFAULT 0
    );
    CREATE INDEX IF NOT EXISTS idx_speech_examples_lang
      ON speech_examples(language);

    CREATE VIRTUAL TABLE IF NOT EXISTS speech_examples_fts USING fts5(
      example_id UNINDEXED,
      language,
      normalized_phrase,
      intent_summary,
      intent_tags
    );

    CREATE TABLE IF NOT EXISTS correction_patterns (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      language TEXT NOT NULL,
      pattern TEXT NOT NULL UNIQUE,
      correction_type TEXT NOT NULL,
      description TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS ambiguity_rules (
      rule_key TEXT PRIMARY KEY,
      condition_summary TEXT NOT NULL,
      action_policy TEXT NOT NULL,
      example_prompt TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS multi_action_examples (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      utterance TEXT NOT NULL UNIQUE,
      normalized_utterance TEXT NOT NULL,
      language TEXT NOT NULL,
      expected_json TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS kb_metadata (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );
  `);

  // Self-heal pre-existing DB if Indic combining marks (\p{M}) were stripped during an earlier seed
  const brokenNumRow = knowledgeDb
    .prepare(`SELECT 1 AS hit FROM number_words WHERE word = 'नौ' AND normalized_word != 'नौ' LIMIT 1`)
    .get() as { hit: number } | undefined;
  if (brokenNumRow) {
    knowledgeDb.transaction(() => {
      knowledgeDb.exec(`
        DELETE FROM vocabulary_lexicon_fts;
        DELETE FROM vocabulary_lexicon;
        DELETE FROM number_words;
        DELETE FROM speech_examples_fts;
        DELETE FROM speech_examples;
      `);
    })();
  }

  seedKnowledgeBaseIfNeeded();
  hydrateInMemoryCaches();
  kbInitialized = true;
}

export function retrieveKnowledgeContext(
  rawText: string,
  language: AppLanguage
): RetrievedKnowledgeContext {
  initKnowledgeBase();

  const normalizedText = normalizeTextForLookup(rawText);
  const tokens = normalizedText.split(/\s+/).filter(Boolean);

  // 1) Exact normalized lexicon & number word lookup from memory cache
  const matchedLexMap = new Map<number, LexiconEntryRow>();
  const detectedNumberWords: Array<{ word: string; value: number; language: string }> = [];
  const replacedTokens: string[] = [];

  for (let i = 0; i < tokens.length; i++) {
    const tok = tokens[i];
    const cleanTok = tok.replace(/[.,!?;:]+$/g, '');

    // 2-gram lookup first (e.g. "yaad dilana", "bijli bill", "chai pani", "per kg")
    if (i + 1 < tokens.length) {
      const nextClean = tokens[i + 1].replace(/[.,!?;:]+$/g, '');
      const bigram = `${cleanTok} ${nextClean}`;
      const bigramHits = lexiconExactCache.get(bigram);
      if (bigramHits) {
        for (const h of bigramHits) matchedLexMap.set(h.id, h);
      }
    }

    const exactHits = lexiconExactCache.get(cleanTok);
    if (exactHits) {
      for (const h of exactHits) matchedLexMap.set(h.id, h);
    } else if (/[^\x00-\x7F]/.test(cleanTok) && cleanTok.length >= 2) {
      for (const entry of frequentLexiconCache) {
        if (
          entry.normalized_term.length >= 2 &&
          /[^\x00-\x7F]/.test(entry.normalized_term) &&
          cleanTok.startsWith(entry.normalized_term)
        ) {
          matchedLexMap.set(entry.id, entry);
        }
      }
    }

    const numHit = numberWordCache.get(cleanTok);
    if (numHit) {
      detectedNumberWords.push({
        word: cleanTok,
        value: numHit.value,
        language: numHit.language,
      });
      replacedTokens.push(String(numHit.value));
    } else {
      replacedTokens.push(tok);
    }
  }

  // 2) Indexed / FTS5 retrieval for close matches when available
  const ftsQuery = buildFtsQuery(normalizedText);
  if (ftsQuery) {
    try {
      const ftsLexRows = knowledgeDb
        .prepare(
          `SELECT v.*
           FROM vocabulary_lexicon_fts f
           JOIN vocabulary_lexicon v ON v.id = f.lex_id
           WHERE vocabulary_lexicon_fts MATCH ?
           ORDER BY (CASE WHEN v.language = ? THEN 0 ELSE 1 END), v.frequency_weight DESC
           LIMIT 12`
        )
        .all(ftsQuery, language) as LexiconEntryRow[];
      for (const r of ftsLexRows) {
        matchedLexMap.set(r.id, r);
      }
    } catch {
      // ignore malformed FTS query tokens
    }
  }

  // 3) Retrieve matching multilingual speech examples (language match + FTS5)
  const exampleMap = new Map<number, SpeechExampleRow>();
  if (ftsQuery) {
    try {
      const ftsEx = knowledgeDb
        .prepare(
          `SELECT s.*
           FROM speech_examples_fts f
           JOIN speech_examples s ON s.id = f.example_id
           WHERE speech_examples_fts MATCH ?
           ORDER BY (CASE WHEN s.language = ? THEN 0 ELSE 1 END), s.is_mixed DESC
           LIMIT 5`
        )
        .all(ftsQuery, language) as SpeechExampleRow[];
      for (const ex of ftsEx) {
        exampleMap.set(ex.id, ex);
      }
    } catch {
      // ignore FTS syntax edge case
    }
  }

  if (exampleMap.size < 3) {
    const langExamples = knowledgeDb
      .prepare(
        `SELECT * FROM speech_examples
         WHERE language = ? OR language IN ('Hinglish', 'English')
         ORDER BY (CASE WHEN language = ? THEN 0 ELSE 1 END), is_mixed DESC
         LIMIT 5`
      )
      .all(language, language) as SpeechExampleRow[];
    for (const ex of langExamples) {
      if (exampleMap.size >= 5) break;
      exampleMap.set(ex.id, ex);
    }
  }

  // 4) Correction patterns detection across all 6 languages
  const matchedCorrections: CorrectionPatternRow[] = [];
  for (const cp of correctionPatternCache) {
    const re = new RegExp(`(?:^|\\s)(?:${cp.pattern})(?:$|\\s|[.,!?])`, 'iu');
    if (re.test(normalizedText)) {
      matchedCorrections.push(cp);
    }
  }

  const matchedLexicon = [...matchedLexMap.values()].sort((a, b) => {
    const aLang = a.language === language ? 0 : 1;
    const bLang = b.language === language ? 0 : 1;
    if (aLang !== bLang) return aLang - bLang;
    return b.frequency_weight - a.frequency_weight;
  });

  // Infer preferred expense category & currency from matched lexicon
  let inferredCategory: string | null = null;
  let inferredCurrency: string | null = null;
  for (const lex of matchedLexicon) {
    if (!inferredCategory && lex.preferred_category && lex.entry_type !== 'currency_alias') {
      inferredCategory = lex.preferred_category;
    }
    if (!inferredCurrency && lex.entry_type === 'currency_alias') {
      inferredCurrency = lex.canonical_value;
    }
  }

  const relevantIntents = new Set<IntentDefinitionRow>();
  for (const lex of matchedLexicon) {
    const def = intentDefCache.get(lex.canonical_value);
    if (def) relevantIntents.add(def);
  }
  if (relevantIntents.size === 0) {
    for (const def of intentDefCache.values()) {
      relevantIntents.add(def);
    }
  }

  const multiExamples = getV2MultiActionExamples()
    .filter((ex) => {
      const exTokens = normalizeTextForLookup(ex.utterance).split(/\s+/);
      return tokens.some((t) => t.length >= 3 && exTokens.includes(t));
    })
    .slice(0, 3);

  return {
    normalizedText,
    numberNormalizedText: replacedTokens.join(' '),
    matchedLexicon: matchedLexicon.slice(0, 14),
    matchedExamples: [...exampleMap.values()],
    matchedMultiActionExamples: multiExamples.length > 0 ? multiExamples : getV2MultiActionExamples().slice(0, 2),
    matchedIntents: [...relevantIntents].slice(0, 19),
    matchedCorrections,
    ambiguityRules: ambiguityRuleCache,
    inferredCategory,
    inferredCurrency,
    hasCorrectionCue: matchedCorrections.length > 0,
    detectedNumberWords,
  };
}

export function getKnowledgeBaseStats(): {
  version: string;
  dbPath: string;
  intentCount: number;
  vocabularyCount: number;
  examplesCount: number;
  multiActionExamplesCount: number;
  numberWordsCount: number;
  correctionPatternsCount: number;
  ambiguityRulesCount: number;
  cachedFrequentTerms: number;
} {
  initKnowledgeBase();
  const countTable = (tbl: string) =>
    (knowledgeDb.prepare(`SELECT COUNT(*) AS count FROM ${tbl}`).get() as { count: number })
      ?.count || 0;

  return {
    version: '2.0.0',
    dbPath: KB_PATH,
    intentCount: countTable('intent_definitions'),
    vocabularyCount: countTable('vocabulary_lexicon'),
    examplesCount: countTable('speech_examples'),
    multiActionExamplesCount: countTable('multi_action_examples'),
    numberWordsCount: countTable('number_words'),
    correctionPatternsCount: countTable('correction_patterns'),
    ambiguityRulesCount: countTable('ambiguity_rules'),
    cachedFrequentTerms: frequentLexiconCache.length,
  };
}

export function lookupCanonicalGrocery(term: string): { item: string; category: string } | null {
  initKnowledgeBase();
  const norm = normalizeTextForLookup(term);
  if (!norm) return null;
  const hits = lexiconExactCache.get(norm);
  if (hits) {
    const groceryHit = hits.find(
      (h) => h.entry_type === 'grocery_alias' || h.target_section === 'grocery'
    );
    if (groceryHit) {
      return {
        item: groceryHit.canonical_value,
        category: groceryHit.preferred_category || 'Groceries',
      };
    }
  }
  return null;
}

export function lookupLexiconCategory(term: string): string | null {
  initKnowledgeBase();
  const norm = normalizeTextForLookup(term);
  if (!norm) return null;
  const hits = lexiconExactCache.get(norm);
  if (hits) {
    const withCat = hits.find((h) => Boolean(h.preferred_category));
    if (withCat) return withCat.preferred_category;
  }
  const tokens = norm.split(/\s+/);
  for (const tok of tokens) {
    const tokHits = lexiconExactCache.get(tok);
    if (tokHits) {
      const withCat = tokHits.find((h) => Boolean(h.preferred_category));
      if (withCat) return withCat.preferred_category;
    }
  }
  return null;
}
