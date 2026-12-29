import { z } from 'zod';
import type { SourceChoice } from './source-choice';

const sourceKey = z.string().min(1).max(40);
const connectionId = z.string().uuid();
const database = z.string().min(1).max(255);

/** Where a table is, as one object of a body. */
export const sourceChoiceSchema = z.union([z.object({ sourceKey }).strict(), z.object({ connectionId, database }).strict()]);

/** #1325: a query states its sources by `sourceKeys`, or its one source by `datasetSource`: 400 with both. */
export function oneOfSourceKeysAndSource(body: { sourceKeys?: string[] | null; datasetSource?: unknown }, ctx: z.RefinementCtx): void {
  if (!body.datasetSource || !body.sourceKeys?.length) return;
  ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['datasetSource'], message: 'Send sourceKeys or datasetSource, not both' });
}

/** The same as properties beside others; none of them means the first source of the model. */
export const sourceChoiceShape = {
  sourceKey: sourceKey.optional(),
  connectionId: connectionId.optional(),
  database: database.optional(),
};

type FlatChoice = { sourceKey?: string; connectionId?: string; database?: string };

export function refineSourceChoice(at: FlatChoice, ctx: z.RefinementCtx): void {
  const refuse = (path: string, message: string) => ctx.addIssue({ code: z.ZodIssueCode.custom, path: [path], message });
  if (at.sourceKey && (at.connectionId || at.database)) refuse('sourceKey', 'Send sourceKey, or connectionId and database');
  else if (at.connectionId && !at.database) refuse('database', 'connectionId needs the database');
  else if (at.database && !at.connectionId) refuse('connectionId', 'database needs the connectionId');
}

export function sourceChoiceOf(at: FlatChoice): SourceChoice | undefined {
  if (at.sourceKey) return { sourceKey: at.sourceKey };
  return at.connectionId && at.database ? { connectionId: at.connectionId, database: at.database } : undefined;
}
