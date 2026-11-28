AREYO INTENT KNOWLEDGE BASE v1.0.0

Files:
- areyo_intent_knowledge.db: ready-to-use SQLite knowledge base.
- areyo_intent_knowledge.sql: portable SQL dump for importing into another database.

Contains:
- Intent definitions and execution policies.
- Natural utterance examples in English, Hindi, Hinglish (Roman Hindi), Bengali, Telugu and Kannada.
- Slang, spelling variants, category aliases, grocery item aliases and arithmetic operator terms.
- Number words (0-20) for supported languages.
- Correction patterns and ambiguity guardrails.
- Empty runtime tables for per-user vocabulary, conversation context and correction feedback.

IMPORTANT:
This is a linguistic/intent knowledge base, not a language model and not a speech recognizer. Pair it with streaming multilingual speech-to-text. For each finalized speech segment, normalize text, retrieve matching examples and lexicon entries, then pass the recent conversation context and retrieved entries to a structured intent parser. Validate its JSON output. Use deterministic code for arithmetic, dates, currency and database writes.

Performance recommendations:
1. Use exact normalized phrase/lexicon lookup first.
2. Use indexed/FTS retrieval for close matches.
3. Apply deterministic rules for obvious single-intent commands.
4. Call the LLM only when there are mixed intents, corrections or unresolved ambiguity.
5. Keep recent conversation context in memory/cache and persist it asynchronously.
6. Do not execute actions from interim ASR text; use it for live preview only. Execute finalized/validated segments once.
7. Never infer a user's private personal vocabulary from another user's records.

No sample expenses, reminders, grocery records, or fake user accounts are included.
