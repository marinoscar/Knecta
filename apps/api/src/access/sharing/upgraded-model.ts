import type { Prisma } from '@prisma/client';
import { ACCESS_ITEMS } from '../access-items';

/**
 * Shares with everyone the model a provider from before `llm_models` gets in
 * the upgrade (#1392): everyone could choose every provider. For
 * `llm/provider-models.ts` only, in the transaction that makes the model;
 * every other model is for administrators until one of them shares it.
 *
 * Audited when a person's save finished the upgrade, not for the start-up step.
 */
export async function shareUpgradedModel(tx: Prisma.TransactionClient, id: string, userId: string | null): Promise<void> {
  await tx.accessGrant.create({ data: { llmModelId: id, subject: 'everyone', level: 'use', createdByUserId: userId } });
  if (!userId) return;
  const meta = { subjectKind: 'everyone', subjectId: null, from: null, to: 'use' };
  await tx.auditEvent.create({ data: { actorUserId: userId, action: 'access.granted', targetType: ACCESS_ITEMS.ai_model.auditTarget, targetId: id, meta } });
}
