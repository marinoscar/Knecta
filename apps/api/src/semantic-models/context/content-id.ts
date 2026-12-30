import { createHash } from 'crypto';

/** An id in the shape of a UUID, version 8 (made by its own rule), that is always the same for the same name. */
export function contentId(name: string): string {
  const hex = createHash('sha256').update(name, 'utf8').digest('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-8${hex.slice(13, 16)}-a${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}
