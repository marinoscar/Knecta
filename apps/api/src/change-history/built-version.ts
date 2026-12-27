/**
 * The model version an ontology was built from (CH.9, #1170;
 * docs/specs/CHANGE-HISTORY.md, "The version an ontology was built from").
 */
import type { PrismaService } from '../prisma/prisma.service';
import { lockModelUnlessDeleting } from '../semantic-models/deletion/model-deletion-guard';
import { runBulkTransaction } from '../semantic-models/elements/element-batch';
import { HistoryUnreadableError, HistoryVersionNotFoundError, markVersion, storeFullCopy } from './change-store';
import { ensureModelHistory } from './model-history';

/**
 * Marks a version of a model as one an ontology was built from and gives it a
 * full copy, so that it is kept. A model without history gets its first version
 * before that. A version that cannot be read back is still marked; the code
 * returned says why it has no full copy, or no mark. Throws what the database
 * throws, 404 for a model that is gone and 409 for one that is being deleted.
 */
export async function markBuiltVersion(
  prisma: PrismaService,
  semanticModelId: string,
  version: number,
): Promise<'HISTORY_UNREADABLE' | 'HISTORY_VERSION_NOT_FOUND' | null> {
  const subject = { semanticModelId };
  return runBulkTransaction(prisma, async (tx) => {
    await lockModelUnlessDeleting(tx, semanticModelId);
    await ensureModelHistory(tx, semanticModelId);
    try {
      await storeFullCopy(tx, subject, version);
    } catch (error) {
      if (error instanceof HistoryVersionNotFoundError) return 'HISTORY_VERSION_NOT_FOUND';
      if (!(error instanceof HistoryUnreadableError)) throw error;
      await markVersion(tx, subject, version, { builtOntology: true });
      return 'HISTORY_UNREADABLE';
    }
    await markVersion(tx, subject, version, { builtOntology: true });
    return null;
  });
}
