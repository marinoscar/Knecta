/**
 * How the kind of a context part is stored (#1430). The database knows `text`
 * and `file` only: the version of Knecta before SQL files fails on any other
 * value, and runs beside this one during an update. A SQL file is a `file` with
 * `is_sql`; everything above the rows says `sql`. Only this file knows both.
 */
import type { Prisma } from '@prisma/client';
import type { ContextPartKind } from './context-parts';

export const CONTEXT_KIND_SELECT = { kind: true, isSql: true } as const satisfies Prisma.SemanticModelContextPartSelect;

type KindColumns = Prisma.SemanticModelContextPartGetPayload<{ select: typeof CONTEXT_KIND_SELECT }>;

/** The parts that are SQL files. */
export const SQL_FILE_PARTS = { kind: 'file', isSql: true } as const satisfies Prisma.SemanticModelContextPartWhereInput;

export const toKindColumns = (kind: ContextPartKind): KindColumns => ({ kind: kind === 'text' ? 'text' : 'file', isSql: kind === 'sql' });

export const kindOf = ({ kind, isSql }: KindColumns): ContextPartKind => (kind === 'file' && isSql ? 'sql' : kind);

/** A stored row, or part of one, as the code above the rows reads it. */
export function withKind<T extends KindColumns>({ kind, isSql, ...row }: T): Omit<T, 'kind' | 'isSql'> & { kind: ContextPartKind } {
  return { ...row, kind: kindOf({ kind, isSql }) };
}
