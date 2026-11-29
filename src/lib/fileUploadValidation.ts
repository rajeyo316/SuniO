export const SUPPORTED_UPLOAD_MIME_TYPES = new Set([
  'image/jpeg',
  'image/png',
  'image/webp',
  'application/pdf',
]);

export const DEFAULT_UPLOAD_LIMITS = {
  maxFileSizeBytes: 10 * 1024 * 1024,
  maxFiles: 5,
};

export function inferAttachmentMimeType(file: Pick<File, 'type' | 'name'>): string {
  const direct = (file.type || '').trim().toLowerCase();
  if (direct === 'image/jpg') return 'image/jpeg';
  if (SUPPORTED_UPLOAD_MIME_TYPES.has(direct)) return direct;
  const lower = (file.name || '').toLowerCase();
  if (lower.endsWith('.pdf')) return 'application/pdf';
  if (lower.endsWith('.png')) return 'image/png';
  if (lower.endsWith('.webp')) return 'image/webp';
  if (lower.endsWith('.jpg') || lower.endsWith('.jpeg')) return 'image/jpeg';
  return direct;
}

export function getUploadTypeLabel(mimeType: string, fileName: string): string {
  const lower = (fileName || '').toLowerCase();
  if (mimeType === 'application/pdf' || lower.endsWith('.pdf')) return 'PDF';
  if (mimeType === 'image/jpeg' || lower.endsWith('.jpg') || lower.endsWith('.jpeg')) return 'JPEG';
  if (mimeType === 'image/png' || lower.endsWith('.png')) return 'PNG';
  if (mimeType === 'image/webp' || lower.endsWith('.webp')) return 'WEBP';
  const dotIdx = lower.lastIndexOf('.');
  if (dotIdx !== -1 && dotIdx < lower.length - 1) {
    return lower.slice(dotIdx + 1).toUpperCase();
  }
  return 'FILE';
}

export function validateClientFilesForUpload(
  fileList: FileList | File[],
  limits: { maxFileSizeBytes: number; maxFiles: number } = DEFAULT_UPLOAD_LIMITS
): {
  validFiles: File[];
  errors: Array<{ fileName: string; message: string }>;
  firstError: string | null;
} {
  const files = Array.from(fileList);
  const maxFiles = limits.maxFiles || DEFAULT_UPLOAD_LIMITS.maxFiles;
  const maxBytes = limits.maxFileSizeBytes || DEFAULT_UPLOAD_LIMITS.maxFileSizeBytes;
  const maxMbLabel = Math.max(1, Math.round(maxBytes / (1024 * 1024)));

  const validFiles: File[] = [];
  const errors: Array<{ fileName: string; message: string }> = [];

  if (files.length > maxFiles) {
    errors.push({
      fileName: files[maxFiles]?.name || 'attachments',
      message: `You can upload up to ${maxFiles} images or PDFs at a time.`,
    });
  }

  for (const file of files.slice(0, maxFiles)) {
    const mimeType = inferAttachmentMimeType(file);
    if (!SUPPORTED_UPLOAD_MIME_TYPES.has(mimeType)) {
      errors.push({
        fileName: file.name,
        message: `Unsupported file "${file.name}". Please upload JPG, JPEG, PNG, WEBP, or PDF files.`,
      });
      continue;
    }
    if (file.size <= 0) {
      errors.push({
        fileName: file.name,
        message: `"${file.name}" is empty (0 bytes).`,
      });
      continue;
    }
    if (file.size > maxBytes) {
      errors.push({
        fileName: file.name,
        message: `"${file.name}" exceeds the ${maxMbLabel} MB limit.`,
      });
      continue;
    }
    validFiles.push(file);
  }

  return {
    validFiles,
    errors,
    firstError: errors[0]?.message || null,
  };
}
