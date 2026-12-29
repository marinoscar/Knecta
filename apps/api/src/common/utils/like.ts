/** Text as a part of a LIKE pattern: `%`, `_` and `\` are themselves, not wildcards. */
export const escapeLike = (text: string): string => text.replace(/[\\%_]/g, '\\$&');
