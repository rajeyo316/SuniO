import { db, getProfile } from './db.ts';
import type { ActionSource, AppLanguage, LearningMemoryEntry } from '../src/types.ts';

interface CachedMemoryBucket {
  entries: LearningMemoryEntry[];
  loadedAt: number;
}

const CACHE_TTL_MS = 15_000;
const memoryCacheByUser = new Map<string, CachedMemoryBucket>();

const STOPWORDS = new Set([
  'a', 'an', 'and', 'are', 'at', 'by', 'for', 'from', 'hai', 'hain', 'ho', 'hua', 'hue',
  'i', 'in', 'is', 'it', 'ka', 'ke', 'ki', 'ko', 'me', 'mein', 'my', 'of', 'on', 'or',
  'pe', 'par', 'se', 'tha', 'the', 'thi', 'to', 'with', 'aur', 'ek', 'kal', 'aaj',
]);

export function resolveActiveUserKey(explicitUserKey?: string | null): string {
  if (explicitUserKey && explicitUserKey.trim()) {
    return explicitUserKey
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9_-]/g, '_')
      .slice(0, 64) || 'default';
  }
  const profileName = (getProfile().name || '').trim().toLowerCase();
  if (!profileName) return 'default';
  return profileName.replace(/[^a-z0-9_-]/g, '_').slice(0, 64) || 'default';
}

export function normalizeMemoryPhrase(raw: string): string {
  return raw
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .replace(/\b\d+(?:\.\d+)?\b/g, '#')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 180);
}

function tokenizeMemoryText(raw: string): string[] {
  return raw
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .split(/\s+/)
    .map((t) => t.trim())
    .filter((t) => t.length >= 2 && !STOPWORDS.has(t));
}

export function invalidateLearningMemoryCache(userKey?: string): void {
  if (userKey) {
    memoryCacheByUser.delete(userKey);
  } else {
    memoryCacheByUser.clear();
  }
}

function loadUserMemoryEntries(userKey: string): LearningMemoryEntry[] {
  const cached = memoryCacheByUser.get(userKey);
  const now = Date.now();
  if (cached && now - cached.loadedAt < CACHE_TTL_MS) {
    return cached.entries;
  }

  const rows = db
    .prepare(
      `SELECT id, user_key, original_phrase, normalized_phrase, normalized_meaning,
              detected_intent, extracted_entities_json, user_shorthand, language_preference,
              confirmed_action, target_section, category, is_user_correction, is_confirmed,
              confidence_score, usage_count, last_used_at, created_at, updated_at
       FROM learning_memory
       WHERE user_key = ? AND is_confirmed = 1
       ORDER BY is_user_correction DESC, confidence_score DESC, usage_count DESC, updated_at DESC
       LIMIT 200`
    )
    .all(userKey) as Array<{
    id: number;
    user_key: string;
    original_phrase: string;
    normalized_phrase: string;
    normalized_meaning: string;
    detected_intent: string;
    extracted_entities_json: string;
    user_shorthand: string;
    language_preference: AppLanguage;
    confirmed_action: string;
    target_section: string;
    category: string;
    is_user_correction: number;
    is_confirmed: number;
    confidence_score: number;
    usage_count: number;
    last_used_at: string;
    created_at: string;
    updated_at: string;
  }>;

  const entries: LearningMemoryEntry[] = rows.map((r) => {
    let parsedEntities: Record<string, unknown> = {};
    try {
      parsedEntities = JSON.parse(r.extracted_entities_json || '{}') as Record<string, unknown>;
    } catch {
      parsedEntities = {};
    }
    return {
      id: r.id,
      user_key: r.user_key,
      original_phrase: r.original_phrase,
      normalized_phrase: r.normalized_phrase,
      normalized_meaning: r.normalized_meaning,
      detected_intent: r.detected_intent,
      extracted_entities: parsedEntities,
      user_shorthand: r.user_shorthand,
      language_preference: r.language_preference,
      confirmed_action: r.confirmed_action,
      target_section: r.target_section,
      category: r.category,
      is_user_correction: Boolean(r.is_user_correction),
      is_confirmed: Boolean(r.is_confirmed),
      confidence_score: r.confidence_score,
      usage_count: r.usage_count,
      last_used_at: r.last_used_at,
      created_at: r.created_at,
      updated_at: r.updated_at,
    };
  });

  memoryCacheByUser.set(userKey, { entries, loadedAt: now });
  return entries;
}

export function retrieveRelevantLearningMemory(params: {
  queryText: string;
  userKey?: string | null;
  limit?: number;
}): LearningMemoryEntry[] {
  const userKey = resolveActiveUserKey(params.userKey);
  const queryText = params.queryText.trim();
  if (!queryText) return [];

  const entries = loadUserMemoryEntries(userKey);
  if (entries.length === 0) return [];

  const normQuery = normalizeMemoryPhrase(queryText);
  const queryTokens = new Set(tokenizeMemoryText(queryText));
  const limit = Math.min(12, Math.max(1, params.limit ?? 6));

  const scored: Array<{ entry: LearningMemoryEntry; score: number }> = [];

  for (const entry of entries) {
    let score = 0;

    if (normQuery && entry.normalized_phrase === normQuery) {
      score += 6.0;
    } else if (
      normQuery &&
      entry.normalized_phrase.length >= 4 &&
      (normQuery.includes(entry.normalized_phrase) || entry.normalized_phrase.includes(normQuery))
    ) {
      score += 3.2;
    }

    const shorthand = entry.user_shorthand.trim().toLowerCase();
    if (shorthand && shorthand.length >= 2) {
      if (queryText.toLowerCase().includes(shorthand)) {
        score += 4.5;
      }
    }

    const entryTokens = tokenizeMemoryText(
      `${entry.original_phrase} ${entry.normalized_meaning} ${entry.user_shorthand}`
    );
    if (queryTokens.size > 0 && entryTokens.length > 0) {
      let overlap = 0;
      for (const tok of entryTokens) {
        if (queryTokens.has(tok)) overlap += 1;
      }
      if (overlap > 0) {
        score += (overlap / Math.max(queryTokens.size, entryTokens.length)) * 3.5;
      }
    }

    if (score > 0.35) {
      if (entry.is_user_correction) score += 1.25;
      score += Math.min(1.0, entry.confidence_score);
      score += Math.min(1.0, Math.log1p(entry.usage_count) * 0.3);
      scored.push({ entry, score });
    }
  }

  scored.sort((a, b) => b.score - a.score);
  return scored.slice(0, limit).map((s) => s.entry);
}

export function bumpLearningMemoryUsage(ids: number[], userKey?: string | null): void {
  if (ids.length === 0) return;
  const resolvedKey = resolveActiveUserKey(userKey);
  const now = new Date().toISOString();
  const stmt = db.prepare(
    `UPDATE learning_memory
     SET usage_count = usage_count + 1, last_used_at = ?, updated_at = ?
     WHERE id = ? AND user_key = ?`
  );
  const tx = db.transaction(() => {
    for (const id of ids) {
      stmt.run(now, now, id, resolvedKey);
    }
  });
  tx();
  invalidateLearningMemoryCache(resolvedKey);
}

export function recordConfirmedLearningMemory(params: {
  userKey?: string | null;
  originalPhrase: string;
  normalizedMeaning: string;
  detectedIntent: string;
  extractedEntities: Record<string, unknown>;
  userShorthand?: string;
  languagePreference: AppLanguage;
  confirmedAction: string;
  targetSection: string;
  category?: string;
  confidenceScore: number;
  isUserCorrection?: boolean;
  isConfirmed: boolean;
}): void {
  // Never learn uncertain or unconfirmed guesses as facts
  if (!params.isConfirmed || params.confidenceScore < 0.85) return;
  const original = params.originalPhrase.trim();
  const normalized = normalizeMemoryPhrase(original);
  if (!original || !normalized || normalized.length < 2) return;
  if (params.detectedIntent === 'unknown_or_clarify' || params.detectedIntent === 'general_chat') {
    return;
  }

  const userKey = resolveActiveUserKey(params.userKey);
  const now = new Date().toISOString();
  const shorthand = (params.userShorthand || '').trim().toLowerCase().slice(0, 80);
  const category = (params.category || '').trim();
  const isCorrectionInt = params.isUserCorrection ? 1 : 0;

  const existingSame = db
    .prepare(
      `SELECT id, is_user_correction, confidence_score, usage_count
       FROM learning_memory
       WHERE user_key = ? AND normalized_phrase = ? AND target_section = ? AND detected_intent = ?`
    )
    .get(userKey, normalized, params.targetSection, params.detectedIntent) as
    | { id: number; is_user_correction: number; confidence_score: number; usage_count: number }
    | undefined;

  if (existingSame) {
    // Do not overwrite confirmed correction preferences with lower-weight or non-correction inference
    const keepCorrectionFlag = existingSame.is_user_correction || isCorrectionInt;
    const nextConfidence = Math.max(existingSame.confidence_score, params.confidenceScore);
    const shouldUpdateMeaning = Boolean(isCorrectionInt || !existingSame.is_user_correction);

    db.prepare(
      `UPDATE learning_memory
       SET normalized_meaning = CASE WHEN ? = 1 THEN ? ELSE normalized_meaning END,
           extracted_entities_json = CASE WHEN ? = 1 THEN ? ELSE extracted_entities_json END,
           user_shorthand = CASE WHEN ? != '' THEN ? ELSE user_shorthand END,
           language_preference = ?,
           confirmed_action = ?,
           category = CASE WHEN ? != '' THEN ? ELSE category END,
           is_user_correction = ?,
           confidence_score = ?,
           usage_count = usage_count + 1,
           last_used_at = ?,
           updated_at = ?
       WHERE id = ?`
    ).run(
      shouldUpdateMeaning ? 1 : 0,
      params.normalizedMeaning,
      shouldUpdateMeaning ? 1 : 0,
      JSON.stringify(params.extractedEntities),
      shorthand,
      shorthand,
      params.languagePreference,
      params.confirmedAction,
      category,
      category,
      keepCorrectionFlag,
      nextConfidence,
      now,
      now,
      existingSame.id
    );
  } else {
    // If user explicitly corrected how this phrase maps, supersede conflicting lower-priority auto entries for same phrase
    if (isCorrectionInt) {
      db.prepare(
        `DELETE FROM learning_memory
         WHERE user_key = ? AND normalized_phrase = ? AND is_user_correction = 0
           AND (target_section != ? OR detected_intent != ?)`
      ).run(userKey, normalized, params.targetSection, params.detectedIntent);
    }

    db.prepare(
      `INSERT INTO learning_memory (
         user_key, original_phrase, normalized_phrase, normalized_meaning,
         detected_intent, extracted_entities_json, user_shorthand, language_preference,
         confirmed_action, target_section, category, is_user_correction, is_confirmed,
         confidence_score, usage_count, last_used_at, created_at, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, 1, ?, ?, ?)`
    ).run(
      userKey,
      original.slice(0, 240),
      normalized,
      params.normalizedMeaning.slice(0, 240),
      params.detectedIntent,
      JSON.stringify(params.extractedEntities),
      shorthand,
      params.languagePreference,
      params.confirmedAction.slice(0, 180),
      params.targetSection,
      category,
      isCorrectionInt,
      params.confidenceScore,
      now,
      now,
      now
    );
  }

  invalidateLearningMemoryCache(userKey);
}

export function recordCorrectionLearningMemory(params: {
  userKey?: string | null;
  originalPhrase: string;
  correctedSummary: string;
  targetSection: string;
  detectedIntent?: string;
  extractedEntities?: Record<string, unknown>;
  userShorthand?: string;
  category?: string;
  languagePreference?: AppLanguage;
}): void {
  const languagePreference = params.languagePreference || getProfile().language || 'English';
  recordConfirmedLearningMemory({
    userKey: params.userKey,
    originalPhrase: params.originalPhrase,
    normalizedMeaning: params.correctedSummary,
    detectedIntent: params.detectedIntent || `${params.targetSection}_correction`,
    extractedEntities: params.extractedEntities || {},
    userShorthand: params.userShorthand,
    languagePreference,
    confirmedAction: params.correctedSummary,
    targetSection: params.targetSection,
    category: params.category,
    confidenceScore: 0.98,
    isUserCorrection: true,
    isConfirmed: true,
  });
}

export function listLearningMemory(userKey?: string | null): LearningMemoryEntry[] {
  const resolvedKey = resolveActiveUserKey(userKey);
  return loadUserMemoryEntries(resolvedKey);
}

export function deleteLearningMemoryEntry(id: number, userKey?: string | null): boolean {
  const resolvedKey = resolveActiveUserKey(userKey);
  const info = db
    .prepare(`DELETE FROM learning_memory WHERE id = ? AND user_key = ?`)
    .run(id, resolvedKey);
  invalidateLearningMemoryCache(resolvedKey);
  return info.changes > 0;
}

export function clearLearningMemoryForUser(userKey?: string | null): number {
  const resolvedKey = resolveActiveUserKey(userKey);
  const info = db
    .prepare(`DELETE FROM learning_memory WHERE user_key = ?`)
    .run(resolvedKey);
  invalidateLearningMemoryCache(resolvedKey);
  return info.changes;
}

export function logIntelligencePipelineRun(params: {
  turnId: string;
  userKey?: string | null;
  source: ActionSource;
  transcript: string;
  detectedIntents: unknown[];
  extractedEntities: unknown[];
  validationErrors: string[];
  executionResults: unknown[];
  memoryHitsCount: number;
  modelUsed: string;
  latencyMs: number;
}): void {
  const resolvedKey = resolveActiveUserKey(params.userKey);
  const now = new Date().toISOString();
  try {
    db.prepare(
      `INSERT INTO intelligence_logs (
         turn_id, user_key, source, transcript, detected_intents_json,
         extracted_entities_json, validation_errors_json, execution_results_json,
         memory_hits_count, model_used, latency_ms, created_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      params.turnId,
      resolvedKey,
      params.source,
      params.transcript.slice(0, 1000),
      JSON.stringify(params.detectedIntents),
      JSON.stringify(params.extractedEntities),
      JSON.stringify(params.validationErrors),
      JSON.stringify(params.executionResults),
      params.memoryHitsCount,
      params.modelUsed,
      Math.max(0, Math.round(params.latencyMs)),
      now
    );
  } catch (err) {
    console.warn('[SuniO Intelligence Log] Failed to store pipeline log:', err);
  }
}
