/**
 * Words for work the server ended because nothing was running it any more
 * (#819): the code is `metadata.error` of an answer and `report.outcome` of a
 * generation run. An import run stores the sentence itself.
 */
const LEFT_BEHIND_TEXT: Record<string, string> = {
  interrupted: 'Knecta restarted while this was running. Nothing is lost; try again.',
  abandoned: 'This was asked for but never started. Nothing is lost; try again.',
};

/** The sentence of a code, or null for any other text. */
export const leftBehindText = (code: string | null | undefined): string | null => (code && LEFT_BEHIND_TEXT[code]) || null;
