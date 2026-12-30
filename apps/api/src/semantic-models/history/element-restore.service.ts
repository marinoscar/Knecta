import { HttpException, HttpStatus, Injectable, Logger, Optional } from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { Prisma } from '@prisma/client';
import type { PersonActor } from '../../access/access-actor';
import { contextTexts, newestItems, readLatestState } from '../../change-history/change-reads';
import { getBlobs, loadState } from '../../change-history/change-store';
import type { ChangedField, ElementRowSide, ElementSide, HistoryItem, HistoryState } from '../../change-history/change-types';
import { changedFields } from '../../change-history/diff';
import { answered, elementNotFound } from '../../change-history/history-read.service';
import { shownChanges, type RestoreChange } from '../../change-history/history-view';
import { lineageKey } from '../../change-history/lineage';
import { openModelHistory, withModelHistory, type ModelChangeMeta } from '../../change-history/model-history';
import { contextFromState, documentFromState, fieldsOrder, metricsOrder, type DomainsFragment } from '../../change-history/model-state';
import { RateLimiter } from '../../oauth/rate-limiter';
import { readElementUsers, type ElementUsers } from '../../ontologies/field-dependents';
import { PrismaService } from '../../prisma/prisma.service';
import { ModelConnections } from '../access/model-connections';
import type { ModelSide } from '../access/model-structure';
import type { CheckedOssieDocument } from '../agent/osi/ossie-document';
import { knectaValue, setKnectaValues } from '../agent/osi/knecta-extensions';
import { GenerationContextService, type ContextPartInput } from '../context/generation-context.service';
import { assertModelNotDeleting } from '../deletion/model-deletion-guard';
import { ElementAuthoringService, type AuthoredElement } from '../elements/element-authoring.service';
import { runBulkTransaction } from '../elements/element-batch';
import { ElementCheckService, type CandidateCheck, type CandidateWarning } from '../elements/element-check.service';
import { definitionOf, extractElements, metricKey, type ElementKind, type ElementProposal } from '../elements/element-document';
import type { PlannedWrite, PreparedWrite } from '../elements/prepared-write';
import { recheckedElement } from '../elements/recheck-response';
import { SemanticModelElementsService, requireModelVersion, throwStaleModelVersion } from '../elements/semantic-model-elements.service';
import { announceModelChange } from '../semantic-model-events';
import { isQueryDataset, setSourceKey, statedSourceKey } from '../sources/dataset-source';
import { MODEL_SOURCES_INCLUDE, sourcesToRead, type ModelSource } from '../sources/source-rows';
import { ontologiesOutOfDate, type OutOfDateOntology } from '../utils/ontologies-out-of-date';
import { NONE_HIDDEN, visibleUsers, type HiddenImpact } from './restore-impact';
import { missingParts, missingSource, refusal, refusalException, refusalOf, refusalOfCheck, refuseTakenName, type RestoreRefusal } from './restore-refusals';
import { onlySourceThen, withQuerySource } from './source-then';

type Obj = Record<string, any>;

/** Restores per user per minute, dry runs included: each may run statements on the warehouse. */
const RESTORES_PER_MINUTE = 30;

export interface RestoreWarning {
  code: 'CHECK_FAILED' | 'CHECK_NOT_RUN' | 'DATASET_GONE' | CandidateWarning['code'];
  message: string;
  details?: Obj;
}

export interface RestoreCheck {
  type: 'relationship_proof' | 'metric_dry_run' | 'dataset_query' | 'catalog';
  status: CandidateCheck['status'];
  reasonCode: string | null;
}

export interface RestoreImpact extends ElementUsersImpact {
  /** Null for an element that nothing is checked for. */
  check: RestoreCheck | null;
  dependents: { kind: ElementKind; key: string; effect: 'rewritten' | 'check_reset' | 'needs_edit' }[];
  ontologiesOutOfDate: OutOfDateOntology[];
  warnings: RestoreWarning[];
}

interface ElementUsersImpact {
  verifiedQueries: ElementUsers['verifiedQueries'];
  concepts: (ElementUsers['concepts'][number] & { effect: 'mapping_affected' })[];
  /** Those of ontologies the person does not reach. */
  hidden: HiddenImpact;
}

export interface RestorePreview {
  canRestore: boolean;
  refusals: RestoreRefusal[];
  fromVersion: number;
  nextVersion: number;
  changes: RestoreChange[];
  /** Also those that `changes` leaves out. */
  changesTotal: number;
  impact: RestoreImpact;
}

export interface RestoredElement {
  version: number;
  /** Null for the model's own properties, the domains and the context. */
  element: (AuthoredElement & { lineageId: string }) | null;
  impact: RestoreImpact;
}

/** What a restore works with, read once. */
interface Restoring {
  id: string;
  /** The version whose state comes back, and the version of the model now. */
  from: number;
  version: number;
  person: PersonActor;
  dryRun: boolean;
  reason: string | null;
  lineageId: string;
  document: Obj;
  sources: ModelSource[];
  target: HistoryState;
  current: HistoryState;
}

/** Filled in on the way: the answer of a dry run. */
interface Outcome {
  refusals: RestoreRefusal[];
  changes: RestoreChange[];
  impact: RestoreImpact;
  element: AuthoredElement | null;
  written: boolean;
}

const ELEMENT_KINDS: readonly string[] = ['dataset', 'field', 'relationship', 'metric'];

const CHECK_TYPES = { relationship: 'relationship_proof', metric: 'metric_dry_run', field: 'catalog', dataset: 'catalog' } as const;

/**
 * CH.6 (#1167): brings one element of a semantic model back as it was after an
 * older version (docs/specs/CHANGE-HISTORY.md, "Restore of one element"). The
 * element goes through the usual create or replace, with its rules, and is
 * checked again first; the restore is one new version, never a rewritten one.
 * A dry run writes nothing and says what would happen.
 *
 * A person's action: only its controller uses this service. It never changes a
 * verified query, a concept or a mapping. Logs and audit hold ids and codes:
 * never a formula, a description, a text or the reason.
 */
@Injectable()
export class ElementRestoreService {
  private readonly logger = new Logger(ElementRestoreService.name);
  private readonly limiter = new RateLimiter('semantic-model.restore.element', RESTORES_PER_MINUTE, 60_000);
  private readonly connections: ModelConnections;

  constructor(
    private readonly prisma: PrismaService,
    private readonly elements: SemanticModelElementsService,
    private readonly authoring: ElementAuthoringService,
    private readonly checks: ElementCheckService,
    private readonly context: GenerationContextService,
    @Optional() private readonly events?: EventEmitter2,
    @Optional() connections?: ModelConnections,
  ) {
    this.connections = connections ?? new ModelConnections(prisma);
  }

  async restore(
    id: string,
    from: number,
    lineageId: string,
    body: { dryRun?: boolean; reason?: string },
    expectedVersion: number | undefined,
    person: PersonActor,
  ): Promise<RestorePreview | RestoredElement> {
    await this.checkRateLimit(person.id);
    const dryRun = body.dryRun === true;
    const r = await this.open(id, from, lineageId, { dryRun, reason: body.reason?.trim() || null }, expectedVersion, person);
    const outcome: Outcome = {
      refusals: [],
      changes: [],
      impact: { check: null, dependents: [], verifiedQueries: [], concepts: [], ontologiesOutOfDate: [], hidden: { ...NONE_HIDDEN }, warnings: [] },
      element: null,
      written: false,
    };
    await this.decide(r, outcome);

    if (dryRun) {
      const { refusals, changes, impact } = outcome;
      return {
        canRestore: refusals.length === 0,
        refusals,
        fromVersion: from,
        nextVersion: r.version + 1,
        changes: await this.withTexts(id, shownChanges(changes, lineageId)),
        changesTotal: changes.length,
        impact,
      };
    }
    if (outcome.refusals.length > 0) throw refusalException(outcome.refusals[0]);
    if (!outcome.written) throw refusalException(nothingToChange());
    this.logger.log(`Model ${id}: element ${lineageId} restored from version ${from} (version ${r.version + 1})`);
    return { version: r.version + 1, element: outcome.element && { ...outcome.element, lineageId }, impact: outcome.impact };
  }

  private async checkRateLimit(userId: string): Promise<void> {
    const hit = await this.limiter.hit(userId);
    if (hit.allowed) return;
    throw new HttpException(
      { code: 'TOO_MANY_REQUESTS', message: 'Too many restores; try again later', details: { retryAfterSeconds: hit.retryAfterSeconds } },
      HttpStatus.TOO_MANY_REQUESTS,
    );
  }

  private async open(
    id: string,
    from: number,
    lineageId: string,
    options: Pick<Restoring, 'dryRun' | 'reason'>,
    expectedVersion: number | undefined,
    person: PersonActor,
  ): Promise<Restoring> {
    const model = await this.elements.ensureRows(id);
    assertModelNotDeleting(model);
    if (!options.dryRun) requireModelVersion(expectedVersion);
    if (expectedVersion !== undefined && model.modelVersion !== expectedVersion) throwStaleModelVersion(model.modelVersion);
    const subject = { semanticModelId: id };
    // As the read routes do: a model without history gets its first version
    await openModelHistory(this.prisma, id);
    const [target, current, own] = await Promise.all([
      answered(loadState(this.prisma, subject, from)),
      answered(readLatestState(this.prisma, subject)),
      this.prisma.semanticModel.findUniqueOrThrow({ where: { id }, select: { sources: MODEL_SOURCES_INCLUDE } }),
    ]);
    if (!target.items.has(lineageId) && !current.items.has(lineageId) && (await newestItems(this.prisma, subject, [lineageId])).size === 0) {
      throw elementNotFound();
    }
    return { id, from, version: model.modelVersion, person, ...options, lineageId, document: (model.model ?? {}) as Obj, sources: sourcesToRead(own), target, current };
  }

  /** The decision table of the spec. */
  private async decide(r: Restoring, out: Outcome): Promise<void> {
    const stored = r.target.items.get(r.lineageId);
    // #1325: a dataset from a query that named no source reads the one the model had then
    const then = stored?.kind === 'dataset' ? { ...stored, side: withQuerySource(stored.side, r.sources, onlySourceThen(r.target, r.sources)) } : stored;
    const now = r.current.items.get(r.lineageId);
    if (!then) return this.contextWithoutPart(r, out, now);
    if (then.kind === 'context') return this.restoreContext(r, out);
    if (!ELEMENT_KINDS.includes(then.kind)) return this.restoreDocumentPart(r, out, then);
    if (then.side.fragment !== null) return this.restoreElement(r, out, then, now);
    // Rejected in the older version: it can only replace what is kept of a rejected element
    if (!keptFragment(then) || !now || now.side.fragment !== null) return refuse(out, absent(now));
    return this.restoreRejected(r, out, then, now);
  }

  // -------------------------------------------------------------- elements

  private async restoreElement(r: Restoring, out: Outcome, stored: HistoryItem, now: HistoryItem | undefined): Promise<void> {
    const kind = stored.kind as ElementKind;
    const inModel = !!now && now.side.fragment !== null;
    // Its connection may not be asked: only texts can come back, and what is known of its check stays
    const unchecked = inModel && (await this.missingFor(r, now)).length > 0;
    const then = unchecked ? withCheckOf(stored, now) : stored;
    if (now && changedContent(then, now).length === 0) return refuse(out, nothingToChange());

    const parent = then.parentLineageId ? this.parentOf(r, then.parentLineageId) : undefined;
    const name = String(then.side.fragment!.name);
    const key = kind === 'field' ? `${parent}.${name}` : kind === 'metric' ? metricKey(name, parent) : name;
    const fragment = this.fragmentToWrite(r, then, now, inModel);
    out.changes.push(changeOf({ ...then, key }, r.lineageId, now, then.side));

    if (this.heldByAnother(r, kind, key)) out.refusals.push(refuseTakenName(kind, key));
    out.refusals.push(...missingParts(r.document, kind, fragment, parent), ...(kind === 'dataset' ? missingSource(fragment, r.sources) : []));
    if (out.refusals.length > 0) return;

    const children = kind === 'dataset' && !inModel ? this.childrenOf(r) : [];
    const prepare = async (planned: PlannedWrite) => this.prepare(r, out, planned, then, now, children, unchecked);
    try {
      if (inModel) {
        const row = await this.prisma.semanticModelElement.findFirstOrThrow({ where: { semanticModelId: r.id, kind, key: now.key }, select: { id: true } });
        const done = await this.authoring.replacePrepared(r.id, row.id, fragment, r.version, r.person, prepare);
        if (done) Object.assign(out, { element: done.element, written: true });
      } else {
        const body = { kind, fragment, ...(parent === undefined ? {} : { dataset: parent }) };
        const done = await this.authoring.createPrepared(r.id, body, r.version, r.person, prepare);
        if (done) Object.assign(out, { element: done.element, written: true });
      }
    } catch (error) {
      const refused = refusalOf(error);
      if (!refused) throw error;
      out.refusals.push(refused);
    }
  }

  /** The sources an element of the model reads whose connection the person may not use. */
  private missingFor(r: Restoring, now: HistoryItem): Promise<string[]> {
    const element = extractElements(r.document).find((e) => e.kind === now.kind && e.key === now.key);
    return element ? this.connections.missingForElement(r.person, r.sources, r.document, element) : Promise.resolve([]);
  }

  /** The name today of the dataset an element belongs to: its own name in the older version when that dataset is gone. */
  private parentOf(r: Restoring, parentLineageId: string): string {
    const now = r.current.items.get(parentLineageId);
    return now && now.side.fragment !== null ? now.key : r.target.items.get(parentLineageId)!.key;
  }

  /** Another element of the kind has the name: it would lose its row, and its history, to the restored one. */
  private heldByAnother(r: Restoring, kind: string, key: string): boolean {
    return [...r.current.items].some(([lineageId, item]) => lineageId !== r.lineageId && item.kind === kind && item.key === key);
  }

  /**
   * A dataset that is in the model gets its own properties back and keeps the
   * fields and metrics it has; one that left comes back with those it had.
   */
  private fragmentToWrite(r: Restoring, then: HistoryItem, now: HistoryItem | undefined, inModel: boolean): Obj {
    const own = structuredClone(then.side.fragment!) as Obj;
    if (then.kind !== 'dataset') return own;
    const stored = inModel ? (extractElements(r.document).find((e) => e.kind === 'dataset' && e.key === now!.key)?.fragment as Obj) : null;
    const listOf = (name: 'fields' | 'metrics', order: string) =>
      stored ? stored[name] : r.target.order[order]?.flatMap((id) => r.target.items.get(id)?.side.fragment ?? []);
    for (const [name, order] of [['fields', fieldsOrder(r.lineageId)], ['metrics', metricsOrder(r.lineageId)]] as const) {
      const list = listOf(name, order);
      if (list === undefined) delete own[name];
      else own[name] = structuredClone(list);
    }
    // A model that had one source did not name it; the table is still where the dataset reads it today
    if (stored && !isQueryDataset(own, r.sources) && statedSourceKey(own) === null && stored.source === own.source) setSourceKey(own, statedSourceKey(stored));
    return own;
  }

  /** The fields and metrics that come back with a dataset. */
  private childrenOf(r: Restoring): { lineageId: string; item: HistoryItem }[] {
    const { items, order } = r.target;
    return [...(order[fieldsOrder(r.lineageId)] ?? []), ...(order[metricsOrder(r.lineageId)] ?? [])].flatMap((lineageId) => {
      const item = items.get(lineageId);
      return item ? [{ lineageId, item }] : [];
    });
  }

  /** The check, the impact and the rows of a write the usual rules let through; null when nothing is to be written. */
  private async prepare(
    r: Restoring,
    out: Outcome,
    planned: PlannedWrite,
    then: HistoryItem,
    now: HistoryItem | undefined,
    children: { lineageId: string; item: HistoryItem }[],
    /** Nothing is asked of the data source: `then` has the check of today. */
    unchecked: boolean,
  ): Promise<PreparedWrite | null> {
    const { kind, key } = planned;
    const inModel = !!now && now.side.fragment !== null;
    const { check, warnings } = unchecked ? { check: checkOf(now!), warnings: [] } : await this.checks.checkPlanned({ id: r.id, modelVersion: r.version, sources: r.sources }, planned.checked.document as Obj, { kind, key }, then.side.row?.origin ?? 'user');
    const refused = unchecked ? null : refusalOfCheck(kind, check);
    // The fields of a dataset in the model stay as they are: a column that one of them lost is not lost by this restore
    if (refused && !(kind === 'dataset' && inModel && refused.details.missing.length > 0)) out.refusals.push(refused);

    const doubted = check.status === 'failed' && (kind === 'metric' || kind === 'relationship');
    const row = unchecked ? rowOfTexts(then.side.row, r.person.id) : restoredRow(then.side.row, r.person.id, check, doubted);
    const checked = kind === 'relationship' && !unchecked ? this.withProof(r.id, planned, check) : undefined;
    const document = (checked ?? planned.checked).document as Obj;

    out.changes = [
      changeOf({ ...then, key }, r.lineageId, now, { fragment: unchecked ? then.side.fragment : relationshipWithProof(kind, then.side.fragment!, check), row }),
      ...children.map(({ lineageId, item }) => changeOf(item, lineageId, r.current.items.get(lineageId), { ...item.side, row: childRow(item, r.person.id) })),
    ];
    const query = kind === 'dataset' && isQueryDataset(then.side.fragment, r.sources);
    Object.assign(out.impact, {
      check: unchecked ? null : { type: query ? 'dataset_query' : CHECK_TYPES[kind], status: check.status, reasonCode: check.reasonCode },
      dependents: planned.dependents.flatMap((d) => {
        const effect = d.needsEdit ? 'needs_edit' : d.change;
        return effect === 'none' ? [] : [{ kind: d.kind, key: d.key, effect }];
      }),
      warnings: [...(unchecked ? [] : checkWarnings(check, doubted)), ...warnings.map(({ code, message, count }) => ({ code, message, ...(count === undefined ? {} : { details: { count } }) }))],
      ...(await this.usersOf(r, document, kind, key, inModel ? now.key : null)),
    });
    await this.tellOutOfDate(r, out, document);
    if (r.dryRun || out.refusals.length > 0) return null;

    const renameRows: PreparedWrite['renameRows'] = [];
    const lineages = new Map<string, string>();
    const comesBack = (lineageId: string, itemKind: ElementKind, itemKey: string) => {
      const own = r.current.items.get(lineageId);
      if (!own) lineages.set(lineageKey({ kind: itemKind, key: itemKey }), lineageId);
      else if (own.side.fragment === null && own.elementId && own.key !== itemKey && ![...r.current.items.values()].some((i) => i.kind === itemKind && i.key === itemKey)) {
        renameRows.push({ id: own.elementId, key: itemKey });
      }
    };
    comesBack(r.lineageId, kind, key);
    for (const { lineageId, item } of children) comesBack(lineageId, item.kind as ElementKind, item.key);
    return {
      history: { ...this.metaOf(r), lineages },
      audit: this.auditOf(r, kind, check.status),
      ...(checked ? { checked } : {}),
      renameRows,
      rows: [
        ...(row ? [{ kind, key, data: rowData(row) }] : []),
        ...children.flatMap(({ item }) => {
          const own = childRow(item, r.person.id);
          return own ? [{ kind: item.kind as ElementKind, key: item.key, data: rowData(own) }] : [];
        }),
      ],
    };
  }

  /** The planned document with the outcome of the proof in the relationship, as a recheck writes it. */
  private withProof(id: string, planned: PlannedWrite, check: CandidateCheck): CheckedOssieDocument {
    const document = structuredClone(planned.checked.document) as Obj;
    const stored = (definitionOf(document)!.relationships as Obj[]).find((r) => r?.name === planned.key)!;
    writeProof(stored, check);
    return this.elements.checkForStore(id, document, 'this restore');
  }

  /** Rejected in both versions: only what is kept of the element changes, and its review state. */
  private async restoreRejected(r: Restoring, out: Outcome, then: HistoryItem, now: HistoryItem): Promise<void> {
    if (changedContent(then, now).length === 0) return refuse(out, nothingToChange());
    const kind = then.kind as ElementKind;
    const { key } = then;
    // Nothing is checked: the element is not in the model. Its check is the one it had
    const row = { ...then.side.row!, ...decisionOf(then.side.row!.reviewStatus, r.person.id) };
    out.changes.push(changeOf(then, r.lineageId, now, { fragment: null, row }));
    if (this.heldByAnother(r, kind, key)) return refuse(out, refuseTakenName(kind, key));
    const kept = (item: HistoryItem) => ({ document: r.document, rejected: [item.side.row!.proposal as ElementProposal] });
    if (!(await this.mayChange(r, out, kept(now), kept(then)))) return;
    if (r.dryRun) return;
    const stored = await runBulkTransaction(this.prisma, async (tx) => withModelHistory(tx, r.id, this.metaOf(r), async () => {
      const bumped = await tx.semanticModel.updateMany({ where: { id: r.id, modelVersion: r.version }, data: { modelVersion: { increment: 1 } } });
      if (bumped.count === 0) throwStaleModelVersion();
      const own = await tx.semanticModelElement.findFirstOrThrow({ where: { semanticModelId: r.id, kind, key: now.key, inModel: false }, select: { id: true } });
      const written = await tx.semanticModelElement.update({ where: { id: own.id }, data: { ...rowData(row), key } });
      await tx.auditEvent.create({ data: this.auditRow(r, this.auditOf(r, kind, null), written.id) });
      return written;
    }));
    announceModelChange(this.events, r.id, r.person.id);
    const fragment = keptFragment(then)!;
    const dataset = (then.side.row!.proposal as ElementProposal).dataset ?? null;
    Object.assign(out, { element: { ...recheckedElement(stored, fragment, dataset), fragment }, written: true });
  }

  // ------------------------------------------ model root, domains, context

  /** The model's own properties, or its domains with their assignments: a document with only that part as it was. */
  private async restoreDocumentPart(r: Restoring, out: Outcome, then: HistoryItem): Promise<void> {
    const now = r.current.items.get(r.lineageId);
    if (!now || !then.side.fragment) return refuse(out, absent(now));
    const fragment = then.kind === 'domains' ? this.domainsNow(r, then, out) : rootWithListsOf(then.side.fragment, now.side.fragment);
    const side = { fragment, row: null };
    if (changedFields(then.kind, now.side, side).length === 0) return refuse(out, nothingToChange());
    out.changes.push(changeOf(then, r.lineageId, now, side));

    const state: HistoryState = { items: new Map(r.current.items).set(r.lineageId, { ...now, side }), order: r.current.order };
    let checked: CheckedOssieDocument;
    try {
      checked = this.elements.checkForStore(r.id, documentFromState(state), 'this restore');
    } catch (error) {
      const refused = refusalOf(error);
      if (!refused) throw error;
      return refuse(out, refused);
    }
    if (!(await this.mayChange(r, out, { document: r.document, rejected: [] }, { document: checked.document, rejected: [] }))) return;
    await this.tellOutOfDate(r, out, checked.document);
    if (r.dryRun) return;
    await runBulkTransaction(this.prisma, async (tx) => withModelHistory(tx, r.id, this.metaOf(r), async () => {
      await this.elements.storeDocument(tx, r.id, r.version, checked);
      await tx.auditEvent.create({ data: this.auditRow(r, this.auditOf(r, then.kind, null), null) });
    }));
    announceModelChange(this.events, r.id, r.person.id);
    out.written = true;
  }

  /** The domains of the older version, with its assignments to the datasets that are still there, under their names today. */
  private domainsNow(r: Restoring, then: HistoryItem, out: Outcome): Obj {
    const { domains, assignments } = then.side.fragment as unknown as DomainsFragment;
    const lineageOf = new Map([...r.target.items].flatMap(([id, i]) => (i.kind === 'dataset' && i.side.fragment ? [[i.key, id] as const] : [])));
    const kept = assignments.flatMap((a) => {
      const now = r.current.items.get(lineageOf.get(a.dataset) ?? '');
      if (now && now.side.fragment !== null) return [{ ...a, dataset: now.key }];
      out.impact.warnings.push({ code: 'DATASET_GONE', message: `The dataset ${a.dataset} is not in the model, so its domain is left out`, details: { dataset: a.dataset } });
      return [];
    });
    return { domains, assignments: kept.sort((a, b) => (a.dataset < b.dataset ? -1 : 1)) };
  }

  /** A part that the older version did not have: the context of that version comes back, unless it had none. */
  private async contextWithoutPart(r: Restoring, out: Outcome, now: HistoryItem | undefined): Promise<void> {
    if (now?.kind === 'context' && (r.target.order.context ?? []).length > 0) return this.restoreContext(r, out);
    out.refusals.push(absent(now));
  }

  private async restoreContext(r: Restoring, out: Outcome): Promise<void> {
    const then = contextFromState(r.target);
    const now = contextFromState(r.current);
    const contentOf = (parts: typeof then) => JSON.stringify(parts.map((p) => [p.kind, p.title, p.blob, p.file?.fileName, p.file?.sha256, p.file?.readStatus, p.file?.readCode]));
    if (contentOf(then) === contentOf(now)) return refuse(out, nothingToChange());
    for (const { lineageId } of then) {
      const [item, own] = [r.target.items.get(lineageId)!, r.current.items.get(lineageId)];
      if (!own || changedFields('context', own.side, item.side).length > 0) out.changes.push(changeOf(item, lineageId, own, item.side));
    }
    for (const { lineageId } of now) {
      const item = r.current.items.get(lineageId)!;
      if (!r.target.items.has(lineageId)) out.changes.push(changeOf(item, lineageId, item, null));
    }
    const texts = await getBlobs(this.prisma, r.id, then.map((p) => p.blob));
    if (then.some((p) => !texts.has(p.blob))) return refuse(out, refusal('HISTORY_UNREADABLE', 'A text of the context is no longer stored'));
    if (r.dryRun) return;
    const parts = then.map((p) => ({ ...(p.elementId ? { id: p.elementId } : {}), kind: p.kind, title: p.title, text: texts.get(p.blob)!, file: p.file ?? null })) as ContextPartInput[];
    const lineages = new Map(then.flatMap(({ lineageId }) => (r.current.items.has(lineageId) ? [] : [[lineageKey({ kind: 'context', key: r.target.items.get(lineageId)!.key }), lineageId] as const])));
    out.written = await this.context.restore(r.id, parts, r.version, r.person.id, { history: { ...this.metaOf(r), lineages }, audit: this.auditOf(r, 'context', null) });
  }

  // --------------------------------------------------------------- helpers

  /** Whether the person may make this change; the refusal goes into `out`. */
  private async mayChange(r: Restoring, out: Outcome, before: ModelSide, after: ModelSide): Promise<boolean> {
    try {
      await this.connections.assertMayChange(r.person, r.sources, before, after);
      return true;
    } catch (error) {
      const refused = refusalOf(error);
      if (!refused) throw error;
      refuse(out, refused);
      return false;
    }
  }

  private async tellOutOfDate(r: Restoring, out: Outcome, document: unknown): Promise<void> {
    const { ontologies, hidden } = await ontologiesOutOfDate(this.prisma, r.id, document, { person: r.person, access: this.connections.access });
    out.impact.ontologiesOutOfDate = ontologies;
    out.impact.hidden = { ...out.impact.hidden, ontologiesOutOfDate: hidden };
  }

  private metaOf(r: Restoring): ModelChangeMeta {
    return { guard: this.connections.guard(r.person), action: 'restored', actorUserId: r.person.id, restoredFromVersion: r.from, reason: r.reason };
  }

  private auditOf(r: Restoring, kind: string, checkStatus: string | null): PreparedWrite['audit'] {
    return {
      action: 'semantic_model.restored',
      meta: (elementId) => ({ semanticModelId: r.id, fromVersion: r.from, modelVersion: r.version + 1, elementIds: elementId ? [elementId] : [], kind, checkStatus }),
    };
  }

  private auditRow(r: Restoring, audit: PreparedWrite['audit'], elementId: string | null): Prisma.AuditEventUncheckedCreateInput {
    return { actorUserId: r.person.id, action: audit.action, targetType: 'semantic_model', targetId: r.id, meta: audit.meta(elementId) as Prisma.InputJsonValue };
  }

  /** What uses the element as it is and as it will be: both lose or change something. */
  private async usersOf(r: Restoring, document: Obj, kind: string, key: string, keyNow: string | null): Promise<ElementUsersImpact> {
    const target = { semanticModelId: r.id, sources: r.sources };
    const lists = [
      ...(keyNow === null ? [] : [await readElementUsers(this.prisma, { ...target, model: r.document }, { kind, key: keyNow })]),
      await readElementUsers(this.prisma, { ...target, model: document }, { kind, key }),
    ];
    const { verifiedQueries, concepts, hidden } = await visibleUsers(this.connections.access, r.person, {
      verifiedQueries: [...new Map(lists.flatMap((l) => l.verifiedQueries).map((q) => [q.id, q])).values()],
      concepts: [...new Map(lists.flatMap((l) => l.concepts).map((c) => [`${c.ontologyId}:${c.name}`, c])).values()],
    });
    return { verifiedQueries, concepts: concepts.map((c) => ({ ...c, effect: 'mapping_affected' as const })), hidden: { ...NONE_HIDDEN, ...hidden } };
  }

  private async withTexts(id: string, changes: RestoreChange[]): Promise<RestoreChange[]> {
    const withText = await contextTexts(this.prisma, id, changes.filter((c) => c.kind === 'context').flatMap((c) => [c.before, c.after]));
    return changes.map((c) => (c.kind === 'context' ? { ...c, before: withText(c.before), after: withText(c.after) } : c));
  }
}

const refuse = (out: Outcome, reason: RestoreRefusal): void => {
  out.refusals.push(reason);
};

const nothingToChange = () => refusal('RESTORE_NOTHING_TO_CHANGE', 'The element is already as it was in that version');

const absent = (now: HistoryItem | undefined) =>
  refusal(
    'RESTORE_ELEMENT_ABSENT',
    now && now.side.fragment !== null && ELEMENT_KINDS.includes(now.kind)
      ? 'The element was not in the model in that version. Reject it to take it out of the model'
      : 'The element was not in the model in that version',
  );

/** What a rejected element left. */
const keptFragment = (item: HistoryItem): Obj | null => (item.side.row?.proposal as Partial<ElementProposal> | null)?.fragment ?? null;

/** What differs, but for the check alone: it says how the element fared, not what it is. */
const changedContent = (then: HistoryItem, now: HistoryItem): ChangedField[] => changedFields(then.kind, now.side, then.side).filter((f) => f !== 'check_status');

/** `after` is null for an element that the restore removes. As the version will list it: only a changed element has `fields`. */
const changeOf = ({ kind, key, parentLineageId }: HistoryItem, lineageId: string, now: HistoryItem | undefined, after: ElementSide | null): RestoreChange => ({
  kind,
  lineageId,
  parentLineageId,
  key,
  previousKey: now && now.key !== key ? now.key : null,
  change: !after ? 'removed' : now ? 'changed' : 'added',
  fields: now && after ? changedFields(kind, now.side, after) : [],
  before: now?.side ?? null,
  after,
});

const decided = (status: string) => status === 'accepted' || status === 'rejected';

/** Who restores a decision is who decides it now. */
const decisionOf = (reviewStatus: string, userId: string) => ({
  decidedByUserId: decided(reviewStatus) ? userId : null,
  decidedAt: decided(reviewStatus) ? new Date().toISOString() : null,
});

/** The row a restored element gets: its old review state, unless its check failed, and the check that ran now. */
function restoredRow(then: ElementRowSide | null, userId: string, check: CandidateCheck, doubted: boolean): ElementRowSide | null {
  if (!then) return null;
  const reviewStatus = doubted ? 'needs_review' : then.reviewStatus;
  return {
    ...then,
    inModel: true,
    reviewStatus,
    checkStatus: check.status,
    reasonCode: check.reasonCode,
    evidence: { ...check.evidence, recheckedAt: new Date().toISOString() },
    ...decisionOf(reviewStatus, userId),
  };
}

/** A field that comes back with its dataset, whose check looked for its column too. A metric of the dataset waits for its own check. */
function childRow(item: HistoryItem, userId: string): ElementRowSide | null {
  const { row } = item.side;
  if (!row) return null;
  const check = item.kind === 'metric' ? { checkStatus: 'not_checked', reasonCode: null, evidence: {} } : {};
  return { ...row, ...check, inModel: true, ...decisionOf(row.reviewStatus, userId) };
}

/** The row of an element whose texts come back: its old review state, with the check of today. */
const rowOfTexts = (then: ElementRowSide | null, userId: string): ElementRowSide | null =>
  then && { ...then, inModel: true, ...decisionOf(then.reviewStatus, userId) };

/** What the row says of the check of an element. */
const checkOf = ({ side: { row } }: HistoryItem): CandidateCheck => ({
  status: (row?.checkStatus ?? 'not_checked') as CandidateCheck['status'],
  reasonCode: row?.reasonCode ?? null,
  evidence: (row?.evidence ?? {}) as Obj,
});

/** An older state of an element with the check it has now: in its row, and in the extension of a relationship. */
function withCheckOf(then: HistoryItem, now: HistoryItem): HistoryItem {
  const { row, fragment } = then.side;
  const copy = structuredClone(fragment);
  if (then.kind === 'relationship' && copy) {
    const stored = now.side.fragment;
    setKnectaValues(copy, { check_status: knectaValue(stored, 'check_status'), cardinality: knectaValue(stored, 'cardinality') });
  }
  const own = now.side.row;
  return { ...then, side: { fragment: copy, row: row && own ? { ...row, checkStatus: own.checkStatus, reasonCode: own.reasonCode, evidence: own.evidence } : row } };
}

const rowData = ({ proposal, evidence, ...row }: ElementRowSide): Prisma.SemanticModelElementUncheckedUpdateManyInput => ({
  ...(row as Pick<Prisma.SemanticModelElementUncheckedUpdateManyInput, 'origin' | 'reviewStatus' | 'checkStatus'>),
  proposal: proposal === null ? Prisma.DbNull : (proposal as Prisma.InputJsonValue),
  evidence: evidence as Prisma.InputJsonValue,
});

function writeProof(relationship: Obj, check: CandidateCheck): void {
  const { cardinality } = check.evidence;
  setKnectaValues(relationship, { check_status: check.status, cardinality: cardinality ?? knectaValue(relationship, 'cardinality') });
}

function relationshipWithProof(kind: string, fragment: Obj, check: CandidateCheck): Obj {
  if (kind !== 'relationship') return fragment;
  const copy = structuredClone(fragment);
  writeProof(copy, check);
  return copy;
}

function checkWarnings(check: CandidateCheck, doubted: boolean): RestoreWarning[] {
  const details = { reasonCode: check.reasonCode };
  if (check.status === 'failed') {
    return [{ code: 'CHECK_FAILED', message: doubted ? 'Its check failed, so the element needs a review' : 'Its check failed', details }];
  }
  if (check.status === 'passed' || check.reasonCode === 'computed_field') return [];
  return [{ code: 'CHECK_NOT_RUN', message: 'The check could not run, so nobody knows whether the element works today', details }];
}

const LISTS = ['datasets', 'relationships', 'metrics'] as const;

/** The older properties of the model with the lists it has now: entries without a name are kept in them. */
function rootWithListsOf(then: Obj, now: Obj | null): Obj {
  const out = structuredClone(then);
  const [def, own] = [definitionOf(out) as Obj | null, definitionOf(now) as Obj | null];
  if (!def || !own) return out;
  for (const list of LISTS) {
    if (own[list] === undefined) delete def[list];
    else def[list] = structuredClone(own[list]);
  }
  return out;
}
