/**
 * Change history (CH.9, #1170; docs/specs/CHANGE-HISTORY.md, "Pinning"): a
 * person names a version so that it is kept, the same for a semantic model and
 * for the business layer of an ontology.
 *
 * The name is a person's text: it is never logged or audited.
 */
import { Injectable, UnprocessableEntityException } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { lockUnlessDeleting } from '../ontologies/deletion/deletion-guard';
import { PrismaService } from '../prisma/prisma.service';
import { lockModelUnlessDeleting } from '../semantic-models/deletion/model-deletion-guard';
import { runBulkTransaction } from '../semantic-models/elements/element-batch';
import { ensureBusinessHistory } from './business-history';
import { HistoryVersionNotFoundError, setPin, storeFullCopy } from './change-store';
import type { HistorySubject } from './change-types';
import { answered } from './history-read.service';
import { pinOf, VERSION_SELECT, type HistoryPin } from './history-view';
import { ensureModelHistory } from './model-history';

export const PIN_NAME_MAX_LENGTH = 120;

type Tx = Prisma.TransactionClient;

interface Layer {
  subjectOf: (id: string) => HistorySubject;
  /** The lock that the writers of the subject take: 404 when it is gone, 409 when it is being deleted. */
  lock: (tx: Tx, id: string) => Promise<void>;
  ensureHistory: (tx: Tx, id: string) => Promise<void>;
  targetType: string;
  /** Start of the audit action, before `_pinned` and `_unpinned`. */
  audit: string;
}

const LAYERS = {
  model: {
    subjectOf: (semanticModelId) => ({ semanticModelId }),
    lock: lockModelUnlessDeleting,
    ensureHistory: ensureModelHistory,
    targetType: 'semantic_model',
    audit: 'semantic_model.version',
  },
  business: {
    subjectOf: (ontologyId) => ({ ontologyId }),
    lock: async (tx, ontologyId) => {
      // In the order of a write of the layer: its row, then the ontology
      await tx.$queryRaw`SELECT version FROM ontology_business_models WHERE ontology_id = ${ontologyId}::uuid FOR UPDATE`;
      await lockUnlessDeleting(tx, ontologyId);
    },
    ensureHistory: ensureBusinessHistory,
    targetType: 'ontology',
    audit: 'ontology.business_version',
  },
} satisfies Record<string, Layer>;
export type PinLayer = keyof typeof LAYERS;

/** 422 `PIN_NAME_INVALID` unless it has 1 to 120 characters, none of them a control character or half of a pair. */
function pinNameOf(input: string): string {
  const name = input.trim();
  if (name.length > 0 && [...name].length <= PIN_NAME_MAX_LENGTH && !/[\p{Cc}\p{Cs}]/u.test(name)) return name;
  throw new UnprocessableEntityException({
    code: 'PIN_NAME_INVALID',
    message: `The name of a version has 1 to ${PIN_NAME_MAX_LENGTH} characters, without line breaks or other control characters`,
  });
}

@Injectable()
export class HistoryPinsService {
  constructor(private readonly prisma: PrismaService) {}

  /** Names a version, or names it anew, and makes sure that it has a full copy. */
  async pin(layer: PinLayer, id: string, version: number, input: string, userId: string): Promise<{ version: number; pin: HistoryPin }> {
    const name = pinNameOf(input);
    return this.change(layer, id, async (tx, subject) => {
      await storeFullCopy(tx, subject, version);
      await setPin(tx, subject, version, { name, userId });
      await this.audit(tx, layer, id, 'pinned', version, userId);
      const row = await tx.changeVersion.findFirstOrThrow({ where: { ...subject, version }, select: VERSION_SELECT });
      return { version, pin: pinOf(row)! };
    });
  }

  /** Takes the name away. Nothing happens for a version without one. */
  async unpin(layer: PinLayer, id: string, version: number, userId: string): Promise<void> {
    await this.change(layer, id, async (tx, subject) => {
      if (await setPin(tx, subject, version, null)) return this.audit(tx, layer, id, 'unpinned', version, userId);
      if (!(await tx.changeVersion.findFirst({ where: { ...subject, version }, select: { id: true } }))) throw new HistoryVersionNotFoundError(version);
    });
  }

  /** One transaction that holds the subject, with its first version made when it has none. */
  private change<T>(layer: PinLayer, id: string, work: (tx: Tx, subject: HistorySubject) => Promise<T>): Promise<T> {
    const { subjectOf, lock, ensureHistory } = LAYERS[layer];
    return answered(
      runBulkTransaction(this.prisma, async (tx) => {
        await lock(tx, id);
        await ensureHistory(tx, id);
        return work(tx, subjectOf(id));
      }),
    );
  }

  private async audit(tx: Tx, layer: PinLayer, id: string, what: 'pinned' | 'unpinned', version: number, userId: string): Promise<void> {
    const { audit, targetType } = LAYERS[layer];
    await tx.auditEvent.create({ data: { actorUserId: userId, action: `${audit}_${what}`, targetType, targetId: id, meta: { version } } });
  }
}
