/** The longest key of a source (`semantic_model_sources.key`). */
export const SOURCE_KEY_MAX_LENGTH = 40;

const cut = (text: string, max: number) => text.slice(0, max).replace(/-+$/, '');

/**
 * The slug of a connection name, exactly as the backfill of the migration
 * `semantic_model_sources` builds it: decomposed (NFD) without its combining
 * marks, lower case, every other run of characters one `-`, at most 40.
 * Changing it here only would give one connection two spellings of its key.
 */
export function sourceKeySlug(name: string): string {
  const slug = name
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+/, '');
  return cut(slug, SOURCE_KEY_MAX_LENGTH) || 'source';
}

/**
 * The key of a new source of a model: the slug of the connection name; when
 * taken, with the database name; when that is taken too, with a number.
 */
export function sourceKeyFor(connectionName: string, databaseName: string | null, taken: ReadonlySet<string>): string {
  const base = sourceKeySlug(connectionName);
  if (!taken.has(base)) return base;
  const named = databaseName ? sourceKeySlug(`${connectionName} ${databaseName}`) : base;
  if (!taken.has(named)) return named;
  for (let n = 2; ; n++) {
    const suffix = `-${n}`;
    const numbered = `${cut(named, SOURCE_KEY_MAX_LENGTH - suffix.length)}${suffix}`;
    if (!taken.has(numbered)) return numbered;
  }
}
