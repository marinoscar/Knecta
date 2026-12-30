import type { Prisma } from '@prisma/client';
import { assertNotDeleting } from '../../ontologies/deletion/deletion-guard';
import { assertModelNotDeleting } from '../../semantic-models/deletion/model-deletion-guard';
import type { AccessItemType, OwnedItemType } from '../access-items';

type Tx = Prisma.TransactionClient;

interface LockedItem {
  ownerId: string | null;
  /** Absent for a connection and an LLM model. */
  status?: string;
}

/**
 * The row of an item, which every change of its access holds until the commit:
 * two changes of one item wait for each other, and so does the claim of a
 * deletion, which takes the same lock.
 */
export const ITEM_ROWS: Readonly<
  Record<
    AccessItemType,
    {
      lock: (tx: Tx, id: string) => Promise<LockedItem[]>;
      /** The area's 409 while the item is being deleted. */
      assertNotDeleting: (item: LockedItem) => void;
    }
  >
> = {
  connection: {
    lock: (tx, id) => tx.$queryRaw`SELECT owner_user_id AS "ownerId" FROM data_connections WHERE id = ${id}::uuid FOR NO KEY UPDATE`,
    assertNotDeleting: () => undefined,
  },
  semantic_model: {
    lock: (tx, id) => tx.$queryRaw`SELECT owner_user_id AS "ownerId", status::text AS status FROM semantic_models WHERE id = ${id}::uuid FOR NO KEY UPDATE`,
    assertNotDeleting: assertModelNotDeleting,
  },
  ontology: {
    lock: (tx, id) => tx.$queryRaw`SELECT owner_user_id AS "ownerId", status::text AS status FROM ontologies WHERE id = ${id}::uuid FOR NO KEY UPDATE`,
    assertNotDeleting,
  },
  ai_model: {
    lock: (tx, id) => tx.$queryRaw`SELECT NULL AS "ownerId" FROM llm_models WHERE id = ${id}::uuid FOR NO KEY UPDATE`,
    assertNotDeleting: () => undefined,
  },
};

/** Gives an item another owner. */
export const SET_OWNER: Readonly<Record<OwnedItemType, (tx: Tx, id: string, ownerUserId: string) => Promise<unknown>>> = {
  connection: (tx, id, ownerUserId) => tx.dataConnection.update({ where: { id }, data: { ownerUserId } }),
  semantic_model: (tx, id, ownerUserId) => tx.semanticModel.update({ where: { id }, data: { ownerUserId } }),
  ontology: (tx, id, ownerUserId) => tx.ontology.update({ where: { id }, data: { ownerUserId } }),
};
