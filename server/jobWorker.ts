import crypto from 'crypto';
import {
  createBackgroundJob,
  db,
  getBackgroundJob,
  getBackgroundJobByIdempotencyKey,
  getProfile,
  listIncompleteBackgroundJobs,
  updateBackgroundJob,
} from './db.ts';
import { processAssistantCommand } from './actionEngine.ts';
import {
  deleteJobAttachmentsOnDisk,
  inspectFileBuffer,
  readJobAttachmentBuffer,
  sanitizeUserFacingText,
  validateUploadedMultipartFiles,
  writeJobAttachmentToDisk,
  type ValidatedAttachment,
} from './documentSecurity.ts';
import { resolveTimezoneContext } from './deterministicParser.ts';
import { resolveActiveUserKey } from './learningMemory.ts';
import { broadcastEventToClients } from './liveTalk.ts';
import { notifyBackgroundJobOutcome } from './notifications.ts';
import { isServerlessRuntime } from './runtimeEnv.ts';
import type {
  ActionSource,
  AppLanguage,
  BackgroundJobFileMeta,
  BackgroundJobRecord,
} from '../src/types.ts';

let workerRunning = false;
let workerPendingKick = false;
const inMemoryJobAttachments = new Map<string, ValidatedAttachment[]>();

function broadcastJobUpdate(job: BackgroundJobRecord | null): void {
  if (!job) return;
  broadcastEventToClients({
    type: 'job_update',
    job,
  });
}

function scheduleWorkerTick(): void {
  if (isServerlessRuntime()) {
    return;
  }
  if (workerRunning) {
    workerPendingKick = true;
    return;
  }
  setImmediate(() => {
    void drainJobQueue();
  });
}

export async function processBackgroundJobNow(
  jobId: string,
  prevalidatedAttachments?: ValidatedAttachment[]
): Promise<BackgroundJobRecord | null> {
  await runSingleBackgroundJob(jobId, prevalidatedAttachments);
  return getBackgroundJob(jobId);
}

async function runSingleBackgroundJob(
  jobId: string,
  prevalidatedAttachments?: ValidatedAttachment[]
): Promise<void> {
  const initialJob = getBackgroundJob(jobId);
  if (!initialJob) return;
  if (initialJob.status === 'completed' || initialJob.status === 'failed') {
    inMemoryJobAttachments.delete(jobId);
    return;
  }

  const startedIso = initialJob.started_at || new Date().toISOString();
  const readingJob = updateBackgroundJob(jobId, {
    status: 'reading',
    stageLabel: 'Reading file bytes and pages…',
    progress: 24,
    startedAt: startedIso,
    error: null,
  });
  broadcastJobUpdate(readingJob);

  try {
    // Reconcile if already finished in idempotency store (e.g. crash right after processAssistantCommand)
    const idemResponseRow = db
      .prepare(`SELECT response_json FROM idempotency_keys WHERE key = ?`)
      .get(`job:${jobId}`) as { response_json: string } | undefined;

    if (idemResponseRow?.response_json) {
      const parsed = JSON.parse(idemResponseRow.response_json) as {
        conversationId: number;
        assistantMessageId: number;
        replyText: string;
        documentStatus?: 'completed' | 'needs_review' | 'failed' | 'discarded';
        reviewItems?: unknown[];
      };
      const isDocFailed = parsed.documentStatus === 'failed';
      const finished = updateBackgroundJob(jobId, {
        status: isDocFailed ? 'failed' : 'completed',
        stageLabel: isDocFailed
          ? 'Could not read document clearly'
          : (parsed.reviewItems?.length || 0) > 0
          ? `Ready for Confirm & Save (${parsed.reviewItems?.length} item${parsed.reviewItems?.length === 1 ? '' : 's'})`
          : 'Document analysis completed',
        progress: 100,
        conversationId: parsed.conversationId,
        assistantMessageId: parsed.assistantMessageId,
        resultSummary: parsed.replyText,
        documentStatus: parsed.documentStatus ?? 'completed',
        pendingCount: parsed.reviewItems?.length || 0,
        error: isDocFailed ? parsed.replyText : null,
        completedAt: new Date().toISOString(),
      });
      broadcastJobUpdate(finished);
      deleteJobAttachmentsOnDisk(jobId);
      return;
    }

    const cachedInMemory =
      prevalidatedAttachments && prevalidatedAttachments.length > 0
        ? prevalidatedAttachments
        : inMemoryJobAttachments.get(jobId);

    const validatedAttachments: ValidatedAttachment[] =
      cachedInMemory && cachedInMemory.length > 0 ? cachedInMemory : [];

    if (validatedAttachments.length === 0) {
      for (const meta of initialJob.files) {
        if (!meta.diskPath) {
          throw new Error(`Uploaded file "${meta.name}" is no longer available on disk.`);
        }
        const buf = readJobAttachmentBuffer(meta.diskPath);
        if (!buf) {
          throw new Error(`Uploaded file "${meta.name}" could not be read from disk.`);
        }
        validatedAttachments.push(
          inspectFileBuffer({
            rawName: meta.name,
            declaredMime: meta.mimeType,
            buf,
          })
        );
      }
    }

    if (validatedAttachments.length === 0) {
      throw new Error('No uploaded files were found for this background job.');
    }

    const result = await processAssistantCommand({
      text: initialJob.prompt_text || undefined,
      validatedAttachmentsOverride: validatedAttachments,
      existingConversationId: initialJob.conversation_id,
      existingUserMessageId: initialJob.user_message_id,
      source: initialJob.source,
      language: initialJob.language,
      timezone: initialJob.timezone,
      timezoneOffsetMinutes: initialJob.timezone_offset_minutes,
      idempotencyKey: `job:${jobId}`,
      onStageChange: ({ status, label, progress }) => {
        const updated = updateBackgroundJob(jobId, {
          status,
          stageLabel: label,
          progress,
        });
        broadcastJobUpdate(updated);
      },
    });

    const isDocFailed = result.documentStatus === 'failed';
    const pendingCount = result.reviewItems?.length ?? 0;
    const finalStatus: 'completed' | 'failed' = isDocFailed ? 'failed' : 'completed';
    const fileListLabel = initialJob.files.map((f) => f.name).join(', ') || 'Document';
    const stageLabel = isDocFailed
      ? 'Document could not be read reliably'
      : pendingCount > 0
      ? `Ready to review ${pendingCount} extracted item${pendingCount === 1 ? '' : 's'}`
      : 'Document analysis completed';

    const completedJob = updateBackgroundJob(jobId, {
      status: finalStatus,
      stageLabel,
      progress: 100,
      conversationId: result.conversationId,
      userMessageId: result.userMessageId,
      assistantMessageId: result.assistantMessageId,
      resultSummary: result.replyText,
      documentStatus: result.documentStatus ?? 'completed',
      pendingCount,
      error: isDocFailed ? result.replyText : null,
      completedAt: new Date().toISOString(),
    });
    broadcastJobUpdate(completedJob);

    const notifTitle = isDocFailed
      ? `Could not analyze ${fileListLabel}`
      : pendingCount > 0
      ? `Document ready for review: ${fileListLabel}`
      : `Finished analyzing ${fileListLabel}`;
    const notifBody = isDocFailed
      ? result.replyText
      : pendingCount > 0
      ? `${pendingCount} item${pendingCount === 1 ? '' : 's'} extracted — open to Confirm & Save.`
      : result.replyText;

    await notifyBackgroundJobOutcome({
      jobId,
      status: finalStatus,
      title: notifTitle,
      body: notifBody,
      conversationId: result.conversationId,
    });
    broadcastEventToClients({ type: 'inbox_update' });
  } catch (err: unknown) {
    const rawMsg = err instanceof Error ? err.message : 'Document analysis failed.';
    const safeMsg = sanitizeUserFacingText(rawMsg) || 'Document analysis failed.';
    const currentJob = getBackgroundJob(jobId);
    let assistantMessageId = currentJob?.assistant_message_id ?? null;

    if (!assistantMessageId && currentJob?.conversation_id) {
      const now = new Date().toISOString();
      const info = db
        .prepare(
          `INSERT INTO messages (
             conversation_id, role, source, raw_text, transcript_language,
             needs_clarification, clarification_question, actions_json,
             trace_steps_json, reasoning, thinking_ms, review_items_json,
             document_status, created_at
           ) VALUES (?, 'assistant', ?, ?, ?, 0, NULL, '[]', ?, ?, 0, '[]', 'failed', ?)`
        )
        .run(
          currentJob.conversation_id,
          currentJob.source,
          safeMsg,
          currentJob.language,
          JSON.stringify([
            { content: 'Document analysis could not complete cleanly', status: 'completed' },
          ]),
          safeMsg,
          now
        );
      assistantMessageId = Number(info.lastInsertRowid);
    }

    const failedJob = updateBackgroundJob(jobId, {
      status: 'failed',
      stageLabel: 'Document analysis failed',
      progress: 100,
      assistantMessageId,
      resultSummary: safeMsg,
      documentStatus: 'failed',
      pendingCount: 0,
      error: safeMsg,
      completedAt: new Date().toISOString(),
    });
    broadcastJobUpdate(failedJob);

    const fileListLabel = initialJob.files.map((f) => f.name).join(', ') || 'Document';
    await notifyBackgroundJobOutcome({
      jobId,
      status: 'failed',
      title: `Analysis failed: ${fileListLabel}`,
      body: safeMsg,
      conversationId: failedJob?.conversation_id ?? initialJob.conversation_id,
    });
    broadcastEventToClients({ type: 'inbox_update' });
  } finally {
    inMemoryJobAttachments.delete(jobId);
    if (!isServerlessRuntime()) {
      deleteJobAttachmentsOnDisk(jobId);
    }
  }
}

async function drainJobQueue(): Promise<void> {
  if (workerRunning) {
    workerPendingKick = true;
    return;
  }
  workerRunning = true;
  try {
    do {
      workerPendingKick = false;
      const pending = listIncompleteBackgroundJobs();
      for (const job of pending) {
        await runSingleBackgroundJob(job.id);
      }
    } while (workerPendingKick);
  } catch (err) {
    console.error('[SuniO Background Worker] Queue loop error:', err);
  } finally {
    workerRunning = false;
  }
}

export function startBackgroundJobWorker(): void {
  if (isServerlessRuntime()) {
    return;
  }
  const incomplete = listIncompleteBackgroundJobs();
  for (const job of incomplete) {
    // Check if an assistant reply was already recorded in idempotency store before restart
    const idemHit = db
      .prepare(`SELECT response_json FROM idempotency_keys WHERE key = ?`)
      .get(`job:${job.id}`) as { response_json: string } | undefined;

    if (idemHit) {
      updateBackgroundJob(job.id, {
        status: 'queued',
        stageLabel: 'Reconciling completed job…',
      });
      continue;
    }

    const allFilesPresent =
      job.files.length > 0 &&
      job.files.every((f) => Boolean(f.diskPath && readJobAttachmentBuffer(f.diskPath)));

    if (allFilesPresent) {
      updateBackgroundJob(job.id, {
        status: 'queued',
        stageLabel: 'Resuming document analysis after restart…',
      });
    } else {
      const msg = 'Server restarted before file analysis completed. Please upload the file again.';
      const failed = updateBackgroundJob(job.id, {
        status: 'failed',
        stageLabel: 'Interrupted by server restart',
        progress: 100,
        documentStatus: 'failed',
        error: msg,
        resultSummary: msg,
        completedAt: new Date().toISOString(),
      });
      broadcastJobUpdate(failed);
      void notifyBackgroundJobOutcome({
        jobId: job.id,
        status: 'failed',
        title: `Analysis interrupted: ${job.files.map((f) => f.name).join(', ') || 'Document'}`,
        body: msg,
        conversationId: job.conversation_id,
      }).catch(() => {});
      deleteJobAttachmentsOnDisk(job.id);
    }
  }

  scheduleWorkerTick();
}

export function enqueueDocumentAnalysisJob(params: {
  files: Array<{ originalname?: string; mimetype?: string; buffer: Buffer }>;
  promptText?: string;
  source?: ActionSource;
  conversationId?: number | null;
  language?: AppLanguage;
  timezone?: string;
  timezoneOffsetMinutes?: number;
  idempotencyKey?: string;
}): {
  job: BackgroundJobRecord;
  idempotentHit: boolean;
  inMemoryAttachments?: ValidatedAttachment[];
} {
  const cleanIdempotencyKey =
    (typeof params.idempotencyKey === 'string' && params.idempotencyKey.trim()) ||
    crypto.randomUUID();
  const activeUserKey = resolveActiveUserKey();

  const existing = getBackgroundJobByIdempotencyKey(cleanIdempotencyKey, activeUserKey);
  if (existing) {
    return { job: existing, idempotentHit: true };
  }

  // Strictly validate raw file bytes ONCE BEFORE creating any DB rows or conversation turns
  const validatedFiles = validateUploadedMultipartFiles(params.files);
  const profile = getProfile();
  const activeLanguage = params.language || profile.language || 'English';
  const activeSource: ActionSource = params.source === 'voice' ? 'voice' : 'text';
  const tzCtx = resolveTimezoneContext({
    requestedTimezone: params.timezone,
    requestedOffsetMinutes: params.timezoneOffsetMinutes,
    profileTimezone: profile.timezone,
  });
  const promptText = (params.promptText || '').trim();
  const jobId = `job-${crypto.randomUUID()}`;
  const now = new Date().toISOString();
  const serverless = isServerlessRuntime();

  const inMemoryAttachments: ValidatedAttachment[] = validatedFiles.map(
    ({ buffer: _buf, ...rest }) => rest
  );

  // On persistent local Node server, persist bytes to confined disk storage for restart resilience;
  // on Vercel serverless, avoid redundant /tmp write+read roundtrips since execution completes in-request.
  const storedFilesMeta: BackgroundJobFileMeta[] = [];
  try {
    validatedFiles.forEach((file, idx) => {
      const diskPath = serverless
        ? ''
        : writeJobAttachmentToDisk(jobId, idx, file.name, file.buffer);
      storedFilesMeta.push({
        name: file.name,
        mimeType: file.mimeType,
        sizeBytes: file.sizeBytes,
        sha256: file.sha256,
        diskPath,
      });
    });

    if (!serverless) {
      inMemoryJobAttachments.set(jobId, inMemoryAttachments);
    }

    const job = db.transaction((): BackgroundJobRecord => {
      let conversationId =
        typeof params.conversationId === 'number' &&
        Number.isFinite(params.conversationId) &&
        params.conversationId > 0
          ? params.conversationId
          : null;

      if (conversationId) {
        const exists = db
          .prepare(`SELECT id FROM conversations WHERE id = ?`)
          .get(conversationId) as { id: number } | undefined;
        if (!exists) {
          conversationId = null;
        }
      }

      if (!conversationId) {
        const title = (promptText || validatedFiles[0]?.name || 'Document').slice(0, 40);
        const convInfo = db
          .prepare(
            `INSERT INTO conversations (title, language, created_at, updated_at) VALUES (?, ?, ?, ?)`
          )
          .run(title, activeLanguage, now, now);
        conversationId = Number(convInfo.lastInsertRowid);
      } else {
        db.prepare(`UPDATE conversations SET updated_at = ? WHERE id = ?`).run(now, conversationId);
      }

      const attachmentTag = `[Attached: ${validatedFiles.map((f) => f.name).join(', ')}]`;
      const userRawText = [promptText, attachmentTag].filter(Boolean).join('\n');
      const userMsgInfo = db
        .prepare(
          `INSERT INTO messages (conversation_id, role, source, raw_text, transcript_language, needs_clarification, clarification_question, actions_json, trace_steps_json, created_at)
           VALUES (?, 'user', ?, ?, ?, 0, NULL, '[]', '[]', ?)`
        )
        .run(conversationId, activeSource, userRawText, activeLanguage, now);
      const userMessageId = Number(userMsgInfo.lastInsertRowid);

      return createBackgroundJob({
        id: jobId,
        idempotencyKey: cleanIdempotencyKey,
        jobType: 'document_analysis',
        status: 'queued',
        stageLabel: `Queued ${validatedFiles.length} file${validatedFiles.length === 1 ? '' : 's'} for reading…`,
        progress: 12,
        userKey: activeUserKey,
        conversationId,
        userMessageId,
        source: activeSource,
        language: activeLanguage,
        timezone: tzCtx.timezone,
        timezoneOffsetMinutes: tzCtx.timezoneOffsetMinutes,
        promptText,
        files: storedFilesMeta,
      });
    })();

    broadcastJobUpdate(job);
    scheduleWorkerTick();
    return { job, idempotentHit: false, inMemoryAttachments };
  } catch (err) {
    inMemoryJobAttachments.delete(jobId);
    deleteJobAttachmentsOnDisk(jobId);
    throw err;
  }
}
