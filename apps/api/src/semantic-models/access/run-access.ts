import { NotFoundException } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { isAdministrator, type PersonActor } from '../../access/access-actor';
import type { AccessLevel } from '../../access/access-items';
import type { AccessService } from '../../access/access.service';

/** What tells who may see a run. */
export interface RunOwner {
  id: string;
  semanticModelId: string | null;
  createdByUserId: string | null;
}

export const runNotFound = (runId: string): NotFoundException => new NotFoundException(`Semantic model run with ID ${runId} not found`);

/**
 * A run is its model's (ACC.5, #1379): the person needs the level on the model.
 * One without a model is its starter's, and an administrator's. Without access
 * the answer is that of an unknown run, never the id of the model.
 */
export async function assertRunAccess<T extends RunOwner>(access: AccessService, person: PersonActor, runId: string, run: T | null, level: AccessLevel): Promise<T> {
  if (!run) throw runNotFound(runId);
  if (isAdministrator(person)) return run;
  if (run.semanticModelId === null) {
    if (run.createdByUserId !== person.id) throw runNotFound(runId);
    return run;
  }
  if (!(await access.levelOf(person, 'semantic_model', run.semanticModelId))) throw runNotFound(runId);
  await access.assert(person, 'semantic_model', run.semanticModelId, level);
  return run;
}

/** The runs a list may show; combine it with `AND`. */
export function runWhere(access: AccessService, person: PersonActor): Prisma.SemanticModelRunWhereInput {
  if (isAdministrator(person)) return {};
  return {
    OR: [
      { semanticModel: { is: access.where(person, 'semantic_model') } },
      { semanticModelId: null, createdByUserId: person.id },
    ],
  };
}
