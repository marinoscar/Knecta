import type { Prisma, PrismaClient } from '@prisma/client';
import { createHash, randomUUID } from 'crypto';
import type { HistorySubject } from '../../src/change-history/change-types';

/** Plain history rows of a subject (#1163), for the specs that delete one: `versions` with a full copy, `items` in all. */
export async function seedChangeHistory(db: PrismaClient, subject: HistorySubject, { versions, items, text = 'x' }: { versions: number; items: number; text?: string }) {
  const versionIds = Array.from({ length: versions }, () => randomUUID());
  await db.changeVersion.createMany({
    data: versionIds.map((id, i) => ({ ...subject, id, version: i + 1, action: 'element_edited', stateHash: 'sha256:0' }) as Prisma.ChangeVersionCreateManyInput),
  });
  await db.changeSnapshot.createMany({ data: versionIds.map((versionId) => ({ versionId, data: Buffer.from(text), rawBytes: text.length })) });
  await db.changeItem.createMany({
    data: Array.from({ length: items }, (_, i) => ({
      versionId: versionIds[i % versions],
      kind: 'metric',
      lineageId: randomUUID(),
      key: `m${i}`,
      change: 'added',
      after: { fragment: { description: text }, row: null },
    })),
  });
  return versionIds;
}

/** Context texts of a model, as its history keeps them. */
export async function seedChangeBlobs(db: PrismaClient, semanticModelId: string, count: number, text = 'x') {
  await db.changeBlob.createMany({
    data: Array.from({ length: count }, (_, i) => ({ semanticModelId, sha256: createHash('sha256').update(`${text} ${i}`).digest('hex'), text: `${text} ${i}` })),
  });
}
