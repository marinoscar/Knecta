import type { Prisma, PrismaClient } from '@prisma/client';
import { checkOssieDocument, ossieSpecColumns } from '../agent/osi/ossie-document';
import { withModelHistory } from '../../change-history/model-history';
import { lockModelUnlessDeleting } from '../deletion/model-deletion-guard';
import { BULK_TRANSACTION_OPTIONS } from '../elements/element-batch';

/** The Prisma surface the backfill needs (a PrismaService or a test double). */
export type BackfillPrisma = Pick<PrismaClient, 'semanticModel' | '$transaction'>;

export interface BackfillResult {
  scanned: number;
  /** Models whose document changed (root version added and/or Knecta values moved). */
  normalized: string[];
  /** Models that still do not match the schema after normalization, with their problem count. */
  invalid: Array<{ id: string; problems: number }>;
  /** Models with no document (draft, failed): skipped. */
  skipped: string[];
  failed: Array<{ id: string; reason: string }>;
}

/**
 * One-off backfill for SMQ.4 (#312): normalize every stored semantic model
 * (root `version`, Knecta values from `ai_context` into the Knecta extension)
 * and record its Ossie schema result. Content is unchanged in meaning, so
 * `hashSemanticModel` is unchanged (ontologies built from these models are not
 * reported out of date). A model whose document changes gets a new version,
 * with its history (#1164); the others keep theirs. Idempotent.
 * Reports ids and counts only.
 */
export async function backfillSemanticModelExtensions(
  prisma: BackfillPrisma,
  options: { dryRun?: boolean } = {},
): Promise<BackfillResult> {
  const result: BackfillResult = { scanned: 0, normalized: [], invalid: [], skipped: [], failed: [] };
  const rows = await prisma.semanticModel.findMany({ where: { status: { not: 'deleting' } }, select: { id: true, model: true }, orderBy: { createdAt: 'asc' } });
  for (const row of rows) {
    result.scanned += 1;
    if (!row.model || typeof row.model !== 'object') {
      result.skipped.push(row.id);
      continue;
    }
    try {
      const checked = checkOssieDocument(row.model);
      const changed = checked.normalization.versionAdded || checked.normalization.knectaValuesMoved.values > 0;
      if (changed) result.normalized.push(row.id);
      if (!checked.schema.valid) result.invalid.push({ id: row.id, problems: checked.schema.problems.length });
      if (!options.dryRun) {
        const spec = ossieSpecColumns(checked);
        if (changed) {
          const model = checked.document as Prisma.InputJsonValue;
          await prisma.$transaction(async (tx) => withModelHistory(tx, row.id, { action: 'maintenance', actorUserId: null, guard: 'system' }, async () => {
            await tx.semanticModel.update({ where: { id: row.id }, data: { model, modelVersion: { increment: 1 }, ...spec } });
          }), BULK_TRANSACTION_OPTIONS);
        } else {
          await prisma.$transaction(async (tx) => {
            await lockModelUnlessDeleting(tx, row.id);
            await tx.semanticModel.update({ where: { id: row.id }, data: spec });
          });
        }
      }
    } catch (err) {
      result.failed.push({ id: row.id, reason: err instanceof Error ? err.message : String(err) });
    }
  }
  return result;
}
