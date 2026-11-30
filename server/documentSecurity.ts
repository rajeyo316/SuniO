import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import zlib from 'zlib';
import { db } from './db.ts';
import { resolveUploadsRootDir } from './runtimeEnv.ts';
import type { AssistantAttachmentInput, ExecutedActionRecord } from '../src/types.ts';

const CONFIGURED_MAX_UPLOAD_MB = Math.max(
  1,
  Math.min(50, Number(process.env.SUNIO_MAX_UPLOAD_MB) || 10)
);
export const MAX_ATTACHMENT_BYTES = CONFIGURED_MAX_UPLOAD_MB * 1024 * 1024; // Configurable (default 10 MB per file)
export const MAX_ATTACHMENTS_PER_TURN = Math.max(
  1,
  Math.min(10, Math.round(Number(process.env.SUNIO_MAX_UPLOAD_FILES) || 5))
);
export const UPLOADS_ROOT_DIR = resolveUploadsRootDir();

const ALLOWED_EXT_TO_MIME: Record<string, string> = {
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.pdf': 'application/pdf',
};

const ALLOWED_MIMES = new Set(['image/jpeg', 'image/png', 'image/webp', 'application/pdf']);

export interface ValidatedAttachment {
  name: string;
  mimeType: 'image/jpeg' | 'image/png' | 'image/webp' | 'application/pdf';
  dataBase64: string;
  sizeBytes: number;
  sha256: string;
  extractedTextFallback?: string;
}

export interface DuplicateDocumentMatch {
  fileName: string;
  fileHash: string;
  status: string;
  createdAt: string;
  actions: ExecutedActionRecord[];
}

export function sanitizeFilename(rawName?: string): string {
  const base = path.basename((rawName || 'document').trim());
  const cleaned = base.replace(/[\x00-\x1f\x7f<>:"/\\|?*]+/g, '_').trim();
  return (cleaned || 'document').slice(0, 120);
}

export function sanitizeUserFacingText(raw: string): string {
  if (!raw) return '';
  return raw
    .replace(/\bSUNIO_INTENT_MODEL\b/gi, 'AI service configuration')
    .replace(/\bgemini-[a-z0-9._-]+\b/gi, 'the intelligence engine')
    .replace(/\bGemini\b/gi, 'Sunio AI')
    .replace(/\bCommitted to SQLite\b/gi, 'Saved')
    .replace(/\bfrom SQLite\b/gi, 'from saved records')
    .replace(/\bSQLite\b/gi, 'local storage');
}

function detectMagicMime(buf: Buffer): {
  mimeType: 'image/jpeg' | 'image/png' | 'image/webp' | 'application/pdf' | null;
  error?: string;
} {
  if (buf.length < 16) {
    return { mimeType: null, error: 'File appears empty or corrupted.' };
  }

  // PNG: 89 50 4E 47 0D 0A 1A 0A + IHDR chunk
  if (
    buf.length >= 24 &&
    buf[0] === 0x89 &&
    buf[1] === 0x50 &&
    buf[2] === 0x4e &&
    buf[3] === 0x47 &&
    buf[4] === 0x0d &&
    buf[5] === 0x0a &&
    buf[6] === 0x1a &&
    buf[7] === 0x0a
  ) {
    const ihdr = buf.subarray(12, 16).toString('ascii');
    if (ihdr !== 'IHDR' || buf.length < 32) {
      return { mimeType: null, error: 'This PNG image appears corrupted or incomplete.' };
    }
    return { mimeType: 'image/png' };
  }

  // JPEG: FF D8 FF
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    if (buf.length < 32) {
      return { mimeType: null, error: 'This JPEG image appears corrupted or incomplete.' };
    }
    return { mimeType: 'image/jpeg' };
  }

  // WEBP: RIFF....WEBP
  if (
    buf.length >= 20 &&
    buf.subarray(0, 4).toString('ascii') === 'RIFF' &&
    buf.subarray(8, 12).toString('ascii') === 'WEBP'
  ) {
    return { mimeType: 'image/webp' };
  }

  // PDF: %PDF- within first 1024 bytes
  const headerSlice = buf.subarray(0, Math.min(buf.length, 1024));
  const pdfHeaderIdx = headerSlice.indexOf('%PDF-');
  if (pdfHeaderIdx !== -1) {
    if (buf.length < 64) {
      return { mimeType: null, error: 'This PDF file appears corrupted or incomplete.' };
    }
    const pdfAscii = buf.toString('latin1');
    const hasPdfStructure =
      pdfAscii.includes('%%EOF') ||
      pdfAscii.includes('endobj') ||
      pdfAscii.includes('startxref') ||
      pdfAscii.includes('/Type');
    if (!hasPdfStructure) {
      return { mimeType: null, error: 'This PDF file appears corrupted and could not be read.' };
    }
    // Detect password-protected / encrypted PDFs (match dictionary reference /Encrypt N M R, inline /Encrypt <<, or /Filter /Standard)
    if (/\/Encrypt(?:\s+\d+\s+\d+\s+R|\s*<<)|\/Filter\s*\/Standard\b/.test(pdfAscii)) {
      return {
        mimeType: null,
        error:
          'This PDF is password-protected or encrypted. Please unlock it or upload an unencrypted copy or screenshot.',
      };
    }
    return { mimeType: 'application/pdf' };
  }

  return {
    mimeType: null,
    error: 'Unsupported or corrupted file format. Only JPG, JPEG, PNG, WEBP images and PDFs are allowed.',
  };
}

function decodePdfLiteralString(raw: string): string {
  return raw
    .replace(/\\n/g, '\n')
    .replace(/\\r/g, ' ')
    .replace(/\\t/g, ' ')
    .replace(/\\\(/g, '(')
    .replace(/\\\)/g, ')')
    .replace(/\\\\/g, '\\');
}

function decodePdfHexString(hexRaw: string): string {
  const clean = hexRaw.replace(/\s+/g, '');
  if (clean.length < 2 || !/^[0-9a-fA-F]+$/.test(clean)) return '';
  const padded = clean.length % 2 === 0 ? clean : `${clean}0`;
  const bytes = Buffer.from(padded, 'hex');
  if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
    // UTF-16BE
    let out = '';
    for (let i = 2; i + 1 < bytes.length; i += 2) {
      const code = (bytes[i] << 8) | bytes[i + 1];
      if (code >= 0x20 && code !== 0xfffd) {
        out += String.fromCharCode(code);
      } else if (code === 0x0a || code === 0x0d || code === 0x09) {
        out += ' ';
      }
    }
    return out;
  }
  return bytes.toString('latin1');
}

function extractTextOperatorsFromStream(chunk: string): string[] {
  const parts: string[] = [];
  const tjMatches = chunk.matchAll(/\(([^()\\]*(?:\\.[^()\\]*)*)\)\s*Tj/g);
  for (const m of tjMatches) {
    const val = decodePdfLiteralString(m[1]).trim();
    if (val && /[\p{L}\p{N}]/u.test(val)) parts.push(val);
  }
  const tjHexMatches = chunk.matchAll(/<([0-9a-fA-F\s]{2,4000})>\s*Tj/g);
  for (const m of tjHexMatches) {
    const val = decodePdfHexString(m[1]).trim();
    if (val && /[\p{L}\p{N}]/u.test(val)) parts.push(val);
  }
  const tjArrMatches = chunk.matchAll(/\[((?:[^[\]]|\n)*?)\]\s*TJ/g);
  for (const m of tjArrMatches) {
    const inner: string[] = [];
    for (const token of m[1].matchAll(/\(([^()\\]*(?:\\.[^()\\]*)*)\)|<([0-9a-fA-F\s]{2,4000})>/g)) {
      if (token[1] !== undefined) {
        inner.push(decodePdfLiteralString(token[1]));
      } else if (token[2] !== undefined) {
        inner.push(decodePdfHexString(token[2]));
      }
    }
    const joined = inner.join('').trim();
    if (joined && /[\p{L}\p{N}]/u.test(joined)) parts.push(joined);
  }
  return parts;
}

/**
 * Lightweight deterministic PDF text-stream extraction fallback.
 * Used as supplemental text context alongside native multimodal understanding, bounded against zip bombs.
 */
export function extractPdfTextFallback(buf: Buffer): string {
  try {
    // Gemini natively processes PDF pages (including scanned PDFs) via inlineData.
    // Keep text fallback extraction fast and strictly bounded so large/scanned PDFs never stall the event loop.
    const collected: string[] = [];
    const scanSlice = buf.length > 512 * 1024 ? buf.subarray(0, 512 * 1024) : buf;
    const rawLatin = scanSlice.toString('latin1');

    // 1) Uncompressed text blocks (only if BT/ET markers exist)
    if (rawLatin.includes('BT') && rawLatin.includes('ET')) {
      for (const block of rawLatin.matchAll(/BT([\s\S]{1,12000}?)ET/g)) {
        collected.push(...extractTextOperatorsFromStream(block[1]));
        if (collected.length > 400) break;
      }
    }

    // 2) FlateDecode text streams across pages (strictly bounded against zip bombs and large image streams)
    let streamCount = 0;
    let searchPos = 0;
    while (streamCount < 30 && collected.length < 600) {
      const streamStart = buf.indexOf('stream', searchPos);
      if (streamStart === -1) break;
      let dataStart = streamStart + 6;
      if (buf[dataStart] === 0x0d && buf[dataStart + 1] === 0x0a) dataStart += 2;
      else if (buf[dataStart] === 0x0a || buf[dataStart] === 0x0d) dataStart += 1;

      const endIdx = buf.indexOf('endstream', dataStart);
      if (endIdx === -1) break;
      searchPos = endIdx + 9;
      streamCount += 1;

      const compressedLen = endIdx - dataStart;
      // Text streams are compact; skip huge binary/image streams (>512 KB compressed)
      if (compressedLen <= 0 || compressedLen > 512 * 1024) continue;

      const dictWindow = buf.subarray(Math.max(0, streamStart - 320), streamStart).toString('latin1');
      if (!/\/FlateDecode\b/.test(dictWindow) || /\/Subtype\s*\/Image\b/.test(dictWindow)) continue;

      try {
        const inflated = zlib.inflateSync(buf.subarray(dataStart, endIdx), {
          maxOutputLength: 1024 * 1024,
        });
        const textChunk = inflated.toString('latin1');
        if (textChunk.includes('BT') && textChunk.includes('ET')) {
          for (const block of textChunk.matchAll(/BT([\s\S]{1,12000}?)ET/g)) {
            collected.push(...extractTextOperatorsFromStream(block[1]));
            if (collected.length >= 600) break;
          }
        }
      } catch {
        // Not a standalone zlib stream or malformed stream — safely ignore
      }
    }

    return collected
      .map((s) => s.replace(/\s+/g, ' ').trim())
      .filter(Boolean)
      .join('\n')
      .slice(0, 6000);
  } catch {
    return '';
  }
}

export function inspectFileBuffer(params: {
  rawName?: string;
  declaredMime?: string;
  buf: Buffer;
  compactBase64?: string;
}): ValidatedAttachment {
  const cleanName = sanitizeFilename(params.rawName);
  const declaredMime = typeof params.declaredMime === 'string' ? params.declaredMime.trim().toLowerCase() : '';
  const ext = path.extname(cleanName).toLowerCase();
  const buf = params.buf;

  if (!buf || buf.length === 0) {
    throw new Error(`File "${cleanName}" is empty (0 bytes).`);
  }
  if (buf.length > MAX_ATTACHMENT_BYTES) {
    const limitMb = Math.round(MAX_ATTACHMENT_BYTES / (1024 * 1024));
    throw new Error(`File "${cleanName}" exceeds the ${limitMb} MB upload limit.`);
  }

  const magic = detectMagicMime(buf);
  if (!magic.mimeType) {
    throw new Error(`"${cleanName}": ${magic.error || 'Unsupported or corrupted file.'}`);
  }

  if (declaredMime && ALLOWED_MIMES.has(declaredMime)) {
    const normalizedDeclared = declaredMime === 'image/jpg' ? 'image/jpeg' : declaredMime;
    if (normalizedDeclared !== magic.mimeType) {
      throw new Error(
        `File "${cleanName}" content does not match its declared file type (${declaredMime}).`
      );
    }
  }

  if (ext) {
    const expectedFromExt = ALLOWED_EXT_TO_MIME[ext];
    if (!expectedFromExt) {
      throw new Error(
        `Unsupported file extension "${ext}" for "${cleanName}". Only JPG, JPEG, PNG, WEBP, and PDF files are allowed.`
      );
    }
    if (expectedFromExt !== magic.mimeType) {
      throw new Error(
        `File "${cleanName}" does not match its ${ext} extension and may be disguised or corrupted.`
      );
    }
  }

  const sha256 = crypto.createHash('sha256').update(buf).digest('hex');
  const extractedTextFallback =
    magic.mimeType === 'application/pdf' ? extractPdfTextFallback(buf) : undefined;

  return {
    name: cleanName,
    mimeType: magic.mimeType,
    dataBase64: params.compactBase64 || buf.toString('base64'),
    sizeBytes: buf.length,
    sha256,
    extractedTextFallback: extractedTextFallback || undefined,
  };
}

export function validateUploadedMultipartFiles(
  files: Array<{ originalname?: string; mimetype?: string; buffer: Buffer }>
): Array<ValidatedAttachment & { buffer: Buffer }> {
  if (!Array.isArray(files) || files.length === 0) {
    throw new Error('Please attach at least one PDF or image file.');
  }
  if (files.length > MAX_ATTACHMENTS_PER_TURN) {
    throw new Error(`Please attach up to ${MAX_ATTACHMENTS_PER_TURN} images or PDFs at a time.`);
  }

  return files.map((file) => {
    const inspected = inspectFileBuffer({
      rawName: file.originalname,
      declaredMime: file.mimetype,
      buf: file.buffer,
    });
    return {
      ...inspected,
      buffer: file.buffer,
    };
  });
}

function ensureConfinedUploadPath(relOrName: string): string {
  fs.mkdirSync(UPLOADS_ROOT_DIR, { recursive: true });
  const resolved = path.resolve(UPLOADS_ROOT_DIR, relOrName);
  if (!resolved.startsWith(UPLOADS_ROOT_DIR + path.sep)) {
    throw new Error('Invalid upload storage path.');
  }
  return resolved;
}

export function writeJobAttachmentToDisk(jobId: string, index: number, name: string, buffer: Buffer): string {
  const safeJob = sanitizeFilename(jobId);
  const safeName = sanitizeFilename(name);
  const relPath = path.join(safeJob, `${index}_${safeName}`);
  const fullPath = ensureConfinedUploadPath(relPath);
  fs.mkdirSync(path.dirname(fullPath), { recursive: true });
  fs.writeFileSync(fullPath, buffer);
  return relPath;
}

export function readJobAttachmentBuffer(relPath: string): Buffer | null {
  try {
    const fullPath = ensureConfinedUploadPath(relPath);
    if (!fs.existsSync(fullPath)) return null;
    return fs.readFileSync(fullPath);
  } catch {
    return null;
  }
}

export function deleteJobAttachmentsOnDisk(jobId: string): void {
  try {
    const safeJob = sanitizeFilename(jobId);
    const jobDir = ensureConfinedUploadPath(safeJob);
    if (fs.existsSync(jobDir)) {
      fs.rmSync(jobDir, { recursive: true, force: true });
    }
  } catch {
    // ignore cleanup failures
  }
}

export function validateAndInspectAttachments(
  rawAttachments: AssistantAttachmentInput[]
): ValidatedAttachment[] {
  if (!Array.isArray(rawAttachments) || rawAttachments.length === 0) {
    return [];
  }
  if (rawAttachments.length > MAX_ATTACHMENTS_PER_TURN) {
    throw new Error(`Please attach up to ${MAX_ATTACHMENTS_PER_TURN} images or PDFs at a time.`);
  }

  const validated: ValidatedAttachment[] = [];

  for (const att of rawAttachments) {
    const cleanName = sanitizeFilename(att?.name);
    const declaredMime = typeof att?.mimeType === 'string' ? att.mimeType.trim().toLowerCase() : '';

    let rawBase64 = typeof att?.dataBase64 === 'string' ? att.dataBase64.trim() : '';
    const dataUrlPrefix = rawBase64.match(/^data:[^;]+;base64,/i);
    if (dataUrlPrefix) {
      rawBase64 = rawBase64.slice(dataUrlPrefix[0].length).trim();
    }

    if (!rawBase64 || !/^[A-Za-z0-9+/=\s]+$/.test(rawBase64)) {
      throw new Error(`File "${cleanName}" contains invalid encoding or is empty.`);
    }

    const compactBase64 = rawBase64.replace(/\s+/g, '');
    if (compactBase64.length > 16 * 1024 * 1024) {
      throw new Error(`File "${cleanName}" exceeds the 10 MB upload limit.`);
    }

    const buf = Buffer.from(compactBase64, 'base64');
    validated.push(
      inspectFileBuffer({
        rawName: cleanName,
        declaredMime,
        buf,
        compactBase64,
      })
    );
  }

  return validated;
}

function recordStillExistsInDb(action: ExecutedActionRecord): boolean {
  if (!action.recordId) return false;
  const tableMap: Record<ExecutedActionRecord['targetSection'], string> = {
    expenses: 'expenses',
    reminders: 'reminders',
    grocery: 'groceries',
    money_lent: 'money_lent',
    thoughts: 'thoughts',
  };
  const table = tableMap[action.targetSection];
  if (!table) return false;
  const row = db.prepare(`SELECT id FROM ${table} WHERE id = ?`).get(action.recordId) as
    | { id: number }
    | undefined;
  return Boolean(row);
}

export function findActiveDuplicateDocument(
  userKey: string,
  fileHash: string
): DuplicateDocumentMatch | null {
  const row = db
    .prepare(
      `SELECT id, file_name, file_hash, status, actions_json, conversation_id, created_at
       FROM processed_documents
       WHERE user_key = ? AND file_hash = ?`
    )
    .get(userKey, fileHash) as
    | {
        id: number;
        file_name: string;
        file_hash: string;
        status: string;
        actions_json: string;
        conversation_id: number | null;
        created_at: string;
      }
    | undefined;

  if (!row) return null;

  let actions: ExecutedActionRecord[] = [];
  try {
    actions = JSON.parse(row.actions_json || '[]') as ExecutedActionRecord[];
  } catch {
    actions = [];
  }

  if (row.status !== 'completed' || actions.length === 0) {
    // Only deduplicate documents that were confirmed and currently have live saved DB records.
    // Unconfirmed ('needs_review') or discarded/empty documents can be freshly analyzed if re-uploaded.
    if (row.status === 'failed' || row.status === 'discarded') {
      db.prepare(`DELETE FROM processed_documents WHERE id = ?`).run(row.id);
    }
    return null;
  }

  // Verify at least one saved record still exists in the database.
  const activeActions = actions.filter(recordStillExistsInDb);
  if (activeActions.length === 0) {
    db.prepare(`DELETE FROM processed_documents WHERE id = ?`).run(row.id);
    return null;
  }
  return {
    fileName: row.file_name,
    fileHash: row.file_hash,
    status: row.status,
    createdAt: row.created_at,
    actions: activeActions,
  };
}

export function saveProcessedDocumentMetadata(params: {
  userKey: string;
  fileHash: string;
  fileName: string;
  mimeType: string;
  fileSize: number;
  conversationId: number;
  messageId: number;
  status: 'completed' | 'needs_review' | 'failed' | 'discarded';
  actions: ExecutedActionRecord[];
}): void {
  const now = new Date().toISOString();
  db.prepare(
    `INSERT INTO processed_documents (
       user_key, file_hash, file_name, mime_type, file_size, conversation_id, message_id, status, actions_json, created_at
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(user_key, file_hash) DO UPDATE SET
       file_name = excluded.file_name,
       mime_type = excluded.mime_type,
       file_size = excluded.file_size,
       conversation_id = excluded.conversation_id,
       message_id = excluded.message_id,
       status = excluded.status,
       actions_json = excluded.actions_json,
       created_at = excluded.created_at`
  ).run(
    params.userKey,
    params.fileHash,
    params.fileName,
    params.mimeType,
    params.fileSize,
    params.conversationId,
    params.messageId,
    params.status,
    JSON.stringify(params.actions || []),
    now
  );
}

export function deleteProcessedDocumentsForConversation(conversationId: number): void {
  db.prepare(`DELETE FROM processed_documents WHERE conversation_id = ?`).run(conversationId);
}
