import { ConflictException } from '@nestjs/common';

/**
 * The legacy shim of #638: code that still works on one connection reads the
 * first source of a model or a run from the deprecated columns through these
 * functions, and nowhere else. Every caller is a named exception in
 * `test/architecture/semantic-model-sources.spec.ts`, with the issue that
 * moves it to `SemanticModelSourcesService`. The last of them (#645, #648,
 * #649) deletes this file.
 */

interface LegacyPair {
  connectionId: string | null;
  databaseName: string | null;
}

function sourceMissing(): ConflictException {
  return new ConflictException({
    code: 'MODEL_SOURCE_MISSING',
    message: 'The semantic model has no connection to read from',
  });
}

/** The row with its first source; 409 `MODEL_SOURCE_MISSING` when it has none. An empty database is "any database". */
export function withFirstSource<T extends LegacyPair>(
  row: T,
): Omit<T, keyof LegacyPair> & { connectionId: string; databaseName: string } {
  if (!row.connectionId) throw sourceMissing();
  return { ...row, connectionId: row.connectionId, databaseName: row.databaseName ?? '' };
}

/** The connection of the first source; 409 `MODEL_SOURCE_MISSING` when there is none. */
export function firstSourceConnection<C>(row: { connection: C | null }): C {
  if (!row.connection) throw sourceMissing();
  return row.connection;
}

/** The engine of the first source, for a dialect only: null when it is not known. */
export function firstSourceType<T>(row: { connection?: { dbType: T } | null } | null | undefined): T | null {
  return row?.connection?.dbType ?? null;
}
