import type { PrismaService } from '../../prisma/prisma.service';
import type { BusinessOntologyReadService } from '../../ontologies/business/business-ontology-read.service';
import { hashSemanticModel } from '../../semantic-models/utils/semantic-model-hash';
import type { AnswerVersions } from './types';

/** Semantic model hashes kept (one short string per model). */
export const MODEL_HASH_CACHE_SIZE = 50;

/** What the run already loaded with its chat. */
export interface AnswerVersionsInput {
  ontologyId: string;
  sourceModelHash?: string | null;
  semanticModel: { id: string; modelVersion?: number | null; updatedAt?: Date | null };
}

/**
 * Captures the versions an answer is grounded on (DIAG2.1, #543). `start`
 * returns at once with what the run already knows; the other values are filled
 * in while the agent works, so nothing waits for them. A read that fails, or
 * that has not ended when the answer is stored, leaves null. Reads only (the
 * business layer through its read service) and logs nothing.
 *
 * Hashing a large semantic model costs CPU, so its hash is kept per model
 * version and computed once, also for answers that start together.
 */
export class AnswerVersionReader {
  private readonly hashes = new Map<string, { key: string; hash: Promise<string | null> }>();

  constructor(
    private readonly prisma: Pick<PrismaService, 'semanticModel'>,
    private readonly business?: Pick<BusinessOntologyReadService, 'getLayerVersion'>,
  ) {}

  start(input: AnswerVersionsInput): AnswerVersions {
    const versions: AnswerVersions = {
      semanticModelId: input.semanticModel.id ?? null,
      semanticModelVersion: input.semanticModel.modelVersion ?? null,
      ontologySourceModelHash: input.sourceModelHash ?? null,
      ontologyOutOfDate: null,
      businessLayerVersion: null,
      graphVersion: null,
    };
    const fill = (read: () => Promise<void>) => void Promise.resolve().then(read).catch(() => undefined);
    fill(async () => {
      if (this.business) versions.businessLayerVersion = await this.business.getLayerVersion(input.ontologyId);
    });
    // Without a recorded hash there is nothing to compare with: unknown, not "up to date"
    if (input.sourceModelHash) {
      fill(async () => {
        const hash = await this.modelHash(input.semanticModel);
        if (hash !== null) versions.ontologyOutOfDate = hash !== input.sourceModelHash;
      });
    }
    return versions;
  }

  /** Hash of the model as the run found it; null when it changed since. */
  private modelHash(model: AnswerVersionsInput['semanticModel']): Promise<string | null> {
    const key = versionKey(model);
    const cached = this.hashes.get(model.id);
    if (cached?.key === key) return cached.hash;
    const hash = this.prisma.semanticModel
      .findUnique({ where: { id: model.id }, select: { model: true, modelVersion: true, updatedAt: true } })
      .then((row) => (row && versionKey(row) === key ? hashSemanticModel(row.model ?? null) : null));
    this.hashes.delete(model.id);
    this.hashes.set(model.id, { key, hash });
    while (this.hashes.size > MODEL_HASH_CACHE_SIZE) this.hashes.delete(this.hashes.keys().next().value as string);
    const forget = () => {
      if (this.hashes.get(model.id)?.hash === hash) this.hashes.delete(model.id);
    };
    hash.then((h) => h === null && forget(), forget);
    return hash;
  }
}

/** `updatedAt` is part of the key: a few writers change the model without raising its version. */
function versionKey(m: { modelVersion?: number | null; updatedAt?: Date | null }): string {
  return `${m.modelVersion ?? ''}:${m.updatedAt?.getTime() ?? ''}`;
}
