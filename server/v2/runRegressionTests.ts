import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { SunioV2Action } from '../deterministicParser.ts';

const tempDbPath = path.join(os.tmpdir(), `sunio-v2-test-${Date.now()}-${Math.random().toString(16).slice(2)}.db`);
process.env.SUNIO_DB_PATH = tempDbPath;
// Force deterministic test isolation even if host shell has GEMINI_API_KEY set
const savedGeminiKey = process.env.GEMINI_API_KEY;
delete process.env.GEMINI_API_KEY;

async function main(): Promise<void> {
  try {
    const { initDatabase, db, listExpenses } = await import('../db.ts');
    const { initKnowledgeBase, retrieveKnowledgeContext } = await import('../knowledgeBase.ts');
    const { parseUtteranceV2Deterministically, resolveTimezoneContext } = await import('../deterministicParser.ts');
    const { processAssistantCommand, confirmReviewedDocumentActions } = await import('../actionEngine.ts');

    initDatabase();
    initKnowledgeBase();
    db.exec(`
      DELETE FROM action_idempotency;
      DELETE FROM recognized_intents;
      DELETE FROM calculation_entries;
      DELETE FROM activity_log;
      DELETE FROM expenses;
      DELETE FROM reminders;
      DELETE FROM groceries;
      DELETE FROM money_lent;
      DELETE FROM thoughts;
      DELETE FROM messages;
      DELETE FROM conversations;
    `);

    const tzCtx = resolveTimezoneContext({ profileTimezone: 'Asia/Kolkata' });
    const testsJsonPath = path.resolve(process.cwd(), 'server/v2/sunio_v2_regression_tests.json');
    const testCases = JSON.parse(fs.readFileSync(testsJsonPath, 'utf-8')) as Array<{
      test_id: string;
      utterance: string;
      expected_actions: Array<{
        intent: string;
        entities: Record<string, unknown>;
      }>;
    }>;

    // 1) Deterministic parser suite for all JSON regression tests (T001 - T021)
    let passedJson = 0;
    for (const tc of testCases) {
      const kb = retrieveKnowledgeContext(tc.utterance, 'Hinglish');
      const parsed = parseUtteranceV2Deterministically({
        rawText: tc.utterance,
        kb,
        defaultCurrency: 'INR',
        todayYmd: tzCtx.todayYmd,
        localTimeHm: tzCtx.localTimeHm,
        timezoneOffsetMinutes: tzCtx.timezoneOffsetMinutes,
        language: 'Hinglish',
      });
      if (!parsed) {
        throw new Error(`${tc.test_id} failed to parse deterministically: "${tc.utterance}"`);
      }
      assert.equal(
        parsed.v2Output.actions.length,
        tc.expected_actions.length,
        `${tc.test_id} action count mismatch for "${tc.utterance}": got ${parsed.v2Output.actions.length}`
      );

      for (let i = 0; i < tc.expected_actions.length; i++) {
        const exp = tc.expected_actions[i];
        const got: SunioV2Action = parsed.v2Output.actions[i];
        const gotEntities = got.entities as unknown as Record<string, unknown>;
        assert.equal(got.intent, exp.intent, `${tc.test_id}[${i}] intent mismatch`);
        for (const [k, v] of Object.entries(exp.entities)) {
          if (k === 'date' || k === 'time' || k === 'needed_on') continue;
          const gotVal = gotEntities[k];
          if (typeof v === 'string') {
            assert.equal(
              String(gotVal ?? '').toLowerCase(),
              v.toLowerCase(),
              `${tc.test_id}[${i}].${k} mismatch`
            );
          } else {
            assert.equal(gotVal ?? null, v, `${tc.test_id}[${i}].${k} mismatch`);
          }
        }
      }
      passedJson++;
    }

    // 2) Noisy ASR / Hinglish edge variants
    const noisyVariants = [
      {
        utterance: 'ek litre doodh tees rupay ka liya',
        item: 'milk',
        qty: 1,
        unit: 'litre',
        amountPaise: 3000,
        priceMode: 'total',
      },
      {
        utterance: 'aadha kilo aalu chalis rupaye ka',
        item: 'potato',
        qty: 0.5,
        unit: 'kg',
        amountPaise: 4000,
        priceMode: 'total',
      },
      {
        utterance: 'do packet bread bees rupaye har ek ka',
        item: 'bread',
        qty: 2,
        unit: 'packet',
        unitPricePaise: 2000,
        amountPaise: 4000,
        priceMode: 'unit',
      },
    ];
    for (const nv of noisyVariants) {
      const kb = retrieveKnowledgeContext(nv.utterance, 'Hinglish');
      const parsed = parseUtteranceV2Deterministically({
        rawText: nv.utterance,
        kb,
        defaultCurrency: 'INR',
        todayYmd: tzCtx.todayYmd,
        localTimeHm: tzCtx.localTimeHm,
        timezoneOffsetMinutes: tzCtx.timezoneOffsetMinutes,
        language: 'Hinglish',
      });
      assert.ok(parsed, `Noisy variant failed: ${nv.utterance}`);
      const act = parsed.v2Output.actions[0];
      assert.equal(act.intent, 'record_expense');
      assert.equal(act.entities.canonical_item, nv.item);
      assert.equal(act.entities.quantity, nv.qty);
      assert.equal(act.entities.unit, nv.unit);
      assert.equal(act.entities.amount_paise, nv.amountPaise);
      assert.equal(act.entities.price_mode, nv.priceMode);
      if ('unitPricePaise' in nv && nv.unitPricePaise) {
        assert.equal(act.entities.unit_price_paise, nv.unitPricePaise);
      }
    }

    // Ambiguous noisy variant: must ask clarification, never guess
    {
      const ambig = 'do chocolate pachas rupice ki li';
      const kb = retrieveKnowledgeContext(ambig, 'Hinglish');
      const parsed = parseUtteranceV2Deterministically({
        rawText: ambig,
        kb,
        defaultCurrency: 'INR',
        todayYmd: tzCtx.todayYmd,
        localTimeHm: tzCtx.localTimeHm,
        timezoneOffsetMinutes: tzCtx.timezoneOffsetMinutes,
        language: 'Hinglish',
      });
      assert.ok(parsed, 'Ambiguous noisy variant returned null');
      assert.equal(parsed.needsClarification, true);
      assert.equal(parsed.v2Output.actions[0].entities.price_mode, 'ambiguous');
      assert.equal(parsed.v2Output.actions[0].entities.amount_paise, null);
    }

    // 3) End-to-end strict confirmation-before-save + multi-turn follow-up + SQLite persistence
    const resA = await processAssistantCommand({
      text: 'Maine do milk liye, ek ka daam 30 rupaye tha.',
      source: 'text',
      timezone: tzCtx.timezone,
      timezoneOffsetMinutes: tzCtx.timezoneOffsetMinutes,
    });
    assert.equal(resA.reviewStatus, 'pending');
    assert.equal(resA.actions.length, 0);
    assert.equal(listExpenses().items.length, 0, 'Must NEVER save expense before Confirm!');
    assert.equal(resA.reviewItems?.[0].unitQuantity, 2);
    assert.equal(resA.reviewItems?.[0].unitPrice, 30);
    assert.equal(resA.reviewItems?.[0].amount, 60);
    assert.equal(resA.reviewItems?.[0].priceMode, 'unit');

    await confirmReviewedDocumentActions({
      messageId: resA.assistantMessageId,
      approvedItems: (resA.reviewItems || []).map((it) => ({ ...it, selected: true })),
      timezone: tzCtx.timezone,
      timezoneOffsetMinutes: tzCtx.timezoneOffsetMinutes,
    });
    let expensesAfterA = listExpenses().items;
    assert.equal(expensesAfterA.length, 1);
    assert.equal(expensesAfterA[0].item, 'Milk');
    assert.equal(expensesAfterA[0].quantity, 2);
    assert.equal(expensesAfterA[0].unit, 'packet');
    assert.equal(expensesAfterA[0].unit_price, 30);
    assert.equal(expensesAfterA[0].unit_price_paise, 3000);
    assert.equal(expensesAfterA[0].price_mode, 'unit');
    assert.equal(expensesAfterA[0].amount, 60);
    assert.equal(expensesAfterA[0].amount_paise, 6000);

    // Case B multi-turn follow-up ("Maine ek milk liya." -> "30 rupaye")
    const resB1 = await processAssistantCommand({
      text: 'Maine ek milk liya.',
      source: 'text',
      timezone: tzCtx.timezone,
      timezoneOffsetMinutes: tzCtx.timezoneOffsetMinutes,
    });
    assert.equal(resB1.needsClarification, true);
    assert.equal(resB1.reviewItems?.[0].amount, null);
    assert.equal(resB1.reviewItems?.[0].priceMode, 'missing');
    assert.equal(listExpenses().items.length, 1, 'Case B turn 1 must not insert row');

    const resB2 = await processAssistantCommand({
      text: '30 rupaye',
      source: 'text',
      conversationId: resB1.conversationId,
      timezone: tzCtx.timezone,
      timezoneOffsetMinutes: tzCtx.timezoneOffsetMinutes,
    });
    assert.equal(resB2.needsClarification, false);
    assert.equal(resB2.reviewItems?.[0].label, 'Milk');
    assert.equal(resB2.reviewItems?.[0].unitQuantity, 1);
    assert.equal(resB2.reviewItems?.[0].amount, 30);
    assert.equal(resB2.reviewItems?.[0].priceMode, 'total');

    // Case D multi-turn follow-up ("Do chocolate 50 rupaye ki li." -> "each" vs "total")
    const resD1 = await processAssistantCommand({
      text: 'Do chocolate 50 rupaye ki li.',
      source: 'text',
      timezone: tzCtx.timezone,
      timezoneOffsetMinutes: tzCtx.timezoneOffsetMinutes,
    });
    assert.equal(resD1.needsClarification, true);
    assert.equal(resD1.reviewItems?.[0].priceMode, 'ambiguous');
    assert.equal(resD1.reviewItems?.[0].candidateAmount, 50);
    assert.equal(resD1.reviewItems?.[0].amount, null);

    const resDTotal = await processAssistantCommand({
      text: 'total',
      source: 'text',
      conversationId: resD1.conversationId,
      timezone: tzCtx.timezone,
      timezoneOffsetMinutes: tzCtx.timezoneOffsetMinutes,
    });
    assert.equal(resDTotal.needsClarification, false);
    assert.equal(resDTotal.reviewItems?.[0].amount, 50);
    assert.equal(resDTotal.reviewItems?.[0].priceMode, 'total');

    const resD2 = await processAssistantCommand({
      text: 'Do chocolate 50 rupaye ki li.',
      source: 'text',
      timezone: tzCtx.timezone,
      timezoneOffsetMinutes: tzCtx.timezoneOffsetMinutes,
    });
    const resDEach = await processAssistantCommand({
      text: 'each',
      source: 'text',
      conversationId: resD2.conversationId,
      timezone: tzCtx.timezone,
      timezoneOffsetMinutes: tzCtx.timezoneOffsetMinutes,
    });
    assert.equal(resDEach.needsClarification, false);
    assert.equal(resDEach.reviewItems?.[0].unitPrice, 50);
    assert.equal(resDEach.reviewItems?.[0].amount, 100);
    assert.equal(resDEach.reviewItems?.[0].priceMode, 'unit');

    await confirmReviewedDocumentActions({
      messageId: resDEach.assistantMessageId,
      approvedItems: (resDEach.reviewItems || []).map((it) => ({ ...it, selected: true })),
      timezone: tzCtx.timezone,
      timezoneOffsetMinutes: tzCtx.timezoneOffsetMinutes,
    });
    const latestExpenses = listExpenses().items;
    assert.equal(latestExpenses[0].item, 'Chocolate');
    assert.equal(latestExpenses[0].quantity, 2);
    assert.equal(latestExpenses[0].unit_price, 50);
    assert.equal(latestExpenses[0].amount, 100);
    assert.equal(latestExpenses[0].price_mode, 'unit');

    db.close();
    console.log(`PASS: ${passedJson} JSON regression tests, ${noisyVariants.length + 1} noisy ASR tests, and full E2E confirmation/clarification tests passed.`);
  } finally {
    if (savedGeminiKey !== undefined) {
      process.env.GEMINI_API_KEY = savedGeminiKey;
    }
    for (const suffix of ['', '-wal', '-shm']) {
      try {
        fs.unlinkSync(`${tempDbPath}${suffix}`);
      } catch {
        // Ignore missing temp files
      }
    }
  }
}

void main().catch((err) => {
  console.error('Regression test suite failed:', err);
  process.exit(1);
});
