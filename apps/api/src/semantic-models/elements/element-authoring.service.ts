import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
  UnprocessableEntityException,
} from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { Prisma, SemanticModelElement } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { CheckedOssieDocument, prepareOssieDocument } from '../agent/osi/ossie-document';
import { validateAndFixModel } from '../agent/validation/structural-validator';
import type { CreateElementBody, ReplaceElementBody } from '../dto/elements.dto';
import { announceModelChange } from '../semantic-model-events';
import { Candidate, CheckedCandidate, candidateConflicts, checkCandidate, normalizeFragment, spliceCandidate } from './candidate-fragment';
import { chunked, runBulkTransaction } from './element-batch';
import { DocElement, ElementKind, ElementProposal, elementId, extractElements, replaceElement } from './element-document';
import { ElementReplacePlan, ReplaceDependent, planElementReplace, renameInFragment } from './element-replace';
import { syncElements } from './element-sync';
import { recheckedElement } from './recheck-response';
import { SemanticModelElementsService, requireModelVersion, throwStaleModelVersion } from './semantic-model-elements.service';
import { addModelSources } from '../sources/source-rows';
import { RunSource, engineOfDataset, keyRejectedDatasets } from '../sources/run-sources';
import { SemanticModelSourcesService } from '../sources/semantic-model-sources.service';
import { ChosenSource, SourceChoiceService, assertKnownSource, placeDataset } from '../sources/source-choice';

type Obj = Record<string, any>;
type Tx = Prisma.TransactionClient;
type ElementKey = Pick<DocElement, 'kind' | 'key'>;

/** An element row with its fragment. */
export type AuthoredElement = ReturnType<typeof recheckedElement> & { fragment: Obj };

export interface CreatedElement {
  modelVersion: number;
  element: AuthoredElement;
  /** Only for a dataset. */
  fields?: AuthoredElement[];
  relationships?: AuthoredElement[];
}

export interface ReplacedElement {
  /** The current version on a dry run, the new one otherwise. */
  modelVersion: number;
  element: AuthoredElement;
  dependents: ReplaceDependent[];
}

/** The row of an element nobody has looked at: what a create leaves, also over a rejected element with the same key. */
const NEW_ROW = {
  origin: 'user',
  reviewStatus: 'needs_review',
  checkStatus: 'not_checked',
  reasonCode: null,
  evidence: {},
  proposal: Prisma.DbNull,
  inModel: true,
  editedByUser: false,
  decidedAt: null,
  decidedByUserId: null,
  runId: null,
} satisfies Prisma.SemanticModelElementUncheckedUpdateManyInput;

/** 422 for a candidate that would make the model invalid, with pointers into the fragment. */
function candidateInvalid(result: CheckedCandidate): UnprocessableEntityException {
  return new UnprocessableEntityException({
    code: result.code,
    message: result.code === 'OSSIE_SCHEMA_INVALID' ? 'The element does not match the Ossie schema' : 'The element is not valid in this semantic model',
    details: { problems: result.problems, documentProblems: result.documentProblems, fatalIssues: result.fatalIssues },
  });
}

/**
 * SMA.2 (#620): a person adds one element to a semantic model, or replaces one.
 *
 * Neither runs a statement on the warehouse: the rows start (or go back to)
 * `not_checked`, and the client asks for the check. Logs and audit hold ids,
 * kinds, keys and counts: never a description, a formula or another value of a
 * fragment. No agent, tool or MCP code uses this service.
 */
@Injectable()
export class ElementAuthoringService {
  private readonly logger = new Logger(ElementAuthoringService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly elements: SemanticModelElementsService,
    private readonly sources: SemanticModelSourcesService,
    private readonly sourceChoice: SourceChoiceService,
    @Optional() private readonly events?: EventEmitter2,
  ) {}

  // ---------------------------------------------------------------- create

  async create(semanticModelId: string, body: CreateElementBody, expectedVersion: number | undefined, userId: string): Promise<CreatedElement> {
    const version = requireModelVersion(expectedVersion);
    if (body.kind === 'metric' && body.dataset) {
      throw new BadRequestException({ code: 'METRIC_SCOPE_NOT_SUPPORTED', message: 'A metric belongs to the model, not to a dataset' });
    }
    const document = await this.currentDocument(semanticModelId, version);
    const modelSources = await this.sources.sourcesOf(semanticModelId);
    const candidate: Candidate = {
      sources: modelSources,
      kind: body.kind,
      fragment: normalizeFragment(body.kind, body.fragment),
      ...(body.kind === 'field' ? { dataset: body.dataset! } : {}),
      ...(body.kind === 'dataset' ? { relationships: (body.relationships ?? []).map((r) => normalizeFragment('relationship', r)) } : {}),
    };
    // The document with the sources the model has after this write; the stored one stays what the rows are compared with
    let base = document;
    let added: RunSource[] = [];
    if (candidate.kind === 'dataset') {
      const choice: ChosenSource | null = body.datasetSource ? await this.sourceChoice.choose(modelSources, body.datasetSource) : null;
      const placed = placeDataset(document, candidate.fragment, modelSources, choice);
      base = placed.document;
      Object.assign(candidate, { fragment: placed.fragment, sources: placed.sources });
      added = choice?.added ?? [];
    }
    assertDatasetExists(base, candidate);
    assertNoConflict(base, candidate);
    const result = checkCandidate(base, candidate);
    if (!result.checked) throw candidateInvalid(result);
    const checked = result.checked;

    const before = new Set(extractElements(document).map((e) => elementId(e.kind, e.key)));
    const created = extractElements(checked.document).filter((e) => !before.has(elementId(e.kind, e.key)));
    const main = created.find((e) => e.kind === body.kind)!;

    await runBulkTransaction(this.prisma, async (tx) => {
      await this.elements.storeDocument(tx, semanticModelId, version, checked);
      await addModelSources(tx, semanticModelId, added);
      if (modelSources.length === 1 && added.length > 0) await keyRejectedDatasets(tx, semanticModelId, modelSources);
      const reused = await rowsOf(tx, semanticModelId, created);
      if (body.kind === 'dataset') await deleteOrphans(tx, semanticModelId, main.key, new Set(reused.map((r) => r.id)));
      await syncElements(tx, semanticModelId, document, checked.document, { origin: 'user' });
      await resetRows(tx, semanticModelId, reused);
      await tx.auditEvent.create({
        data: {
          actorUserId: userId,
          action: 'semantic_model.element_created',
          targetType: 'semantic_model',
          targetId: semanticModelId,
          meta: {
            semanticModelId,
            elementId: (await rowsOf(tx, semanticModelId, [main]))[0]?.id ?? null,
            kind: main.kind,
            key: main.key,
            fields: created.filter((e) => e.kind === 'field').length,
            relationships: created.filter((e) => e.kind === 'relationship').length,
            ...(added.length > 0 ? { sourcesAdded: added.map(({ connectionId, databaseName }) => ({ connectionId, databaseName })) } : {}),
            modelVersion: version + 1,
          } as Prisma.InputJsonValue,
        },
      });
    });
    announceModelChange(this.events, semanticModelId, userId);
    this.logger.log(`Model ${semanticModelId}: ${main.kind} ${main.key} created with ${created.length - 1} more element(s) (version ${version + 1})`);

    const rows = await this.authored(semanticModelId, created);
    const pick = (kind: ElementKind) => rows.filter((r) => r.kind === kind);
    return {
      modelVersion: version + 1,
      element: rows.find((r) => r.kind === main.kind && r.key === main.key)!,
      ...(body.kind === 'dataset' ? { fields: pick('field'), relationships: pick('relationship') } : {}),
    };
  }

  // --------------------------------------------------------------- replace

  async replace(
    semanticModelId: string,
    id: string,
    body: ReplaceElementBody,
    expectedVersion: number | undefined,
    userId: string,
  ): Promise<ReplacedElement> {
    const version = requireModelVersion(expectedVersion);
    const document = await this.currentDocument(semanticModelId, version);
    const { row, element } = await this.storedElement(semanticModelId, id, document);
    const sources = await this.sources.sourcesOf(semanticModelId);
    const databaseType = engineOfDataset(extractElements(document).find((e) => e.kind === 'dataset' && e.key === element.dataset)?.fragment, sources);
    const fragment = normalizeFragment(element.kind, body.fragment, element.fragment);
    if (element.kind === 'dataset') assertKnownSource(fragment, sources, element.fragment);
    const candidate: Candidate = { kind: element.kind, fragment, replaceKey: element.key, sources };
    const plan = planElementReplace(document, element.kind, element.key, fragment, databaseType);
    if (plan.removedFields.length > 0) {
      throw new UnprocessableEntityException({
        code: 'FIELDS_REMOVED',
        message: 'A field of the dataset is missing. Reject a field to remove it from the model; rename one on its own',
        details: { fields: plan.removedFields },
      });
    }
    assertNoConflict(document, candidate);
    const result = checkCandidate(document, candidate, databaseType);
    if (!result.checked || plan.newKey === null) throw candidateInvalid(result);
    const checked = result.checked;
    if (body.dryRun) return { modelVersion: version, element: authoredElement(row, element), dependents: plan.dependents };

    const newKey = plan.newKey;
    await runBulkTransaction(this.prisma, async (tx) => {
      await this.elements.storeDocument(tx, semanticModelId, version, checked);
      await this.syncReplaced(tx, semanticModelId, { document, checked, element, plan, newKey });
      await tx.auditEvent.create({
        data: {
          actorUserId: userId,
          action: 'semantic_model.element_replaced',
          targetType: 'semantic_model',
          targetId: semanticModelId,
          meta: {
            semanticModelId,
            elementId: row.id,
            kind: element.kind,
            key: element.key,
            newKey,
            dependents: plan.dependents.length,
            modelVersion: version + 1,
          } as Prisma.InputJsonValue,
        },
      });
    });
    announceModelChange(this.events, semanticModelId, userId);
    this.logger.log(
      `Model ${semanticModelId}: ${element.kind} ${element.key} replaced${newKey === element.key ? '' : `, now ${newKey}`} ` +
        `(${plan.dependents.length} dependent(s), version ${version + 1})`,
    );
    const now = extractElements(checked.document).filter((e) => e.kind === element.kind && e.key === newKey);
    return { modelVersion: version + 1, element: (await this.authored(semanticModelId, now))[0], dependents: plan.dependents };
  }

  /** Bring the rows in line with the stored document: ids and review decisions stay with the elements they are about. */
  private async syncReplaced(
    tx: Tx,
    semanticModelId: string,
    r: { document: Obj; checked: CheckedOssieDocument; element: DocElement; plan: ElementReplacePlan; newKey: string },
  ): Promise<void> {
    const { document, checked, element, plan, newKey } = r;
    const renamedDataset = element.kind === 'dataset' && newKey !== element.key ? { from: element.key, to: newKey } : null;
    const inModel = await rowsOf(tx, semanticModelId, plan.renames.map((x) => ({ kind: x.kind, key: x.from })));
    const targetOf = new Map(plan.renames.map((x) => [elementId(x.kind, x.from), x.to]));
    const renames = inModel.map((row) => ({ elementId: row.id, newKey: targetOf.get(elementId(row.kind as ElementKind, row.key))! }));
    if (renamedDataset) await moveRejectedChildren(tx, semanticModelId, renamedDataset);
    if (plan.rename) await renameInProposals(tx, semanticModelId, plan.rename);

    const before = new Set(extractElements(document).map((e) => elementId(e.kind, e.key)));
    const renamedTo = new Set(plan.renames.map((x) => elementId(x.kind, x.to)));
    const added = extractElements(checked.document).filter((e) => {
      const at = elementId(e.kind, e.key);
      return !before.has(at) && !renamedTo.has(at);
    });
    const reused = await rowsOf(tx, semanticModelId, added);

    // Compare against the new document with only this element as it was: what
    // followed a rename elsewhere is not a person's edit of that element.
    const old = normalizedFragment(document, element);
    let previous = replaceElement(checked.document, element.kind, newKey, old);
    // Under both names: its own rows are looked up by the old one, and the
    // relationships that followed the rename find its source by the new one
    if (renamedDataset) previous = spliceCandidate(replaceElement(checked.document, 'dataset', newKey, { ...old, name: newKey }), { kind: 'dataset', fragment: old }).document;
    await syncElements(tx, semanticModelId, previous, checked.document, { origin: 'user', markEdits: true, renames });
    await resetRows(tx, semanticModelId, reused);

    const stale = plan.dependents.filter((d) => d.change === 'check_reset');
    for (const kind of ['relationship', 'metric'] as const) {
      for (const keys of chunked(stale.filter((d) => d.kind === kind).map((d) => d.key))) {
        await tx.semanticModelElement.updateMany({
          where: { semanticModelId, kind, key: { in: keys }, inModel: true },
          data: { checkStatus: 'not_checked', reasonCode: null, evidence: { referenceChanged: true } },
        });
      }
    }
  }

  // --------------------------------------------------------------- helpers

  private async currentDocument(semanticModelId: string, version: number): Promise<Obj> {
    const model = await this.elements.ensureRows(semanticModelId);
    if (model.modelVersion !== version) throwStaleModelVersion(model.modelVersion);
    if (!model.model) throw new ConflictException({ code: 'MODEL_EMPTY', message: 'The semantic model has no document' });
    return model.model as Obj;
  }

  private async storedElement(semanticModelId: string, id: string, document: Obj): Promise<{ row: SemanticModelElement; element: DocElement }> {
    const row = await this.prisma.semanticModelElement.findFirst({ where: { id, semanticModelId } });
    if (!row) throw new NotFoundException({ code: 'ELEMENT_NOT_FOUND', message: 'The element is not in this semantic model' });
    const element = row.inModel ? extractElements(document).find((e) => e.kind === row.kind && e.key === row.key) : undefined;
    if (!element) throw new ConflictException({ code: 'ELEMENT_NOT_IN_MODEL', message: 'The element is rejected or not in the model document' });
    return { row, element };
  }

  /** The rows of document elements, in document order. */
  private async authored(semanticModelId: string, elements: readonly DocElement[]): Promise<AuthoredElement[]> {
    const rows = new Map((await rowsOf(this.prisma, semanticModelId, elements)).map((r) => [elementId(r.kind as ElementKind, r.key), r]));
    return elements.flatMap((e) => {
      const row = rows.get(elementId(e.kind, e.key));
      return row ? [authoredElement(row, e)] : [];
    });
  }
}

function authoredElement(row: SemanticModelElement, e: DocElement): AuthoredElement {
  return { ...recheckedElement(row, e.fragment, e.dataset ?? null), fragment: e.fragment };
}

/** 404 DATASET_NOT_FOUND when the dataset of a new field is not in the model. */
export function assertDatasetExists(document: unknown, c: Candidate): void {
  if (c.kind !== 'field' || c.replaceKey !== undefined) return;
  if (extractElements(document).some((e) => e.kind === 'dataset' && e.key === c.dataset)) return;
  throw new NotFoundException({ code: 'DATASET_NOT_FOUND', message: `The model has no dataset ${c.dataset}` });
}

function assertNoConflict(document: unknown, c: Candidate): void {
  const conflict = candidateConflicts(document, c);
  if (conflict.key !== null) {
    throw new ConflictException({
      code: 'ELEMENT_EXISTS',
      message: `The model already has the ${c.kind} ${conflict.key}`,
      details: { kind: c.kind, key: conflict.key, pointer: '/name' },
    });
  }
  if (conflict.sourceDataset !== null) {
    throw new ConflictException({
      code: 'ELEMENT_EXISTS',
      message: `The dataset ${conflict.sourceDataset} already uses this table`,
      details: { kind: 'dataset', key: conflict.sourceDataset, pointer: '/source' },
    });
  }
}

/** The stored element as a save would normalize it, so a repaired letter case or a moved Knecta value is not an edit. */
function normalizedFragment(document: Obj, element: DocElement): Obj {
  const copy = JSON.parse(JSON.stringify(document));
  validateAndFixModel(copy);
  return extractElements(prepareOssieDocument(copy).document).find((e) => e.kind === element.kind && e.key === element.key)?.fragment ?? element.fragment;
}

async function rowsOf(db: Pick<Tx, 'semanticModelElement'>, semanticModelId: string, elements: readonly ElementKey[]): Promise<SemanticModelElement[]> {
  const out: SemanticModelElement[] = [];
  for (const kind of new Set(elements.map((e) => e.kind))) {
    for (const keys of chunked(elements.filter((e) => e.kind === kind).map((e) => e.key))) {
      out.push(...(await db.semanticModelElement.findMany({ where: { semanticModelId, kind, key: { in: keys } } })));
    }
  }
  return out;
}

/** Rows of rejected elements whose key a new element takes: nothing of the old one stays. */
async function resetRows(tx: Tx, semanticModelId: string, rows: readonly SemanticModelElement[]): Promise<void> {
  for (const ids of chunked(rows.map((r) => r.id))) {
    await tx.semanticModelElement.updateMany({ where: { semanticModelId, id: { in: ids } }, data: NEW_ROW });
  }
}

/** Rows of fields and metrics that left the model with a dataset of this name, or were rejected in it. */
async function childrenOutOfModel(tx: Tx, semanticModelId: string, dataset: string): Promise<SemanticModelElement[]> {
  const rows = await tx.semanticModelElement.findMany({
    where: {
      semanticModelId,
      inModel: false,
      OR: [
        { kind: 'field', key: { startsWith: `${dataset}.` } },
        { kind: 'metric', key: { startsWith: `${dataset}::` } },
      ],
    },
  });
  if (rows.length === 0) return [];
  // A dataset name can hold a dot: a child of `sales.eu` is not one of `sales`
  const longer = await tx.semanticModelElement.findMany({ where: { semanticModelId, kind: 'dataset', key: { startsWith: `${dataset}.` } } });
  return rows.filter((r) => r.kind !== 'field' || !longer.some((d) => r.key.startsWith(`${d.key}.`)));
}

/** Children of an earlier dataset of the same name that nothing can restore: they have no fragment of their own. */
async function deleteOrphans(tx: Tx, semanticModelId: string, dataset: string, kept: ReadonlySet<string>): Promise<void> {
  const rows = await childrenOutOfModel(tx, semanticModelId, dataset);
  await deleteRows(tx, semanticModelId, rows.filter((r) => !kept.has(r.id) && !(r.proposal as unknown as ElementProposal | null)?.fragment));
}

async function deleteRows(tx: Tx, semanticModelId: string, rows: readonly SemanticModelElement[]): Promise<void> {
  for (const ids of chunked(rows.map((r) => r.id))) {
    await tx.semanticModelElement.deleteMany({ where: { semanticModelId, id: { in: ids } } });
  }
}

/** A renamed dataset keeps its rejected fields and metrics; those of an earlier dataset with the new name go. */
async function moveRejectedChildren(tx: Tx, semanticModelId: string, rename: { from: string; to: string }): Promise<void> {
  await deleteRows(tx, semanticModelId, await childrenOutOfModel(tx, semanticModelId, rename.to));
  for (const row of await childrenOutOfModel(tx, semanticModelId, rename.from)) {
    const key = rename.to + row.key.slice(rename.from.length);
    const proposal = row.proposal as unknown as ElementProposal | null;
    await tx.semanticModelElement.update({
      where: { id: row.id },
      data: { key, ...(proposal ? { proposal: { ...proposal, key, dataset: rename.to } as unknown as Prisma.InputJsonValue } : {}) },
    });
  }
}

/** Rejected relationships and waiting versions name datasets and fields too; accepting one later has to find them. */
async function renameInProposals(tx: Tx, semanticModelId: string, rename: NonNullable<ElementReplacePlan['rename']>): Promise<void> {
  const rows = await tx.semanticModelElement.findMany({ where: { semanticModelId, kind: { in: ['relationship', 'dataset'] } } });
  for (const row of rows) {
    const proposal = row.proposal as unknown as ElementProposal | null;
    if (!proposal?.fragment || (row.kind === 'dataset' && row.key !== rename.dataset.from)) continue;
    const fragment = JSON.parse(JSON.stringify(proposal.fragment)) as Obj;
    if (!renameInFragment(row.kind as 'relationship' | 'dataset', fragment, rename)) continue;
    await tx.semanticModelElement.update({ where: { id: row.id }, data: { proposal: { ...proposal, fragment } as unknown as Prisma.InputJsonValue } });
  }
}
