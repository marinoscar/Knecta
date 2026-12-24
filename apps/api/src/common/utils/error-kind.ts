/** The class and code of an error, for a log line. Not its message: a database error can quote a statement or a value. */
export function errorKind(error: unknown): string {
  if (!error || typeof error !== 'object') return 'unknown error';
  const name = (error as { name?: unknown }).name;
  const code = (error as { code?: unknown }).code;
  return `${typeof name === 'string' && name ? name : 'Error'}${typeof code === 'string' && code ? ` ${code}` : ''}`;
}
