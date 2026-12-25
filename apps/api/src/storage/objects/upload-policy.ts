/**
 * Limits of a storage upload and their defaults.
 *
 * `MAX_FILE_SIZE` and `ALLOWED_MIME_TYPES` are read in
 * `config/configuration.ts` (`storage.maxFileSize`, `storage.allowedMimeTypes`)
 * and applied by `ObjectsService` to the simple and the resumable upload.
 */

/** Default of `MAX_FILE_SIZE`: 10 GB. */
export const DEFAULT_MAX_FILE_SIZE = 10 * 1024 * 1024 * 1024;

/**
 * Most bytes one simple upload (`POST /api/storage/objects`) can carry: the
 * file limit of the multipart plugin registered in `main.ts`. A file over it
 * is cut by the plugin; the service refuses a cut file. Larger files use the
 * resumable upload. Change both together.
 */
export const SIMPLE_UPLOAD_MAX_BYTES = 100 * 1024 * 1024;

/**
 * Default of `ALLOWED_MIME_TYPES`: the file types the product handles.
 *  - JPEG, PNG, GIF, WebP: pictures (profile images).
 *  - PDF: documents.
 *  - CSV, Excel (.xlsx, .xls): the files of a data import.
 * Each entry is an exact type or a family such as `image/*`; a type can only
 * be accepted when `file-type.ts` can recognise it.
 */
export const DEFAULT_ALLOWED_MIME_TYPES: readonly string[] = [
  'image/jpeg',
  'image/png',
  'image/gif',
  'image/webp',
  'application/pdf',
  'text/csv',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'application/vnd.ms-excel',
];

/** `ALLOWED_MIME_TYPES` as a list: comma-separated, trimmed, lower case; empty or unset gives the default. */
export function parseAllowedMimeTypes(value: string | undefined): string[] {
  const list = (value ?? '')
    .split(',')
    .map((item) => item.trim().toLowerCase())
    .filter((item) => item.length > 0);
  return list.length > 0 ? list : [...DEFAULT_ALLOWED_MIME_TYPES];
}

/**
 * `MAX_FILE_SIZE` in bytes: digits only. Unset, or anything that is not a
 * positive whole number (`100MB`, `1e9`, `10.5`), gives the default; a number
 * with a unit is never read as its leading digits. A trailing ` # comment`
 * that an env file loader passed through verbatim is ignored.
 */
export function parseMaxFileSize(value: string | undefined): number {
  const text = (value ?? '').replace(/\s+#.*$/, '').trim();
  if (!/^\d+$/.test(text)) return DEFAULT_MAX_FILE_SIZE;
  const parsed = Number(text);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : DEFAULT_MAX_FILE_SIZE;
}

export interface UploadPolicy {
  maxFileSize: number;
  allowedMimeTypes: string[];
}

/** The policy from configuration values, falling back to the defaults for a value of the wrong shape. */
export function toUploadPolicy(maxFileSize: unknown, allowedMimeTypes: unknown): UploadPolicy {
  const size =
    typeof maxFileSize === 'number' && Number.isFinite(maxFileSize) && maxFileSize > 0
      ? maxFileSize
      : DEFAULT_MAX_FILE_SIZE;
  const list = Array.isArray(allowedMimeTypes)
    ? allowedMimeTypes.filter((item): item is string => typeof item === 'string' && item.trim().length > 0)
    : [];
  return {
    maxFileSize: size,
    allowedMimeTypes: list.length > 0 ? list : [...DEFAULT_ALLOWED_MIME_TYPES],
  };
}
