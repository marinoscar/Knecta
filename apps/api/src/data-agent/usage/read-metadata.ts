/** Reading stored message metadata of any shape (QU.2, #1053): what is not of the expected type is absent. */

export type Meta = Record<string, unknown>;

export const record = (value: unknown): Meta | null =>
  value && typeof value === 'object' && !Array.isArray(value) ? (value as Meta) : null;

export const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);

export const text = (value: unknown): string | null => (typeof value === 'string' && value.trim() ? value : null);

export const texts = (value: unknown): string[] => list(value).filter((v): v is string => text(v) !== null);
