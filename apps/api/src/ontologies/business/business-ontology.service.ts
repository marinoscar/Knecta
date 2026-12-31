import type { DocumentImported, ImportOutdated } from './document/ontology-document-write';
import {
  BadRequestException,
  ConflictException,
  HttpException,
  HttpStatus,
  Injectable,
  Logger,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { randomUUID } from 'crypto';
import { load } from 'js-yaml';
import { itemNotFound } from '../../access/access-items';
import { yieldToEventLoop } from '../../common/utils/yield-to-event-loop';
import {
  businessStateOf,
  conceptIds,
  connectedAfter,
  firstLayerVersion,
  recordBusinessWrite,
  type BusinessWrite,
  type BusinessWriteHistory,
} from '../../change-history/business-history';
import { readReferenceHistory } from '../../change-history/business-references';
import { hasElement, versionsAfter } from '../../change-history/change-reads';
import { loadState } from '../../change-history/change-store';
import { deriveStatus, type MappingStatus } from './mapping-status';
import { buildMappings, type MappingItem } from './mapping-suggestions/mapping-builder';
import type { ChangeItemData, ConnectedModel } from '../../change-history/change-types';
import { answered, elementNotFound } from '../../change-history/history-read.service';
import { versionViewOf, type HistoryVersionView, type RestoreChange } from '../../change-history/history-view';
import { RateLimiter } from '../../oauth/rate-limiter';
import { PrismaService } from '../../prisma/prisma.service';
import { isRunning, ONTOLOGY_BUILDING } from '../build/ontology-build.service';
import {
  changesOf,
  countsOf,
  impactOf,
  planElementRestore,
  planLayerRestore,
  RestoreRefused,
  type RestoreCounts,
  type RestoredRow,
  type RestoreImpact,
  type RestorePlan,
  type RestoreRefusal,
} from './business-restore';
import { composedConcept, composeEdit, ComposeInvalid, composeNew, layerContext, withoutRelationship, type ComposeBody, type ComposedConcept, type Composition } from './business-compose';
import type {
  ConceptDocument,
  ConceptMapping,
  MappingDocument,
  OntologyDocument,
  Problem,
  RelationshipRowData,
  ConceptMappingRowData,
  ConceptRowData,
} from './business.types';
import { KNECTA_ANNOTATION } from './business.types';
import {
  chooseDataLinks,
  conceptsLosingData,
  dataLinkReport,
  judgeMappings,
  linksLeftOut,
  workbookModelFacts,
  type DataLinkChoice,
  type DataLinkReport,
  type JudgedLink,
} from './data-links';
import { mappingFacts, takeExportFacts, type ExportFacts } from './file-facts';
import { hereModel, type MaySeeSemanticModel } from './here-model';
import { conceptMappingToRow, conceptToRow, ontologyToBusinessModelRow } from './business-rows';
import { overlayOntology, renamedDomainsOf, type OntologyOverlayResult } from './excel/ontology-overlay';
import type { OntologyWorkbookWrite, OntologyWorkbookWritten } from './excel/ontology-workbook-write';
import { seedDescriptionHash, seededDescriptionState } from './business-seed';
import { isValid, validateBusinessModel } from './business-validator';
import {
  annotateProblems,
  conceptReferences,
  diffLayersYielding,
  mergeMappings,
  mergeOntology,
  renameConcept,
  type BusinessProblem,
  type LayerDiff,
} from './business-edit';
import {
  BusinessOntologyReadService,
  composeError,
  describeConcept,
  findConcept,
  mappingDocumentOf,
  type BusinessLayer,
  type ComposedConceptRead,
  type ConceptDetail,
} from './business-ontology-read.service';
import { assertNotDeleting, lockUnlessDeleting, ONTOLOGY_DELETING } from '../deletion/deletion-guard';
import { assertHasSemanticModel } from '../no-semantic-model';
import { BusinessProjectionService } from './business-projection.service';
import {
  MAX_DOMAIN_ASSIGN_CONCEPTS,
  MAX_DOMAIN_DESCRIPTION_LENGTH,
  cleanDomainName,
  conceptDomain,
  domainChanges,
  existingSpelling,
  keepDomains,
  listDocumentDomains,
  listedDomains,
  sameDomain,
  withDomain,
  withListedDomains,
  type DomainChanges,
  type DomainCount,
  type ListedDomain,
  isListedDomain,
} from './business-domains';
import { RequestTimedOutException, commitWithinBudget, requestBudgetSignal, transactionLimits, waitWithinBudget } from '../../common/request-budget';
import { isTransactionTimeout } from '../../semantic-models/elements/element-batch';

type Origin = 'seeded' | 'user' | 'import';

/** Lets the caller refuse a write in its own transaction, once the ontology is locked: what it throws rolls everything back. */
export type ConfirmWrite = (tx: Prisma.TransactionClient) => Promise<void>;

/** The state a write produces, before validation. */
interface Mutation {
  ontology: OntologyDocument;
  mappings: ConceptMapping[];
  /** Old name -> new name. */
  renames?: Record<string, string>;
  /** Validate against this mapping document instead of one rebuilt from `mappings` (import). */
  mappingDocument?: unknown;
  /** Names the problems of a single-concept write are reported against. */
  focus?: string;
  /**
   * Concepts of which only the description changes (#1139), with the hash of
   * the new text: their relationships and mapping are not written again, and
   * the hash is stored as their seed record.
   */
  descriptionOnly?: Map<string, string>;
  /**
   * The write says itself which domains remain (#1291): a rename or removal of
   * a domain, a replace import. Without it the write path keeps every domain.
   */
  dropsDomains?: boolean;
  /**
   * A restore (#1169): the row of every concept, with the origin and review
   * status it had, and the concepts to write. `renames` is not used then.
   */
  restored?: { rows: Map<string, RestoredRow>; diff: LayerDiff };
  /** What only the mutation can tell change history: the domains a workbook renamed (#1319). */
  history?: Pick<BusinessWriteHistory, 'renamedDomains'>;
}

interface WriteOptions {
  userId: string | null;
  /** What change history says about this write (#1165); not used in a dry run. */
  history: BusinessWriteHistory;
  /** Origin of concepts this write adds. */
  origin: Origin;
  /** Review status of concepts this write adds. */
  reviewStatus: 'draft' | 'reviewed';
  dryRun?: boolean;
  /** Write no version when neither a concept, a mapping nor the root record changes. */
  skipUnchanged?: boolean;
  /** Expected layer version (If-Match on import). */
  expectedLayerVersion?: number;
  /** The semantic model the documents were built from; read with the layer when absent. */
  semanticModel?: unknown;
  /** The `version` of the ontology document a person gave (import), which the mutation drops. */
  givenVersion?: { version: unknown };
  /** Last in the transaction, with the ontology locked. */
  confirm?: ConfirmWrite;
  /** The deterministic seed adds these concepts: the hash of each description is stored with it (#1139). */
  recordSeedDescriptions?: boolean;
  /** Answer with `domains`: the domains after the write and what it changed of them. */
  reportDomains?: boolean;
  /** The error for a result that is not valid; a 422 with `problems` when absent. */
  invalid?: (problems: BusinessProblem[]) => Error;
}

/** `POST /history/:version/restore` and `.../elements/:lineageId/restore`. */
export interface RestoreRequest {
  dryRun?: boolean;
  reason?: string;
}

export interface ElementRestoreRequest extends RestoreRequest {
  /** Bring back the relationships of other concepts that named a deleted concept (default). */
  includeReferences?: boolean;
}

interface RestorePreview {
  canRestore: boolean;
  refusals: RestoreRefusal[];
  fromVersion: number;
  nextVersion: number;
  impact: RestoreImpact;
}

export interface ElementRestorePreview extends RestorePreview {
  changes: RestoreChange[];
  changesTotal: number;
}

export interface LayerRestorePreview extends RestorePreview {
  /** The versions after the chosen one, newest first. */
  undone: HistoryVersionView[];
  undoneTotal: number;
  counts: RestoreCounts;
}

export interface ElementRestored {
  version: number;
  element: Pick<ChangeItemData, 'lineageId' | 'kind' | 'key'>;
  impact: RestoreImpact;
}

export interface LayerRestored {
  version: number;
  counts: RestoreCounts;
  impact: RestoreImpact;
}

/** Most versions a dry run lists as undone. */
const MAX_UNDONE = 50;

/** Most concept names in the audit row of a restore; `counts` has all of them. */
const MAX_AUDITED_NAMES = 100;

/**
 * The row version of a concept that a restore adds again. It has no seed
 * record, and at version 1 `refresh_descriptions` with `includeUnrecorded`
 * would take it for an untouched one and write over its text.
 */
const RESTORED_CONCEPT_VERSION = 2;

const BUILD_SELECT = { status: true, build: { select: { kind: true, status: true } } } satisfies Prisma.OntologySelect;

/** What a restore did, or in a dry run (`preview`) would do; `plan` is null when it was refused before it was worked out. */
type RestoreOutcome = { impact: RestoreImpact; layerVersion: number } & (
  | { preview: Omit<RestorePreview, 'impact'>; plan: RestorePlan | null }
  | { preview: null; plan: RestorePlan }
);

const NO_IMPACT: RestoreImpact = { check: null, dependents: [], verifiedQueries: [], concepts: [], ontologiesOutOfDate: [], warnings: [] };

const refused = ({ code, message, details }: RestoreRefusal): HttpException =>
  new HttpException({ code, message, ...(details ? { details } : {}) }, code === 'RESTORE_INVALID' ? HttpStatus.UNPROCESSABLE_ENTITY : HttpStatus.CONFLICT);

const invalidRefusal = (problems: BusinessProblem[]): RestoreRefusal => {
  const errors = problems.filter((p) => p.severity === 'error');
  return {
    code: 'RESTORE_INVALID',
    message: `The business model would not be valid: ${errors.length} error${errors.length === 1 ? '' : 's'}`,
    details: { problems: errors },
  };
};

function assertNotBuilding(ontology: Prisma.OntologyGetPayload<{ select: typeof BUILD_SELECT }> | null): void {
  if (ontology && isRunning(ontology)) {
    throw new RestoreRefused({ code: ONTOLOGY_BUILDING, message: 'The ontology is being built. Restore when the build has ended.' });
  }
}

const staleLayer = (currentVersion: number) =>
  new ConflictException({ message: 'The business model changed since it was read', details: { reason: 'stale', currentVersion } });

/** The refusal an error of a restore stands for; null for one that a dry run answers as an error too. */
function refusalOf(error: unknown): RestoreRefusal | null {
  if (error instanceof RestoreRefused) return error.refusal;
  const body = error instanceof HttpException ? (error.getResponse() as Partial<RestoreRefusal>) : null;
  return body && (body.code === ONTOLOGY_DELETING || body.code === 'HISTORY_UNREADABLE') ? refusal(body as RestoreRefusal) : null;
}
const refusal = ({ code, message, details }: RestoreRefusal): RestoreRefusal => ({ code, message, ...(details ? { details } : {}) });

/** A layer as a write left it, for the answer to that write. */
type WrittenLayer = Pick<BusinessLayer, 'ontology' | 'model' | 'document' | 'mappings'>;

export interface WriteResult {
  dryRun: boolean;
  diff: LayerDiff;
  /** Warnings (and, in a dry run, errors). */
  problems: BusinessProblem[];
  valid: boolean;
  /** Layer version after the write (unchanged in a dry run). */
  layerVersion: number;
  /** With `skipUnchanged`: nothing differs from the stored layer, and nothing was written. */
  unchanged?: boolean;
  /** With `reportDomains`: the domains as they are after the write, and what it changes of them. */
  domains?: { list: DomainCount[]; changes: DomainChanges };
}

/** `POST /import`: the diff by concept name, the domain names it changes, the problems and the layer version. */
export type ImportResult = Omit<WriteResult, 'diff' | 'domains' | 'unchanged'> &
  LayerDiff & {
    domains: DomainChanges;
    dataLinks: DataLinkReport;
    outdated: ImportOutdated | null;
    /** Removed concepts that had data here. */
    losingData: string[];
  };

/** What `importDocuments` answers: the job's view with the whole answer of `POST /import`. */
export type ImportedDocuments = Omit<DocumentImported, 'result'> & { result: ImportResult };

export interface ConceptWriteResult {
  concept: ConceptDetail;
  warnings: BusinessProblem[];
  layerVersion: number;
}

/** `POST /concepts/compose` and `PUT /concepts/:name/compose`. */
export interface ComposeResult extends ComposedConceptRead {
  /** Concepts created by name only, to relate this one to. */
  createdConcepts: string[];
}

export interface ImportRequest {
  mode: 'replace' | 'merge';
  dryRun?: boolean;
  /** Ossie ontology document: an object, or YAML/JSON text. */
  ontology: unknown;
  /** Optional Ossie mapping document: an object, or YAML/JSON text. */
  mapping?: unknown;
  /** What to do with the links that fit. Absent: left out when the file is of another semantic model. */
  dataLinks?: DataLinkChoice;
  /** For change history only. */
  fileName?: string;
  /** Import a file exported before the layer's last changes. */
  acceptOutdated?: boolean;
}

/** What only code decides about an import: no request body can set it. */
export interface ImportOptions {
  /** The file's data links replace those stored: a benchmark pack's curated layer over the seed's. */
  replaceData?: boolean;
}

export interface ValidateRequest {
  ontology?: unknown;
  mapping?: unknown;
  concept?: unknown;
  conceptMapping?: unknown;
  /** With `concept`: the stored name it replaces (a rename). */
  originalName?: string;
}

/** `POST /mappings/apply`. */
export interface ApplyMappingsResult {
  layerVersion: number;
  connected: number;
  concepts: Array<{ name: string; status: MappingStatus | null }>;
}

const namesInMessage = (names: string[]) => names.slice(0, 5).join(', ') + (names.length > 5 ? ` and ${names.length - 5} more` : '');

/** `POST /domains` and `/domains/*`: the layer version after the write and the domains as they now are. */
export interface DomainWriteResult {
  layerVersion: number;
  /** Concepts whose domain changed. */
  changed: number;
  domains: DomainCount[];
}

/** What one domain write does: the domain each concept gets, and the new list. */
interface DomainPlan {
  /** Per concept: the domain it gets; `null` clears it, `undefined` leaves it. */
  of?: (concept: ConceptDocument) => string | null | undefined;
  list?: ListedDomain[];
  drops?: boolean;
}

/** Thrown inside a transaction when another write changed the layer first. */
class LayerConflict extends Error {}

/** Thrown inside a transaction when the body of an edit says what is stored: nothing is written, and there is no version. */
class NothingToChange extends Error {}

/** JSON with the keys of every object sorted, to compare two documents. */
const stableJson = (value: unknown): string =>
  JSON.stringify(value, (_, v) => (isObject(v) ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => (a < b ? -1 : 1))) : v));

const isUnchanged = (diff: LayerDiff, before: OntologyDocument, after: OntologyDocument): boolean =>
  diff.added.length + diff.changed.length + diff.removed.length === 0 &&
  stableJson(ontologyToBusinessModelRow(before)) === stableJson(ontologyToBusinessModelRow(after));

/** A workbook import that is not written: a row or the resulting documents have an error. */
export class WorkbookRefused extends Error {
  override readonly name = 'WorkbookRefused';
}

/** SQLSTATE of a unique violation in a raw statement (Prisma reports P2010 for every one of those). */
const UNIQUE_VIOLATION = '23505';

const TX_OPTIONS = { maxWait: 10_000, timeout: 60_000 };

/** Rows (concepts and relationships) written per batch, so neither the heap nor the database engine holds a whole layer of rows (#712). */
const WRITE_BATCH_ROWS = 1000;

function clone<T>(v: T): T {
  return v === undefined ? v : (JSON.parse(JSON.stringify(v)) as T);
}

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/** The `version` of a whole ontology document given by a person, for the validator to require. */
function givenVersionOf(ontology: unknown): { version: unknown } {
  return { version: isObject(ontology) ? ontology.version : undefined };
}

function json(v: unknown): Prisma.InputJsonValue | typeof Prisma.DbNull {
  return v === null || v === undefined ? Prisma.DbNull : (v as Prisma.InputJsonValue);
}

// ---------------------------------------------------------------------------
// Bulk inserts (#712). One JSON parameter per batch instead of a bound
// parameter per value: `createMany` of a 42,000-concept layer spent most of
// the seed's transaction binding values in the database engine. The columns
// must match the four models in schema.prisma; the names in the JSON are the
// Prisma field names. A new column with a default needs no change here.
// ---------------------------------------------------------------------------

interface InsertedConcept extends ConceptRowData, Partial<Pick<WriteOptions, 'origin' | 'reviewStatus'>> {
  id: string;
  position: number;
  seedDescriptionHash: string | null;
  version?: number;
}

/** `by` gives the origin and review status of the rows that have none of their own: only those of a restore do. */
function insertConceptsSql(
  ontologyId: string,
  by: Pick<WriteOptions, 'userId' | 'origin' | 'reviewStatus'>,
  rows: InsertedConcept[],
): Prisma.Sql {
  return Prisma.sql`
    INSERT INTO ontology_concepts (
      id, ontology_id, name, type, description, extends, identify_by, derived_by, requires, iri, annotations, domain, display_name,
      synonyms, position, seed_description_hash, origin, review_status, version, created_by_user_id, updated_by_user_id, updated_at)
    SELECT
      r.id, ${ontologyId}::uuid, r.name, r.type, r.description, r.extends, r."identifyBy", r."derivedBy", r.requires, r.iri, r.annotations,
      r.domain, r."displayName", r.synonyms, r.position, r."seedDescriptionHash",
      COALESCE(r.origin, ${by.origin})::"BusinessConceptOrigin", COALESCE(r."reviewStatus", ${by.reviewStatus})::"BusinessReviewStatus",
      COALESCE(r.version, 1),
      ${by.userId}::uuid, ${by.userId}::uuid, now()
    FROM jsonb_to_recordset(${JSON.stringify(rows)}::text::jsonb) AS r(
      id uuid, name text, type "BusinessConceptType", description text, extends text[], "identifyBy" text[], "derivedBy" text[],
      requires text[], iri text, annotations jsonb, domain text, "displayName" text, synonyms text[], position int,
      "seedDescriptionHash" text, origin text, "reviewStatus" text, version int)`;
}

function insertRelationshipsSql(
  ontologyId: string,
  userId: string | null,
  rows: Array<RelationshipRowData & { id: string; conceptId: string }>,
): Prisma.Sql {
  return Prisma.sql`
    INSERT INTO ontology_concept_relationships (
      id, concept_id, ontology_id, name, description, roles, multiplicity, verbalizes, derived_by, requires, iri, annotations, position,
      created_by_user_id, updated_by_user_id, updated_at)
    SELECT
      r.id, r."conceptId", ${ontologyId}::uuid, r.name, r.description, r.roles, r.multiplicity, r.verbalizes, r."derivedBy", r.requires,
      r.iri, r.annotations, r.position, ${userId}::uuid, ${userId}::uuid, now()
    FROM jsonb_to_recordset(${JSON.stringify(rows)}::text::jsonb) AS r(
      id uuid, "conceptId" uuid, name text, description text, roles jsonb, multiplicity "BusinessMultiplicity", verbalizes text[],
      "derivedBy" text[], requires text[], iri text, annotations jsonb, position int)`;
}

function insertMappingsSql(
  ontologyId: string,
  userId: string | null,
  rows: Array<ConceptMappingRowData & { id: string; conceptId: string }>,
): Prisma.Sql {
  return Prisma.sql`
    INSERT INTO ontology_concept_mappings (
      id, concept_id, ontology_id, object_mappings, link_mappings, created_by_user_id, updated_by_user_id, updated_at)
    SELECT r.id, r."conceptId", ${ontologyId}::uuid, r."objectMappings", r."linkMappings", ${userId}::uuid, ${userId}::uuid, now()
    FROM jsonb_to_recordset(${JSON.stringify(rows)}::text::jsonb) AS r(
      id uuid, "conceptId" uuid, "objectMappings" jsonb, "linkMappings" jsonb)`;
}

/** The layer a mutation leaves, without the semantic model: the answer to a write does not check against it. */
function writtenLayer(layer: BusinessLayer, m: Mutation): WrittenLayer {
  const { semanticModel: _model, ...ontology } = layer.ontology;
  return { ontology, model: layer.model, document: m.ontology, mappings: m.mappings };
}

/** `If-Match` value: `3`, `"3"` or `W/"3"`. Undefined when absent; 400 when unreadable. */
export function parseIfMatch(header: string | undefined): number | undefined {
  if (header === undefined || header === '') return undefined;
  const m = /^\s*(?:W\/)?"?(\d+)"?\s*$/.exec(header);
  if (!m) {
    throw new HttpException({ message: 'If-Match must be the concept version, for example "3"' }, HttpStatus.BAD_REQUEST);
  }
  return Number(m[1]);
}

/**
 * Writes of the business layer (epic #202, BO.4). Only
 * BusinessOntologyController calls the write methods, and only `seed` is
 * left for the seed of BO.5; apps/api/test/architecture/business-ontology.spec.ts
 * enforces it. Every write:
 *
 * 1. loads the whole layer in one transaction,
 * 2. builds the resulting ontology and mapping documents,
 * 3. validates the whole result (422 with `problems` on any error),
 * 4. writes only the concepts that changed, bumps their version and the
 *    layer version (optimistic: a concurrent write gives 409), and stores
 *    the version in change history (#1165),
 * 5. after commit, audits (ids, names and counts only) and refreshes the
 *    graph projection.
 */
@Injectable()
export class BusinessOntologyService {
  private readonly logger = new Logger(BusinessOntologyService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly reader: BusinessOntologyReadService,
    private readonly projection: BusinessProjectionService,
  ) {}

  // -------------------------------------------------------------------------
  // Concepts
  // -------------------------------------------------------------------------

  /** `POST /concepts`. 409 when the name exists; 422 with problems. */
  async createConcept(ontologyId: string, body: unknown, userId: string): Promise<ConceptWriteResult> {
    const name = isObject(body) && typeof body.name === 'string' ? body.name : undefined;
    const written: { layer?: WrittenLayer } = {};
    const result = await this.write(ontologyId, { userId, history: { action: 'concept_added' }, origin: 'user', reviewStatus: 'reviewed' }, (layer) => {
      if (name !== undefined && layer.concepts.some((c) => c.name === name)) {
        throw new ConflictException({ message: `A concept named "${name}" already exists`, details: { reason: 'exists', concept: name } });
      }
      const m: Mutation = {
        ontology: { ...layer.document, concepts: [...layer.document.concepts, body as ConceptDocument] },
        mappings: layer.mappings,
        focus: name,
      };
      written.layer = writtenLayer(layer, m);
      return m;
    });
    await this.audit(userId, 'ontology.concept_created', ontologyId, {
      ontologyId,
      concept: name,
      relationshipCount: isObject(body) && Array.isArray(body.relationships) ? body.relationships.length : 0,
    });
    return this.answerThenRefresh(ontologyId, name as string, result, written);
  }

  /**
   * `PUT /concepts/:name`. Needs the concept version (`If-Match`; 428 when
   * absent, 409 when stale). A body `name` different from the path renames
   * the concept and rewrites every reference in the same transaction.
   */
  async replaceConcept(
    ontologyId: string,
    name: string,
    body: unknown,
    expectedVersion: number | undefined,
    userId: string,
  ): Promise<ConceptWriteResult & { renamedFrom?: string; rewritten: string[] }> {
    if (expectedVersion === undefined) {
      throw new HttpException(
        { message: 'If-Match with the concept version is required to replace a concept' },
        HttpStatus.PRECONDITION_REQUIRED,
      );
    }
    const newName = isObject(body) && typeof body.name === 'string' ? body.name : name;
    let rewritten: string[] = [];
    const written: { layer?: WrittenLayer } = {};
    const result = await this.write(ontologyId, { userId, history: { action: 'concept_edited' }, origin: 'user', reviewStatus: 'reviewed' }, (layer) => {
      const stored = findConcept(layer, name);
      this.checkVersion(stored.name, stored.version, expectedVersion);
      let ontology: OntologyDocument = {
        ...layer.document,
        concepts: layer.document.concepts.map((c) => (c.name === name ? (body as ConceptDocument) : c)),
      };
      let mappings = layer.mappings;
      const renames: Record<string, string> = {};
      if (newName !== name) {
        if (layer.concepts.some((c) => c.name === newName)) {
          throw new ConflictException({ message: `A concept named "${newName}" already exists`, details: { reason: 'exists', concept: newName } });
        }
        const renamed = renameConcept(ontology, mappings, name, newName);
        ontology = renamed.ontology;
        mappings = renamed.mappings;
        rewritten = renamed.rewritten.filter((n) => n !== newName);
        renames[name] = newName;
      }
      const m: Mutation = { ontology, mappings, renames, focus: newName };
      written.layer = writtenLayer(layer, m);
      return m;
    });
    await this.audit(userId, 'ontology.concept_updated', ontologyId, {
      ontologyId,
      concept: newName,
      ...(newName !== name ? { renamedFrom: name, referencesRewritten: rewritten.length } : {}),
      relationshipCount: isObject(body) && Array.isArray(body.relationships) ? body.relationships.length : 0,
    });
    const out = await this.answerThenRefresh(
      ontologyId,
      newName,
      result,
      written,
      newName !== name ? [name] : [],
    );
    return { ...out, ...(newName !== name ? { renamedFrom: name } : {}), rewritten };
  }

  /** `POST /concepts/compose` (#1230): a concept with its attributes and relationships from one form, as one version. */
  async composeConcept(ontologyId: string, body: ComposeBody, expectedLayerVersion: number | undefined, userId: string): Promise<ComposeResult> {
    return this.compose(ontologyId, null, body, expectedLayerVersion, userId);
  }

  /** `PUT /concepts/:name/compose`: changes what the form shows of a concept and nothing else. A body that changes nothing writes nothing. */
  async recomposeConcept(
    ontologyId: string,
    name: string,
    body: ComposeBody,
    expectedLayerVersion: number | undefined,
    userId: string,
  ): Promise<ComposeResult> {
    return this.compose(ontologyId, name, body, expectedLayerVersion, userId);
  }

  private async compose(
    ontologyId: string,
    name: string | null,
    body: ComposeBody,
    expectedLayerVersion: number | undefined,
    userId: string,
  ): Promise<ComposeResult> {
    if (expectedLayerVersion === undefined) {
      throw new HttpException(
        { message: 'If-Match with the layer version (from GET /business) is required to save a concept' },
        HttpStatus.PRECONDITION_REQUIRED,
      );
    }
    let done!: Omit<Composition, 'ontology' | 'mappings' | 'bodyPathOf'>;
    let view!: ComposedConcept;
    let bodyPathOf!: Composition['bodyPathOf'];
    let result: WriteResult | null = null;
    try {
      result = await this.write(
        ontologyId,
        {
          userId,
          history: { action: name === null ? 'concept_added' : 'concept_edited' },
          origin: 'user',
          reviewStatus: 'reviewed',
          expectedLayerVersion,
          invalid: (problems) =>
            new ComposeInvalid(problems.filter((p) => p.severity === 'error').map((p) => ({ ...p, path: bodyPathOf(p) }))),
        },
        (layer) => {
          if (name !== null) findConcept(layer, name);
          const from = { ontology: layer.document, mappings: layer.mappings };
          const { ontology, mappings, ...rest } = name === null ? composeNew(from, body) : composeEdit(from, name, body);
          ({ bodyPathOf, ...done } = rest);
          const concept = ontology.concepts.find((c) => c.name === done.name) as ConceptDocument;
          view = composedConcept(concept, layerContext(ontology, mappings, concept));
          if (!done.changed) throw new NothingToChange();
          return { ontology, mappings, renames: done.renames, focus: done.name };
        },
      );
    } catch (error) {
      if (!(error instanceof NothingToChange)) throw composeError(error);
    }
    if (result) {
      const renamed = name !== null && done.name !== name;
      await this.audit(userId, name === null ? 'ontology.concept_created' : 'ontology.concept_updated', ontologyId, {
        ontologyId,
        concept: done.name,
        ...(renamed ? { renamedFrom: name } : {}),
        attributeCount: view.attributes.length,
        relationshipCount: view.relationships.length,
        ...(done.createdConcepts.length > 0 ? { createdConcepts: done.createdConcepts.slice(0, MAX_AUDITED_NAMES) } : {}),
      });
      await this.refresh(ontologyId, result.diff, renamed ? [name] : []);
    }
    return { ...view, layerVersion: result?.layerVersion ?? expectedLayerVersion, createdConcepts: done.createdConcepts };
  }

  /** `DELETE /concepts/:name`. 409 with the references while another concept names it. */
  async deleteConcept(ontologyId: string, name: string, expectedVersion: number | undefined, userId: string): Promise<void> {
    const result = await this.write(ontologyId, { userId, history: { action: 'concept_deleted' }, origin: 'user', reviewStatus: 'reviewed' }, (layer) => {
      const stored = findConcept(layer, name);
      if (expectedVersion !== undefined) this.checkVersion(stored.name, stored.version, expectedVersion);
      const references = conceptReferences(layer.document, layer.mappings, name);
      if (references.length > 0) {
        const concepts = [...new Set(references.map((r) => r.concept).filter((c): c is string => !!c))].sort();
        throw new ConflictException({
          message: `"${name}" is referenced by ${concepts.length > 0 ? concepts.join(', ') : 'the ontology rules'}; remove those references first`,
          details: { reason: 'referenced', concepts, references },
        });
      }
      return {
        ontology: { ...layer.document, concepts: layer.document.concepts.filter((c) => c.name !== name) },
        mappings: layer.mappings.filter((m) => m.concept !== name),
      };
    });
    await this.audit(userId, 'ontology.concept_deleted', ontologyId, { ontologyId, concept: name });
    await this.refresh(ontologyId, result.diff);
  }

  /**
   * `PUT /concepts/:name/mapping`. The body is an Ossie concept mapping;
   * `concept` defaults to the path name and must match it. A body with
   * neither `object_mappings` nor `link_mappings` removes the mapping.
   * `If-Match` (the concept version) is optional; the concept version is
   * incremented.
   */
  async putConceptMapping(
    ontologyId: string,
    name: string,
    body: unknown,
    expectedVersion: number | undefined,
    userId: string,
  ): Promise<{ concept: string; version: number; mapping: ConceptMapping | null; warnings: BusinessProblem[]; layerVersion: number }> {
    if (!isObject(body)) {
      throw this.unprocessable([{ severity: 'error', code: 'shape', path: '', document: 'mapping', message: 'The concept mapping must be an object.' }]);
    }
    if (body.concept !== undefined && body.concept !== name) {
      throw this.unprocessable([
        { severity: 'error', code: 'shape', path: '/concept', document: 'mapping', message: `"concept" must be "${name}", the concept of this path.` },
      ]);
    }
    const remove = body.object_mappings === undefined && body.link_mappings === undefined;
    const mapping = { ...body, concept: name } as ConceptMapping;
    const result = await this.write(ontologyId, { userId, history: { action: 'mapping_edited' }, origin: 'user', reviewStatus: 'reviewed' }, (layer) => {
      const stored = findConcept(layer, name);
      if (expectedVersion !== undefined) this.checkVersion(stored.name, stored.version, expectedVersion);
      const others = layer.mappings.filter((m) => m.concept !== name);
      const mappings = remove ? others : [...others, mapping];
      // Keep concept order so problem paths are stable.
      const order = new Map(layer.document.concepts.map((c, i) => [c.name, i]));
      mappings.sort((a, b) => (order.get(a.concept) ?? 0) - (order.get(b.concept) ?? 0));
      return { ontology: layer.document, mappings, focus: name };
    });
    const objectMappingCount = Array.isArray(body.object_mappings) ? body.object_mappings.length : 0;
    const linkMappingCount = Array.isArray(body.link_mappings) ? body.link_mappings.length : 0;
    await this.audit(userId, 'ontology.mapping_updated', ontologyId, {
      ontologyId,
      concept: name,
      objectMappingCount,
      linkMappingCount,
      removed: remove,
    });
    await this.refresh(ontologyId, result.diff);
    const after = await this.reader.getConceptMapping(ontologyId, name);
    return { ...after, warnings: result.problems, layerVersion: result.layerVersion };
  }

  // -------------------------------------------------------------------------
  // Import, validate, seed
  // -------------------------------------------------------------------------

  /**
   * `POST /import`. `replace`: the imported ontology becomes the layer;
   * `merge`: imported concepts and mappings are added or replace those of the
   * same name; the rest stays. A concept that has data here keeps it, and a
   * data link that does not fit the semantic model is left out and reported
   * (OSL.8). `dryRun` returns the diff and every problem and writes nothing.
   */
  async importLayer(
    ontologyId: string,
    request: ImportRequest,
    expectedLayerVersion: number | undefined,
    userId: string,
    maySeeSemanticModel: MaySeeSemanticModel,
    options: ImportOptions = {},
  ): Promise<ImportResult> {
    return (await this.importDocuments(ontologyId, request, expectedLayerVersion, userId, maySeeSemanticModel, undefined, options)).result;
  }

  /**
   * `importLayer`, with what the background job of a file reports from. `onStep`
   * is told when the links are judged, before the save and before the graph.
   */
  async importDocuments(
    ontologyId: string,
    request: ImportRequest,
    expectedLayerVersion: number | undefined,
    userId: string,
    maySeeSemanticModel: MaySeeSemanticModel,
    onStep: (step: 'check_links' | 'save' | 'update_graph') => Promise<void> = async () => {},
    options: ImportOptions = {},
  ): Promise<ImportedDocuments> {
    const parsed = this.parseDocument(request.ontology, 'ontology');
    const mapping =
      request.mapping === undefined || request.mapping === null ? undefined : this.parseDocument(request.mapping, 'mapping');
    // What the files say about their export is taken out before anything is validated, compared or stored
    const { document: ontology, facts: annotated } = takeExportFacts(parsed);
    const fromMapping = mappingFacts(mapping);
    const facts = annotated ?? fromMapping.export;
    const dryRun = request.dryRun === true;

    let laid!: Omit<DocumentImported, 'result' | 'facts'>;
    let outdated: ImportOutdated | null = null;
    let links: JudgedLink[] = [];
    let semanticModelId: string | null = null;
    let choice: DataLinkChoice = 'use_fitting';
    const result = await this.write(
      ontologyId,
      {
        userId,
        history: { action: 'imported', ...(request.fileName ? { fileName: request.fileName } : {}) },
        origin: 'import',
        reviewStatus: 'reviewed',
        dryRun,
        skipUnchanged: true,
        expectedLayerVersion,
        givenVersion: givenVersionOf(ontology),
        reportDomains: true,
      },
      async (layer) => {
        const currentVersion = layer.model?.version ?? 0;
        const exported = facts?.ontologyId === ontologyId ? facts.layerVersion : null;
        outdated = exported !== null && exported < currentVersion ? { exportedVersion: exported, currentVersion } : null;
        if (outdated && !dryRun && request.acceptOutdated !== true) {
          throw new ConflictException({
            code: 'FILE_OUTDATED',
            message: 'The ontology changed after this file was exported. Look at the changes, then import with acceptOutdated.',
            details: outdated,
          });
        }
        semanticModelId = layer.ontology.semanticModelId ?? null;
        choice = chooseDataLinks(request.dataLinks, fromMapping.model?.id ?? null, semanticModelId);
        const hidden = semanticModelId !== null && !(await maySeeSemanticModel(semanticModelId));

        // Copies: `importMutation` edits them, and a retry starts from the request again.
        const copy = isObject(ontology) && Array.isArray(ontology.concepts) ? clone(ontology) : ontology;
        const given = options.replaceData && isObject(mapping) ? clone(mapping) : undefined;
        const m = this.importMutation(layer, copy, given, request.mode, false);
        await onStep('check_links');
        const data = options.replaceData
          ? { mappings: m.mappings, mappingDocument: m.mappingDocument, links: [], kept: [] }
          : this.importedData(layer, m, mapping, choice);
        links = data.links;
        laid = { before: layer, ontology: m.ontology, mappings: data.mappings, kept: data.kept, hidden };
        if (!dryRun) await onStep('save');
        return {
          ...m,
          mappings: data.mappings,
          mappingDocument: data.mappingDocument,
          // A replace import is the whole layer, its domain list included
          ...(request.mode === 'replace' ? { dropsDomains: true } : {}),
        };
      },
    );
    const dataLinks = dataLinkReport({
      file: fromMapping.model,
      here: await hereModel(this.prisma, semanticModelId, maySeeSemanticModel),
      links,
      hasLinks: isObject(mapping) && Array.isArray(mapping.concept_mappings) && mapping.concept_mappings.length > 0,
    });
    const losingData = Array.isArray(laid.ontology?.concepts) ? conceptsLosingData(laid.before, laid.ontology.concepts) : [];
    const { diff, domains, unchanged, ...rest } = result;
    const problems = [
      // A warning about a mapping can name a field of a model the person may not use
      ...(laid.hidden ? result.problems.filter((p) => p.document !== 'mapping' || p.severity === 'error') : result.problems),
      ...laid.kept.map((concept) => ({
        severity: 'warning' as const,
        code: 'already_connected' as const,
        path: '',
        document: 'mapping' as const,
        concept,
        message: `"${concept}" has data here and keeps it. Change its data in Knecta.`,
      })),
    ];
    if (!result.dryRun && !unchanged) {
      try {
        await this.audit(userId, 'ontology.business_imported', ontologyId, {
          ontologyId,
          mode: request.mode,
          added: diff.added.length,
          changed: diff.changed.length,
          removed: diff.removed.length,
          warnings: problems.length,
          linksLeftOut: linksLeftOut(dataLinks, choice),
        });
        await onStep('update_graph');
      } finally {
        await this.refresh(ontologyId, diff);
      }
    }
    return {
      ...laid,
      facts,
      result: { ...rest, problems, ...diff, domains: domains!.changes, dataLinks, outdated, losingData },
    };
  }

  /**
   * The mappings of an import: those stored stay as they are; of the file's,
   * those of concepts without data that fit the semantic model are added.
   */
  private importedData(
    layer: BusinessLayer,
    m: Mutation,
    mapping: unknown,
    choice: DataLinkChoice,
  ): { mappings: ConceptMapping[]; mappingDocument?: unknown; links: JudgedLink[]; kept: string[] } {
    const semanticModel = layer.ontology.semanticModel;
    const given = isObject(mapping) && Array.isArray(mapping.concept_mappings) ? (mapping.concept_mappings as ConceptMapping[]) : null;
    if (!given) {
      // Not a mapping document at all: the validator says why, when there is a model to check it against
      const broken = mapping !== undefined && semanticModel ? mapping : undefined;
      return { mappings: m.mappings, mappingDocument: broken ?? m.mappingDocument, links: [], kept: [] };
    }
    const names = new Set(Array.isArray(m.ontology?.concepts) ? m.ontology.concepts.map((c) => (isObject(c) ? c.name : '')) : []);
    const stored = new Map(layer.mappings.map((s) => [s.concept, s]));
    const kept: string[] = [];
    const fresh: ConceptMapping[] = [];
    /** Entries the validator has to refuse: of no concept, or not shaped like a mapping. */
    const unknown: ConceptMapping[] = [];
    for (const entry of given) {
      const concept = isObject(entry) ? entry.concept : undefined;
      if (typeof concept !== 'string' || !names.has(concept)) unknown.push(entry);
      else if (!stored.has(concept)) fresh.push(entry);
      else if (stableJson(stored.get(concept)) !== stableJson(entry)) kept.push(concept);
    }
    const judged = judgeMappings({ mappings: fresh, semanticModel, concepts: m.ontology.concepts });
    const added = choice === 'leave_out' || !semanticModel ? [] : judged.mappings;
    // A concept that keeps its data loses the links of the relationships the file takes away
    const mappings = [...m.mappings.map((s) => (stored.has(s.concept) ? prunedMapping(layer, m.ontology, s) : s)), ...added];
    // Without a semantic model nothing of the document can be stored or checked
    if (!semanticModel) return { mappings, links: judged.links, kept };
    return {
      mappings,
      mappingDocument: { ...(mapping as Record<string, unknown>), concept_mappings: [...mappings, ...unknown] },
      links: judged.links,
      kept,
    };
  }

  /**
   * The check (`dryRun`) and the import of a workbook (XL.8, #1265): the file
   * is laid over the layer read in the transaction and written as one version.
   * A file that changes nothing writes nothing. Throws `WorkbookRefused` when
   * the import has an error left, and the conflict of a stale layer as every
   * write does.
   */
  async importWorkbook(
    ontologyId: string,
    request: OntologyWorkbookWrite,
    expectedLayerVersion: number,
    userId: string,
    maySeeSemanticModel: MaySeeSemanticModel,
  ): Promise<OntologyWorkbookWritten> {
    let overlay!: OntologyOverlayResult;
    let semanticModelId: string | null = null;
    let losingData: string[] = [];
    let baseVersion = expectedLayerVersion;
    let result: WriteResult | null = null;
    try {
      result = await this.write(
        ontologyId,
        {
          userId,
          history: { action: 'imported', fileName: request.fileName },
          origin: 'import',
          reviewStatus: 'reviewed',
          dryRun: request.dryRun,
          expectedLayerVersion,
          invalid: () => new WorkbookRefused(),
        },
        async (layer) => {
          baseVersion = layer.model?.version ?? 0;
          semanticModelId = layer.ontology.semanticModelId ?? null;
          const hidden = semanticModelId !== null && !(await maySeeSemanticModel(semanticModelId));
          overlay = await overlayOntology({
            layer,
            workbook: request.workbook,
            mode: request.mode,
            dataLinks: request.dataLinks,
            hideModel: hidden,
          });
          losingData = conceptsLosingData(layer, overlay.ontology.concepts, overlay.renames);
          if (!request.dryRun) {
            if (overlay.problems.some((p) => p.severity === 'error')) throw new WorkbookRefused();
            if (overlay.changes.length === 0) throw new NothingToChange();
          }
          await request.onStep(request.dryRun ? 'check_document' : 'save');
          // The overlay returns the final list of domains: it kept what the file does not remove
          return {
            ontology: overlay.ontology,
            mappings: overlay.mappings,
            dropsDomains: true,
            renames: overlay.renames,
            history: { renamedDomains: renamedDomainsOf(overlay.changes) },
          };
        },
      );
    } catch (error) {
      if (!(error instanceof NothingToChange)) throw error;
    }
    const dataLinks = dataLinkReport({
      file: workbookModelFacts(request.workbook.meta),
      here: await hereModel(this.prisma, semanticModelId, maySeeSemanticModel),
      links: overlay.links,
      hasLinks: overlay.hasDataLinks,
    });
    if (result && !result.dryRun) {
      // The layer is saved: the graph is refreshed also when the audit or the job's progress fails (#1279)
      try {
        await this.audit(userId, 'ontology.business_imported', ontologyId, {
          ontologyId,
          mode: request.mode,
          format: 'xlsx',
          added: result.diff.added.length,
          changed: result.diff.changed.length,
          removed: result.diff.removed.length,
          warnings: overlay.problems.length + result.problems.length,
          linksLeftOut: linksLeftOut(dataLinks, chooseDataLinks(request.dataLinks, workbookModelFacts(request.workbook.meta)?.id ?? null, semanticModelId)),
        });
        await request.onStep('update_graph');
      } finally {
        await this.refresh(ontologyId, result.diff, Object.keys(overlay.renames));
      }
    }
    return { overlay, problems: result?.problems ?? [], baseVersion, layerVersion: result?.layerVersion ?? baseVersion, dataLinks, losingData };
  }

  /**
   * The write path of the deterministic seed (BO.5): stores the given
   * documents with `origin: seeded` and `review_status: draft` for added
   * concepts, through the same validation and transaction as every write.
   * `replace` stores the documents as the layer; `add_missing` only adds
   * concepts (and their mappings) whose names do not exist yet.
   * `map_unmapped` (#508) adds nothing: each given concept mapping is stored
   * only while its stored entity concept has no mapping, and the `identify_by`
   * of the given concept of the same name only while the stored one has none.
   * Nothing else of a stored concept changes (it keeps its origin and review
   * status), and a concept that has a mapping is never touched.
   * `refresh_descriptions` (#1139) adds nothing: each given concept takes the
   * given description (none when absent) while `seededDescriptionState` says
   * that it is a seeded draft whose text nobody changed, checked again on the
   * layer read in the transaction. Only the description changes, and the hash
   * of the new text is stored as the concept's seed record.
   *
   * The seed stores, with every concept it adds, the hash of the description
   * it gave it (`seed_description_hash`).
   *
   * `replace` stores only over the layer version the caller read
   * (`expectedLayerVersion`, default 0: an ontology without a business model);
   * any other stored version is a 409.
   *
   * The caller refreshes the projection (`refreshProjection`) with the names
   * of the diff once it has let go of the documents: a refresh reads the
   * layer again, and the two together need twice the memory (#712).
   */
  async seed(
    ontologyId: string,
    documents: {
      ontology: Pick<OntologyDocument, 'concepts'> & Partial<OntologyDocument>;
      mapping?: MappingDocument;
      /** The stored semantic model the documents were built from, when the caller has it. */
      semanticModel?: unknown;
    },
    mode: 'replace' | 'add_missing' | 'map_unmapped' | 'refresh_descriptions',
    userId: string | null,
    {
      expectedLayerVersion = 0,
      confirm,
      includeUnrecorded = false,
    }: { expectedLayerVersion?: number; confirm?: ConfirmWrite; /** `refresh_descriptions` only. */ includeUnrecorded?: boolean } = {},
  ): Promise<WriteResult> {
    const options: WriteOptions = {
      userId,
      history: { action: 'seeded' },
      origin: 'seeded',
      reviewStatus: 'draft',
      semanticModel: documents.semanticModel,
      confirm,
      recordSeedDescriptions: mode === 'replace' || mode === 'add_missing',
      // Replaces only the layer the caller read: a concept someone wrote since then stays (409).
      ...(mode === 'replace' ? { expectedLayerVersion } : {}),
    };
    const result = await this.write(ontologyId, options, (layer) =>
      mode === 'refresh_descriptions'
        ? this.refreshDescriptionsMutation(layer, documents.ontology.concepts, includeUnrecorded)
        : mode === 'map_unmapped'
        ? this.mapUnmappedMutation(layer, documents.ontology.concepts, documents.mapping?.concept_mappings ?? [])
        : this.importMutation(
            layer,
            // The seed's own documents: only the root is copied, because `importMutation` removes keys from it.
            // A new root keeps the listed domains and their descriptions (#1291).
            (mode === 'replace' && listedDomains(layer.document).length > 0
              ? withListedDomains({ ...documents.ontology } as OntologyDocument, listedDomains(layer.document))
              : { ...documents.ontology }) as OntologyDocument,
            documents.mapping,
            mode === 'replace' ? 'replace' : 'merge',
            mode === 'add_missing',
          ),
    );
    await this.audit(userId, 'ontology.business_seeded', ontologyId, {
      ontologyId,
      mode,
      added: result.diff.added.length,
      changed: result.diff.changed.length,
      removed: result.diff.removed.length,
    });
    return result;
  }

  /**
   * `PUT /ontologies/:id/semantic-model` (#1236): one version that says which
   * model was connected, by whom and when. It changes no concept, but raises
   * the layer version, so an older `If-Match` is stale. Called by
   * BusinessSeedService only; `confirm` sets the model in the same transaction.
   */
  async connectSemanticModel(ontologyId: string, semanticModel: ConnectedModel, userId: string, confirm: ConfirmWrite): Promise<WriteResult> {
    const result = await this.write(
      ontologyId,
      { userId, history: { action: 'data_connected', semanticModel }, origin: 'user', reviewStatus: 'reviewed', confirm },
      (layer) => ({ ontology: layer.document, mappings: layer.mappings }),
    );
    await this.audit(userId, 'ontology.semantic_model_connected', ontologyId, {
      ontologyId,
      semanticModelId: semanticModel.id,
      layerVersion: result.layerVersion,
    });
    return result;
  }

  /**
   * `POST /mappings/apply` (#1236): the mappings of the matches a person
   * confirmed, all or nothing, as one version. A concept that has a mapping is
   * never overwritten.
   */
  async applyMappings(ontologyId: string, items: MappingItem[], expectedLayerVersion: number | undefined, userId: string): Promise<ApplyMappingsResult> {
    if (expectedLayerVersion === undefined) {
      throw new HttpException(
        { message: 'If-Match with the layer version (from GET /business) is required to connect concepts to data' },
        HttpStatus.PRECONDITION_REQUIRED,
      );
    }
    let concepts: ApplyMappingsResult['concepts'] = [];
    const result = await this.write(
      ontologyId,
      { userId, history: { action: 'mappings_connected' }, origin: 'user', reviewStatus: 'reviewed', expectedLayerVersion },
      (layer) => {
        assertHasSemanticModel(layer.ontology);
        const { semanticModel } = layer.ontology;
        const built = buildMappings({ semanticModel, concepts: layer.document.concepts, mappings: layer.mappings, items });
        if (built.alreadyConnected.length > 0) {
          throw new ConflictException({
            code: 'CONCEPT_ALREADY_CONNECTED',
            message: `These concepts are connected to data already, and their mapping is not replaced: ${namesInMessage(built.alreadyConnected)}`,
            details: { concepts: built.alreadyConnected },
          });
        }
        if (built.problems.length > 0) {
          throw new UnprocessableEntityException({
            code: 'MAPPINGS_INVALID',
            message: 'Nothing was connected: some matches do not fit the ontology or its semantic model',
            details: { problems: built.problems },
          });
        }
        const keyed = [...built.identifyBy].map(([name, identify_by]) => ({ name, identify_by }));
        const m = this.mapUnmappedMutation(layer, keyed, built.mappings);
        const byName = new Map(m.ontology.concepts.map((c) => [c.name, c]));
        const mappingOf = new Map(built.mappings.map((cm) => [cm.concept, cm]));
        concepts = items.map(({ concept }) => ({
          name: concept,
          status: deriveStatus(byName.get(concept)!, mappingOf.get(concept), semanticModel, byName).status,
        }));
        return m;
      },
    );
    await this.audit(userId, 'ontology.business_mappings_connected', ontologyId, {
      ontologyId,
      concepts: concepts.length,
      layerVersion: result.layerVersion,
    });
    await this.refresh(ontologyId, result.diff);
    return { layerVersion: result.layerVersion, connected: concepts.length, concepts };
  }

  /**
   * `POST /validate`: validate without saving. With `ontology`, the given
   * document (and `mapping`) alone; otherwise the stored layer with `concept`
   * (replacing `originalName` or the concept of the same name, or added),
   * `conceptMapping` or a whole `mapping` document applied.
   */
  async validate(ontologyId: string, request: ValidateRequest): Promise<{ valid: boolean; problems: BusinessProblem[] }> {
    if (request.ontology !== undefined) {
      const { document: ontology } = takeExportFacts(this.parseDocument(request.ontology, 'ontology'));
      const mapping = request.mapping === undefined ? undefined : this.parseDocument(request.mapping, 'mapping');
      const layer = await this.reader.loadLayer(ontologyId, { withSemanticModel: true });
      const { problems } = await validateBusinessModel(
        { ontology, givenVersion: givenVersionOf(ontology), mapping, semanticModel: layer.ontology.semanticModel ?? undefined },
        'yielding',
      );
      const mappingList = isObject(mapping) && Array.isArray(mapping.concept_mappings) ? (mapping.concept_mappings as ConceptMapping[]) : undefined;
      return { valid: isValid({ problems }), problems: annotateProblems(problems, ontology as OntologyDocument, mappingList) };
    }
    const layer = await this.reader.loadLayer(ontologyId, { withSemanticModel: true });
    let concepts = layer.document.concepts;
    let mappings = layer.mappings;
    let mappingDocument: unknown;
    if (request.concept !== undefined) {
      const c = request.concept;
      const target = request.originalName ?? (isObject(c) && typeof c.name === 'string' ? c.name : undefined);
      const exists = target !== undefined && concepts.some((x) => x.name === target);
      concepts = exists ? concepts.map((x) => (x.name === target ? (c as ConceptDocument) : x)) : [...concepts, c as ConceptDocument];
      const newName = isObject(c) && typeof c.name === 'string' ? c.name : undefined;
      if (exists && newName && target && newName !== target) {
        const renamed = renameConcept({ ...layer.document, concepts }, mappings, target, newName);
        concepts = renamed.ontology.concepts;
        mappings = renamed.mappings;
      }
    }
    if (request.conceptMapping !== undefined) {
      const cm = request.conceptMapping as ConceptMapping;
      const concept = isObject(cm) ? cm.concept : undefined;
      mappings = [...mappings.filter((m) => m.concept !== concept), cm];
    }
    if (request.mapping !== undefined) mappingDocument = this.parseDocument(request.mapping, 'mapping');
    const ontology = { ...layer.document, concepts };
    const mapping = mappingDocument ?? mappingDocumentOf(layer, mappings);
    const { problems } = await validateBusinessModel({ ontology, mapping, semanticModel: layer.ontology.semanticModel ?? undefined }, 'yielding');
    const mappingList = isObject(mapping) && Array.isArray(mapping.concept_mappings) ? (mapping.concept_mappings as ConceptMapping[]) : mappings;
    return { valid: isValid({ problems }), problems: annotateProblems(problems, ontology, mappingList) };
  }

  // -------------------------------------------------------------------------
  // Domains (SMQ.20, #483; OSD.3, #1291): `knecta:domain` of concepts and the listed `knecta:domains`
  // -------------------------------------------------------------------------

  /**
   * `POST /domains/assign`: set the domain of the named concepts, or clear it
   * (`domain: null`). All or nothing: 422 `CONCEPTS_NOT_FOUND` with the names
   * when one is unknown. A name that differs from a domain of the layer only
   * by letter case takes the layer's spelling. One validation, one version
   * bump per changed concept and one projection refresh for the whole call.
   */
  async assignDomain(
    ontologyId: string,
    request: { concepts: string[]; domain: string | null },
    expectedLayerVersion: number | undefined,
    userId: string,
  ): Promise<DomainWriteResult> {
    const names = [...new Set(Array.isArray(request.concepts) ? request.concepts : [])];
    if (names.length < 1 || names.length > MAX_DOMAIN_ASSIGN_CONCEPTS) {
      throw new BadRequestException({ message: `Name 1 to ${MAX_DOMAIN_ASSIGN_CONCEPTS} concepts` });
    }
    const wanted = request.domain === null ? null : this.domainName(request.domain);
    let domain = wanted;
    const result = await this.writeDomains(ontologyId, 'domain_assigned', expectedLayerVersion, userId, (layer) => {
      const known = new Set(layer.concepts.map((c) => c.name));
      const unknown = names.filter((n) => !known.has(n));
      if (unknown.length > 0) {
        throw new UnprocessableEntityException({
          code: 'CONCEPTS_NOT_FOUND',
          message: `${unknown.length} concept${unknown.length === 1 ? ' is' : 's are'} not in this ontology; nothing was changed`,
          details: { unknown },
        });
      }
      domain = wanted === null ? null : existingSpelling(layer.document, wanted);
      const target = new Set(names);
      return { of: (c) => (target.has(c.name) ? domain : undefined) };
    });
    await this.audit(userId, 'ontology.business_domain_assigned', ontologyId, {
      ontologyId,
      domain,
      requested: names.length,
      changed: result.changed,
      layerVersion: result.layerVersion,
    });
    return result;
  }

  /**
   * `POST /domains` (#1291): a domain of its own, with or without concepts.
   * 409 `DOMAIN_EXISTS` when a domain has the name, letter case ignored.
   */
  async addDomain(
    ontologyId: string,
    request: { name: string; description?: string | null },
    expectedLayerVersion: number | undefined,
    userId: string,
  ): Promise<DomainWriteResult> {
    const name = this.domainName(request.name);
    const description = this.domainDescription(request.description);
    const result = await this.writeDomains(ontologyId, 'domain_added', expectedLayerVersion, userId, (layer) => {
      const existing = listDocumentDomains(layer.document).domains.find((d) => sameDomain(d.name, name));
      if (existing) {
        throw new ConflictException({
          code: 'DOMAIN_EXISTS',
          message: `The ontology already has the domain "${existing.name}"`,
          details: { domain: existing.name },
        });
      }
      return { list: [...listedDomains(layer.document), { name, ...(description ? { description } : {}) }] };
    });
    await this.audit(userId, 'ontology.business_domain_added', ontologyId, {
      ontologyId,
      domain: name,
      described: description !== undefined,
      layerVersion: result.layerVersion,
    });
    return result;
  }

  /**
   * `POST /domains/describe` (#1291): set the description of a domain, or take
   * it away (`null` or an empty text). The same text writes nothing.
   */
  async describeDomain(
    ontologyId: string,
    request: { domain: string; description: string | null },
    expectedLayerVersion: number | undefined,
    userId: string,
  ): Promise<DomainWriteResult> {
    const wanted = typeof request.domain === 'string' ? request.domain.trim() : '';
    const description = this.domainDescription(request.description);
    let name = wanted;
    let unchanged: DomainCount[] = [];
    let result: DomainWriteResult;
    try {
      result = await this.writeDomains(ontologyId, 'domain_described', expectedLayerVersion, userId, (layer) => {
        const domains = listDocumentDomains(layer.document).domains;
        const found = domains.find((d) => d.name === wanted) ?? domains.find((d) => sameDomain(d.name, wanted));
        if (!found) throw this.domainNotFound();
        name = found.name;
        if ((description ?? null) === found.description) {
          unchanged = domains;
          throw new NothingToChange();
        }
        const listed = listedDomains(layer.document);
        const entry = listed.find((l) => sameDomain(l.name, name));
        const others = listed.filter((l) => l !== entry);
        const { description: _old, ...rest } = entry ?? { name };
        if (description) return { list: [...others, { ...rest, description }] };
        // Without a description, a domain that a concept names says nothing the concept does not
        const named = layer.document.concepts.some((c) => sameDomain(conceptDomain(c) ?? '', name));
        const onlyName = Object.keys(rest).every((k) => k === 'name');
        return { list: named && onlyName ? others : [...others, rest as ListedDomain] };
      });
    } catch (error) {
      if (!(error instanceof NothingToChange)) throw error;
      return { layerVersion: expectedLayerVersion as number, changed: 0, domains: unchanged };
    }
    await this.audit(userId, 'ontology.business_domain_described', ontologyId, {
      ontologyId,
      domain: name,
      described: description !== undefined,
      layerVersion: result.layerVersion,
    });
    return result;
  }

  /**
   * `POST /domains/rename`: every concept of `from` moves to `to`, and so does
   * its entry in the list; when `to` is already a domain this merges the two,
   * and the target keeps its description or takes that of `from`. `from` is
   * matched as `GET /domains` shows it: 404 `DOMAIN_NOT_FOUND` otherwise. `to`
   * takes the spelling of another domain that differs only by letter case.
   */
  async renameDomain(
    ontologyId: string,
    request: { from: string; to: string },
    expectedLayerVersion: number | undefined,
    userId: string,
  ): Promise<DomainWriteResult> {
    const from = typeof request.from === 'string' ? request.from.trim() : '';
    const wanted = this.domainName(request.to);
    if (from === wanted) {
      throw new BadRequestException({ code: 'DOMAIN_UNCHANGED', message: 'The new name is the name the domain already has' });
    }
    let to = wanted;
    let merged = false;
    const result = await this.writeDomains(ontologyId, 'domain_renamed', expectedLayerVersion, userId, (layer) => {
      const inDomain = this.requireDomain(layer, from);
      const listed = listedDomains(layer.document);
      const source = listed.find((l) => sameDomain(l.name, from));
      const others = listed.filter((l) => l !== source);
      const rest = withListedDomains(
        { ...layer.document, concepts: layer.document.concepts.filter((c) => !inDomain(c)) },
        others,
      );
      to = existingSpelling(rest, wanted);
      const target = others.find((l) => sameDomain(l.name, to));
      merged = !!target || rest.concepts.some((c) => conceptDomain(c) === to);
      const list = source || target ? [...others.filter((l) => l !== target), { ...source, ...target, name: to }] : others;
      return { of: (c) => (inDomain(c) ? to : undefined), list, drops: true };
    });
    await this.audit(userId, 'ontology.business_domain_renamed', ontologyId, {
      ontologyId,
      from,
      to,
      merged,
      changed: result.changed,
      layerVersion: result.layerVersion,
    });
    return result;
  }

  /**
   * `POST /domains/remove`: the domain leaves the list and its concepts become
   * unassigned. No concept is deleted. 404 `DOMAIN_NOT_FOUND` when the domain
   * is neither listed nor named by a concept.
   */
  async removeDomain(
    ontologyId: string,
    request: { domain: string },
    expectedLayerVersion: number | undefined,
    userId: string,
  ): Promise<DomainWriteResult> {
    const name = typeof request.domain === 'string' ? request.domain.trim() : '';
    const result = await this.writeDomains(ontologyId, 'domain_removed', expectedLayerVersion, userId, (layer) => {
      const inDomain = this.requireDomain(layer, name);
      return {
        of: (c) => (inDomain(c) ? null : undefined),
        list: listedDomains(layer.document).filter((l) => !sameDomain(l.name, name)),
        drops: true,
      };
    });
    await this.audit(userId, 'ontology.business_domain_removed', ontologyId, {
      ontologyId,
      domain: name,
      changed: result.changed,
      layerVersion: result.layerVersion,
    });
    return result;
  }

  /**
   * The write path of the deterministic domain fill (SMQ.20): gives each
   * named concept the given domain, but only while it has none; a concept
   * that has a domain, or no longer exists, is left alone. Called by
   * BusinessSeedService only, with domains it read from the semantic model.
   */
  async seedDomains(ontologyId: string, assign: Record<string, string>, userId: string | null): Promise<DomainWriteResult> {
    const result = await this.writeDomains(
      ontologyId,
      'domains_filled',
      undefined,
      userId,
      () => ({
        of: (c) => (conceptDomain(c) === null && Object.prototype.hasOwnProperty.call(assign, c.name) ? assign[c.name] : undefined),
      }),
      false,
    );
    await this.audit(userId, 'ontology.business_domains_filled', ontologyId, {
      ontologyId,
      requested: Object.keys(assign).length,
      changed: result.changed,
      layerVersion: result.layerVersion,
    });
    return result;
  }

  /**
   * One domain write: `plan` reads the layer (and may refuse), then says what
   * changes. Concepts keep their origin and review status; nothing but the
   * annotation changes. The projection is refreshed once, for the changed
   * concepts: a write that changes no concept does no graph work.
   */
  private async writeDomains(
    ontologyId: string,
    action: BusinessWriteHistory['action'],
    expectedLayerVersion: number | undefined,
    userId: string | null,
    plan: (layer: BusinessLayer) => DomainPlan,
    versionRequired = true,
  ): Promise<DomainWriteResult> {
    if (versionRequired && expectedLayerVersion === undefined) {
      throw new HttpException(
        { message: 'If-Match with the layer version (from GET /business) is required to change domains' },
        HttpStatus.PRECONDITION_REQUIRED,
      );
    }
    const options: WriteOptions = { userId, history: { action }, origin: 'user', reviewStatus: 'reviewed', expectedLayerVersion, reportDomains: true };
    const result = await this.write(ontologyId, options, (layer) => {
      const { of, list, drops } = plan(layer);
      const concepts = of
        ? layer.document.concepts.map((c) => {
            const next = of(c);
            return next === undefined || next === conceptDomain(c) ? c : withDomain(c, next);
          })
        : layer.document.concepts;
      const ontology = { ...layer.document, concepts };
      return { ontology: list ? withListedDomains(ontology, list) : ontology, mappings: layer.mappings, dropsDomains: drops };
    });
    await this.refresh(ontologyId, result.diff);
    return { layerVersion: result.layerVersion, changed: result.diff.changed.length, domains: result.domains!.list };
  }

  /** A usable domain name, or 422 `DOMAIN_NAME_INVALID`. */
  private domainName(input: unknown): string {
    const name = cleanDomainName(input);
    if (name === null) {
      throw new UnprocessableEntityException({
        code: 'DOMAIN_NAME_INVALID',
        message: 'A domain name has 1 to 60 characters and cannot be "Unassigned"',
      });
    }
    return name;
  }

  /** A trimmed description; undefined for `null` or an empty text; 422 `DOMAIN_DESCRIPTION_TOO_LONG`. */
  private domainDescription(input: unknown): string | undefined {
    const description = typeof input === 'string' ? input.trim() : '';
    if (description.length > MAX_DOMAIN_DESCRIPTION_LENGTH) {
      throw new UnprocessableEntityException({
        code: 'DOMAIN_DESCRIPTION_TOO_LONG',
        message: `A domain description has at most ${MAX_DOMAIN_DESCRIPTION_LENGTH} characters`,
      });
    }
    return description || undefined;
  }

  private domainNotFound(): NotFoundException {
    return new NotFoundException({ code: 'DOMAIN_NOT_FOUND', message: 'This ontology has no such domain' });
  }

  /**
   * 404 unless the domain is listed or named by a concept. Answers which
   * concepts are in it: for a listed domain every spelling of its name.
   */
  private requireDomain(layer: BusinessLayer, name: string): (concept: ConceptDocument) => boolean {
    const listed = listedDomains(layer.document);
    const named = layer.document.concepts.some((c) => conceptDomain(c) === name);
    if (name === '' || !(named || listed.some((l) => l.name === name))) throw this.domainNotFound();
    const folded = listed.some((l) => sameDomain(l.name, name));
    return (c) => {
      const domain = conceptDomain(c);
      return domain !== null && (folded ? sameDomain(domain, name) : domain === name);
    };
  }

  // -------------------------------------------------------------------------
  // The write path
  // -------------------------------------------------------------------------

  /** `seed` in mode `map_unmapped`: mappings (and `identify_by`) for stored entity concepts that have neither. */
  private mapUnmappedMutation(
    layer: BusinessLayer,
    keyed: Array<Pick<ConceptDocument, 'name' | 'identify_by'>>,
    incoming: ConceptMapping[],
  ): Mutation {
    const unmapped = new Set(layer.concepts.filter((c) => c.document.type === 'EntityType' && c.mapping === null).map((c) => c.name));
    const accepted = new Map<string, ConceptMapping>();
    for (const cm of incoming) if (unmapped.has(cm.concept) && !accepted.has(cm.concept)) accepted.set(cm.concept, clone(cm));
    const identifyBy = new Map(keyed.filter((c) => (c.identify_by ?? []).length > 0).map((c) => [c.name, c.identify_by as string[]]));
    const concepts = layer.document.concepts.map((c) => {
      const key = accepted.has(c.name) && (c.identify_by ?? []).length === 0 ? identifyBy.get(c.name) : undefined;
      return key ? { ...c, identify_by: [...key] } : c;
    });
    const order = new Map(layer.document.concepts.map((c, i) => [c.name, i]));
    const mappings = [...layer.mappings, ...accepted.values()].sort((a, b) => (order.get(a.concept) ?? 0) - (order.get(b.concept) ?? 0));
    return { ontology: { ...layer.document, concepts }, mappings };
  }

  /** `seed` in mode `refresh_descriptions`: the given descriptions, for the seeded drafts whose text nobody changed. */
  private refreshDescriptionsMutation(
    layer: BusinessLayer,
    incoming: Array<Pick<ConceptDocument, 'name' | 'description'>>,
    includeUnrecorded: boolean,
  ): Mutation {
    const wanted = new Map(incoming.map((c) => [c.name, typeof c.description === 'string' && c.description.length > 0 ? c.description : undefined]));
    const storedByName = new Map(layer.concepts.map((c) => [c.name, c]));
    const descriptionOnly = new Map<string, string>();
    const concepts = layer.document.concepts.map((c) => {
      const stored = storedByName.get(c.name);
      if (!stored || !wanted.has(c.name)) return c;
      const description = wanted.get(c.name);
      if (seededDescriptionState(stored, description, includeUnrecorded) !== 'refresh') return c;
      descriptionOnly.set(c.name, seedDescriptionHash(description));
      if (description !== undefined) return { ...c, description };
      const { description: _old, ...rest } = c;
      return rest;
    });
    return { ontology: { ...layer.document, concepts }, mappings: layer.mappings, descriptionOnly };
  }

  /** The documents given are changed and stored as they are: pass copies of anything the caller keeps. */
  private importMutation(
    layer: BusinessLayer,
    ontologyInput: unknown,
    mappingInput: unknown,
    mode: 'replace' | 'merge',
    addOnly: boolean,
  ): Mutation {
    const imported = isObject(ontologyInput) && Array.isArray(ontologyInput.concepts) ? (ontologyInput as unknown as OntologyDocument) : null;
    const rawMapping = mappingInput;
    const importedMappings =
      isObject(rawMapping) && Array.isArray(rawMapping.concept_mappings) ? (rawMapping.concept_mappings as ConceptMapping[]) : undefined;
    if (!imported) {
      // Not even a list of concepts: validate as given so the problems say why.
      return { ontology: ontologyInput as OntologyDocument, mappings: [], mappingDocument: rawMapping };
    }
    delete imported.ontology_mappings;
    delete imported.version;
    // Listed names are stored as the routes write them, or no route could name "Sales " again (#1291)
    const listed = isObject(imported.annotations) ? imported.annotations[KNECTA_ANNOTATION.domains] : undefined;
    if (Array.isArray(listed)) {
      imported.annotations = {
        ...imported.annotations,
        [KNECTA_ANNOTATION.domains]: listed.map((l) => (isListedDomain(l) ? { ...l, name: cleanDomainName(l.name) ?? l.name } : l)),
      };
    }
    if (mode === 'replace') {
      const names = new Set(imported.concepts.map((c) => (isObject(c) ? c.name : undefined)));
      const mappings = importedMappings ?? layer.mappings.filter((m) => names.has(m.concept));
      return { ontology: imported, mappings, mappingDocument: importedMappings ? rawMapping : undefined };
    }
    let incoming = imported;
    let incomingMappings = importedMappings ?? [];
    if (addOnly) {
      const existing = new Set(layer.concepts.map((c) => c.name));
      incoming = { ...imported, concepts: imported.concepts.filter((c) => !existing.has(c.name)) };
      const added = new Set(incoming.concepts.map((c) => c.name));
      incomingMappings = incomingMappings.filter((m) => added.has(m.concept));
    }
    const ontology = mergeOntology(layer.document, incoming);
    const mappings = mergeMappings(layer.mappings, incomingMappings);
    const mappingDocument = isObject(rawMapping) && !addOnly ? { ...rawMapping, concept_mappings: mappings } : undefined;
    return { ontology, mappings, mappingDocument };
  }

  // -------------------------------------------------------------------------
  // Restore (CH.8, #1169)
  // -------------------------------------------------------------------------

  private readonly elementRestores = new RateLimiter('business.restore.element', 30, 60_000);
  private readonly layerRestores = new RateLimiter('business.restore.layer', 10, 60_000);

  /**
   * `POST /history/:version/elements/:lineageId/restore`: one concept (with
   * its mapping, its relationships and, when it was deleted, those of other
   * concepts that named it), one relationship, one mapping or the root record,
   * as after `version`. Needs the layer version (`If-Match`).
   */
  async restoreElement(
    ontologyId: string,
    version: number,
    lineageId: string,
    request: ElementRestoreRequest,
    expectedLayerVersion: number | undefined,
    userId: string,
  ): Promise<ElementRestorePreview | ElementRestored> {
    await this.limitRestores(this.elementRestores, userId);
    const outcome = await this.restore(ontologyId, version, request, expectedLayerVersion, userId, async () => {
      const state = await answered(loadState(this.prisma, { ontologyId }, version));
      const known = await hasElement(this.prisma, { ontologyId }, lineageId);
      const withReferences = request.includeReferences !== false && state.items.get(lineageId)?.kind === 'concept';
      const references = withReferences ? await readReferenceHistory(this.prisma, ontologyId, lineageId) : undefined;
      return async (layer) => {
        if (!known && !state.items.has(lineageId) && !businessStateOf(layer).items.has(lineageId)) throw elementNotFound();
        return planElementRestore({
          layer,
          state,
          lineageId,
          references,
          validate: async (ontology, mappings) =>
            (
              await validateBusinessModel(
                { ontology, mapping: mappingDocumentOf({ ...layer, document: ontology }, mappings), semanticModel: layer.ontology.semanticModel ?? undefined },
                'yielding',
              )
            ).problems,
        });
      };
    });
    const { plan, preview, impact, layerVersion } = outcome;
    if (preview) {
      return { ...preview, changes: plan ? changesOf(plan, lineageId) : [], changesTotal: plan?.diff.items.length ?? 0, impact };
    }
    const { kind, key } = plan.after.items.get(lineageId) ?? [...plan.after.items.values()].find((i) => i.kind === 'root')!;
    return { version: layerVersion, element: { lineageId, kind, key }, impact };
  }

  /** `POST /history/:version/restore`: the whole layer as after `version`. Needs the layer version (`If-Match`). */
  async restoreLayer(
    ontologyId: string,
    version: number,
    request: RestoreRequest,
    expectedLayerVersion: number | undefined,
    userId: string,
  ): Promise<LayerRestorePreview | LayerRestored> {
    await this.limitRestores(this.layerRestores, userId);
    const outcome = await this.restore(ontologyId, version, request, expectedLayerVersion, userId, async () => {
      const state = await answered(loadState(this.prisma, { ontologyId }, version));
      return (layer) => planLayerRestore(layer, state);
    });
    const { plan, preview, impact, layerVersion } = outcome;
    const counts = plan ? countsOf(plan.diff) : {};
    if (!preview) return { version: layerVersion, counts, impact };
    const undone = await versionsAfter(this.prisma, { ontologyId }, version, MAX_UNDONE);
    return { ...preview, undone: undone.rows.map((v) => versionViewOf(v, layerVersion)), undoneTotal: undone.total, counts, impact };
  }

  /** The warning that a restore to a version from before the semantic model was connected keeps the model (#1236). */
  private async connectionStays(ontologyId: string, fromVersion: number): Promise<RestoreImpact['warnings']> {
    if (!(await connectedAfter(this.prisma, ontologyId, fromVersion))) return [];
    return [
      {
        code: 'CONNECTION_NOT_CHANGED',
        message: 'The semantic model was connected after this version. It stays connected: a restore never connects or disconnects one.',
      },
    ];
  }

  private async limitRestores(limiter: RateLimiter, userId: string): Promise<void> {
    const { allowed, retryAfterSeconds } = await limiter.hit(userId);
    if (allowed) return;
    throw new HttpException(
      { code: 'TOO_MANY_REQUESTS', message: `Too many restores. Try again in ${retryAfterSeconds} seconds.`, details: { retryAfterSeconds } },
      HttpStatus.TOO_MANY_REQUESTS,
    );
  }

  /**
   * A dry run (`preview`), which writes nothing and answers a refusal as a
   * part of its result, or the write, which throws it. `prepare` reads what
   * the plan needs of the history, which no write changes.
   */
  private async restore(
    ontologyId: string,
    fromVersion: number,
    { dryRun = false, reason }: RestoreRequest,
    expectedLayerVersion: number | undefined,
    userId: string,
    prepare: () => Promise<(layer: BusinessLayer) => Promise<RestorePlan>>,
  ): Promise<RestoreOutcome> {
    if (expectedLayerVersion === undefined && !dryRun) {
      throw new HttpException(
        { message: 'If-Match with the layer version (from GET /business) is required to restore' },
        HttpStatus.PRECONDITION_REQUIRED,
      );
    }
    const [ontology, model] = await Promise.all([
      this.prisma.ontology.findUnique({ where: { id: ontologyId }, select: BUILD_SELECT }),
      this.prisma.ontologyBusinessModel.findUnique({ where: { ontologyId }, select: { version: true } }),
    ]);
    if (!ontology) throw itemNotFound('ontology', ontologyId);
    const current = model?.version ?? 0;
    if (expectedLayerVersion !== undefined && expectedLayerVersion !== current) throw staleLayer(current);

    let plan: RestorePlan | undefined;
    try {
      assertNotDeleting(ontology);
      assertNotBuilding(ontology);
      const planOf = await prepare();
      const result = await this.write(
        ontologyId,
        {
          userId,
          history: { action: 'restored', restoredFromVersion: fromVersion, reason: reason || null },
          origin: 'user',
          reviewStatus: 'reviewed',
          dryRun,
          expectedLayerVersion,
          invalid: (problems) => new RestoreRefused(invalidRefusal(problems)),
          confirm: async (tx) => assertNotBuilding(await tx.ontology.findUnique({ where: { id: ontologyId }, select: BUILD_SELECT })),
        },
        async (layer) => {
          plan = await answered(planOf(layer));
          return { ontology: plan.ontology, mappings: plan.mappings, restored: { rows: plan.rows, diff: plan.layerDiff } };
        },
      );
      const done = plan!;
      const impact = impactOf(ontologyId, done, result.problems);
      impact.warnings.push(...(await this.connectionStays(ontologyId, fromVersion)));
      if (dryRun) {
        const refusals = result.valid ? [] : [invalidRefusal(result.problems)];
        return {
          plan: done,
          impact,
          layerVersion: result.layerVersion,
          preview: { canRestore: result.valid, refusals, fromVersion, nextVersion: result.layerVersion + 1 },
        };
      }
      const names = [...done.layerDiff.added, ...done.layerDiff.changed, ...done.layerDiff.removed];
      await this.audit(userId, 'ontology.business_restored', ontologyId, {
        ontologyId,
        fromVersion,
        layerVersion: result.layerVersion,
        concepts: names.slice(0, MAX_AUDITED_NAMES),
        counts: countsOf(done.diff),
      });
      await this.refresh(ontologyId, result.diff, done.oldNames);
      return { plan: done, impact, layerVersion: result.layerVersion, preview: null };
    } catch (error) {
      const why = refusalOf(error);
      if (!why) throw error;
      if (!dryRun) throw refused(why);
      return {
        plan: null,
        impact: { ...NO_IMPACT, warnings: await this.connectionStays(ontologyId, fromVersion) },
        layerVersion: current,
        preview: { canRestore: false, refusals: [why], fromVersion, nextVersion: current + 1 },
      };
    }
  }

  /**
   * Load, mutate, validate and write in one transaction. Retries once when
   * another write changed the layer in between; 409 after that.
   */
  private async write(ontologyId: string, options: WriteOptions, mutate: (layer: BusinessLayer) => Mutation | Promise<Mutation>): Promise<WriteResult> {
    for (let attempt = 0; ; attempt++) {
      try {
        // Also a dry run, whose work is as long: from here on the request is answered with its own result (#828)
        return await commitWithinBudget(() => this.prisma.$transaction(async (tx) => {
          assertNotDeleting((await tx.ontology.findUnique({ where: { id: ontologyId }, select: { status: true } })) ?? {});
          const layer = await this.reader.loadLayer(ontologyId, { withSemanticModel: options.semanticModel === undefined, client: tx });
          const semanticModel = options.semanticModel ?? layer.ontology.semanticModel ?? undefined;
          const layerVersion = layer.model?.version ?? 0;
          if (options.expectedLayerVersion !== undefined && options.expectedLayerVersion !== layerVersion) {
            throw staleLayer(layerVersion);
          }
          // The steps below are slow on a large layer: requests are answered between them and, in the long ones, within.
          await yieldToEventLoop();
          const m = await mutate(layer);
          // The one place that keeps domains (#1291). A restore brings back exactly what its version had.
          if (!m.restored && !m.dropsDomains) m.ontology = keepDomains(layer.document, m.ontology);
          const domains = () =>
            options.reportDomains
              ? { domains: { list: valid ? listDocumentDomains(m.ontology).domains : [], changes: domainChanges(layer.document, m.ontology) } }
              : {};
          const mappingDocument = m.mappingDocument ?? mappingDocumentOf({ ...layer, document: m.ontology }, m.mappings);
          const { problems } = await validateBusinessModel(
            { ontology: m.ontology, givenVersion: options.givenVersion, mapping: mappingDocument, semanticModel },
            'yielding',
          );
          const mappingList = isObject(mappingDocument) && Array.isArray(mappingDocument.concept_mappings)
            ? (mappingDocument.concept_mappings as ConceptMapping[])
            : m.mappings;
          // Without a semantic model there is no field to map to, and nothing to check a mapping against
          if (mappingList.length > 0) assertHasSemanticModel(layer.ontology);
          await yieldToEventLoop();
          const annotated = annotateProblems(problems, m.ontology, mappingList);
          const valid = isValid({ problems });
          if (options.dryRun) {
            return { dryRun: true, diff: m.restored?.diff ?? (await this.safeDiff(layer, m)), problems: annotated, valid, layerVersion, ...domains() };
          }
          if (!valid) throw (options.invalid ?? ((p) => this.unprocessable(p)))(annotated);
          const diff = m.restored?.diff ?? await diffLayersYielding(
            { concepts: layer.document.concepts, mappings: layer.mappings },
            { concepts: m.ontology.concepts, mappings: m.mappings },
            m.renames,
          );
          await yieldToEventLoop();
          if (options.skipUnchanged && layer.model && isUnchanged(diff, layer.document, m.ontology)) {
            return { dryRun: false, unchanged: true, diff, problems: annotated, valid, layerVersion, ...domains() };
          }
          const written = await this.apply(tx, ontologyId, layer, m, diff, options);
          await recordBusinessWrite(tx, this.reader, { ontologyId, layer, ...written, meta: { ...options.history, ...m.history, actorUserId: options.userId } });
          // Last, so a long write does not hold up a build or a deletion: it commits before the deletion claims the ontology, or not at all
          await lockUnlessDeleting(tx, ontologyId);
          await options.confirm?.(tx);
          return { dryRun: false, diff, problems: annotated, valid, layerVersion: written.version, ...domains() };
        }, transactionLimits(TX_OPTIONS)));
      } catch (error) {
        // Rolled back because it ran out of time
        if (requestBudgetSignal() && isTransactionTimeout(error)) throw new RequestTimedOutException();
        const conflict =
          error instanceof LayerConflict ||
          (error instanceof Prisma.PrismaClientKnownRequestError && (error.code === 'P2002' || error.code === 'P2034' || error.meta?.code === UNIQUE_VIOLATION));
        if (!conflict) throw error;
        if (attempt >= 1) {
          throw new ConflictException({
            message: 'Another change to the business model was saved at the same time; reload and try again',
            details: { reason: 'concurrent_write' },
          });
        }
      }
    }
  }

  private async safeDiff(layer: BusinessLayer, m: Mutation): Promise<LayerDiff> {
    try {
      return await diffLayersYielding(
        { concepts: layer.document.concepts, mappings: layer.mappings },
        { concepts: m.ontology.concepts, mappings: m.mappings },
        m.renames,
      );
    } catch {
      // An invalid document (dry run): compare names only.
      const before = new Set(layer.concepts.map((c) => c.name));
      const after = Array.isArray(m.ontology?.concepts)
        ? m.ontology.concepts.map((c) => (isObject(c) && typeof c.name === 'string' ? c.name : '')).filter(Boolean)
        : [];
      const afterSet = new Set(after);
      return {
        added: after.filter((n) => !before.has(n)),
        changed: after.filter((n) => before.has(n)),
        removed: [...before].filter((n) => !afterSet.has(n)),
      };
    }
  }

  /** Write the diff; returns the new layer version and, for change history, the concept rows. */
  private async apply(
    tx: Prisma.TransactionClient,
    ontologyId: string,
    layer: BusinessLayer,
    m: Mutation,
    diff: LayerDiff,
    options: WriteOptions,
  ): Promise<Pick<BusinessWrite, 'version' | 'conceptIds' | 'touchedIds'>> {
    const userId = options.userId;
    const root = ontologyToBusinessModelRow(m.ontology);
    const rootData = {
      name: root.name,
      description: root.description,
      aiContext: json(root.aiContext),
      prefixes: json(root.prefixes),
      requires: root.requires,
      annotations: json(root.annotations),
      specVersion: root.specVersion,
      updatedByUserId: userId,
    };
    let version: number;
    if (!layer.model) {
      version = await firstLayerVersion(tx, ontologyId);
      await tx.ontologyBusinessModel.create({ data: { ontologyId, ...rootData, version, createdByUserId: userId } });
    } else {
      const updated = await tx.ontologyBusinessModel.updateMany({
        where: { id: layer.model.id, version: layer.model.version },
        data: { ...rootData, version: { increment: 1 } },
      });
      if (updated.count !== 1) throw new LayerConflict();
      version = layer.model.version + 1;
    }

    const oldNameOf = new Map(Object.entries(m.renames ?? {}).map(([from, to]) => [to, from]));
    const storedByName = new Map(layer.concepts.map((c) => [c.name, c]));
    const restored = m.restored?.rows;
    const storedOf = (name: string) => (restored ? restored.get(name)?.stored : storedByName.get(oldNameOf.get(name) ?? name)) ?? undefined;
    const mappingByConcept = new Map(m.mappings.map((cm) => [cm.concept, cm]));
    const changed = new Set(diff.changed);
    const added = new Set(diff.added);

    // Removed concepts (relationships and mappings cascade).
    const removedIds = diff.removed.map((n) => storedByName.get(n)?.id).filter((id): id is string => !!id);
    for (let i = 0; i < removedIds.length; i += WRITE_BATCH_ROWS) {
      await tx.ontologyConcept.deleteMany({ where: { id: { in: removedIds.slice(i, i + WRITE_BATCH_ROWS) } } });
    }

    // A restore can give a name back that another concept has until its own turn comes: names are unique
    for (const [name, { stored }] of restored ?? []) {
      if (stored && stored.name !== name) await tx.ontologyConcept.update({ where: { id: stored.id }, data: { name: `restoring:${stored.id}` } });
    }

    // Positions: keep stored ones and append new concepts when that keeps the
    // document order; otherwise number every concept by its index.
    const maxPosition = layer.concepts.reduce((max, c) => Math.max(max, c.position), -1);
    let next = maxPosition + 1;
    const candidate = m.ontology.concepts.map((c) => {
      const stored = storedOf(c.name);
      return stored && !added.has(c.name) ? stored.position : next++;
    });
    const ordered = candidate.every((p, i) => i === 0 || candidate[i - 1] < p);
    const positionOf = (i: number) => (ordered ? candidate[i] : i);

    const idOf = restored ? (name: string) => restored.get(name)!.id : await conceptIds(tx, ontologyId, layer, diff.added);
    const written: string[] = [];
    const touchedIds: string[] = [];

    let conceptRows: InsertedConcept[] = [];
    let relationshipRows: Array<RelationshipRowData & { id: string; conceptId: string }> = [];
    let mappingRows: Array<ConceptMappingRowData & { id: string; conceptId: string }> = [];
    /** Changed concepts whose stored relationships and mapping make way for the rows above. */
    let rewriteIds: string[] = [];

    const flush = async () => {
      if (rewriteIds.length > 0) {
        await tx.ontologyConceptRelationship.deleteMany({ where: { conceptId: { in: rewriteIds } } });
        await tx.ontologyConceptMapping.deleteMany({ where: { conceptId: { in: rewriteIds } } });
      }
      if (conceptRows.length > 0) await tx.$executeRaw(insertConceptsSql(ontologyId, options, conceptRows));
      if (relationshipRows.length > 0) await tx.$executeRaw(insertRelationshipsSql(ontologyId, userId, relationshipRows));
      if (mappingRows.length > 0) await tx.$executeRaw(insertMappingsSql(ontologyId, userId, mappingRows));
      conceptRows = [];
      relationshipRows = [];
      mappingRows = [];
      rewriteIds = [];
    };

    const addChildren = (conceptId: string, doc: ConceptDocument, relationships: RelationshipRowData[]) => {
      for (const r of relationships) relationshipRows.push({ id: randomUUID(), conceptId, ...r });
      const cm = mappingByConcept.get(doc.name);
      if (cm && (cm.object_mappings !== undefined || cm.link_mappings !== undefined)) {
        mappingRows.push({ id: randomUUID(), conceptId, ...conceptMappingToRow(cm) });
      }
    };

    for (let i = 0; i < m.ontology.concepts.length; i++) {
      if (conceptRows.length + relationshipRows.length + rewriteIds.length >= WRITE_BATCH_ROWS) await flush();
      const doc = m.ontology.concepts[i];
      const position = positionOf(i);
      if (!added.has(doc.name) && !changed.has(doc.name)) {
        const unchanged = storedOf(doc.name);
        if (unchanged) written.push(unchanged.id);
        if (unchanged && unchanged.position !== position) {
          await tx.ontologyConcept.update({ where: { id: unchanged.id }, data: { position } });
        }
        continue;
      }
      const { concept, relationships } = conceptToRow(doc);
      const was = restored?.get(doc.name);
      const status = was && { origin: was.origin, reviewStatus: was.reviewStatus };
      if (added.has(doc.name)) {
        const id = idOf(doc.name);
        written.push(id);
        touchedIds.push(id);
        conceptRows.push({
          id,
          position,
          ...concept,
          seedDescriptionHash: options.recordSeedDescriptions ? seedDescriptionHash(concept.description) : null,
          ...(status && { ...status, version: RESTORED_CONCEPT_VERSION }),
        });
        addChildren(id, doc, relationships);
        continue;
      }
      const stored = storedOf(doc.name);
      if (!stored) continue;
      written.push(stored.id);
      touchedIds.push(stored.id);
      const recordedHash = m.descriptionOnly?.get(doc.name);
      if (recordedHash !== undefined) {
        // Nothing but the text changed: the relationships and the mapping stay as stored.
        await tx.ontologyConcept.update({
          where: { id: stored.id },
          data: { description: concept.description, seedDescriptionHash: recordedHash, position, updatedByUserId: userId, version: { increment: 1 } },
        });
        continue;
      }
      await tx.ontologyConcept.update({
        where: { id: stored.id },
        data: { ...concept, ...status, annotations: json(concept.annotations), position, updatedByUserId: userId, version: { increment: 1 } },
      });
      rewriteIds.push(stored.id);
      addChildren(stored.id, doc, relationships);
    }
    await flush();
    return { version, conceptIds: written, touchedIds };
  }

  // -------------------------------------------------------------------------
  // Helpers
  // -------------------------------------------------------------------------

  private checkVersion(name: string, current: number, expected: number): void {
    if (current !== expected) {
      throw new ConflictException({
        message: `The concept "${name}" changed since it was read (version ${current}, If-Match ${expected})`,
        details: { reason: 'stale', concept: name, currentVersion: current },
      });
    }
  }

  private unprocessable(problems: Array<Problem | BusinessProblem>): UnprocessableEntityException {
    const errors = problems.filter((p) => p.severity === 'error').length;
    return new UnprocessableEntityException({
      message: `The business model is not valid: ${errors} error${errors === 1 ? '' : 's'}`,
      details: { problems },
    });
  }

  /** A document given as an object, or as YAML/JSON text (422 when it does not parse). */
  private parseDocument(input: unknown, document: 'ontology' | 'mapping'): unknown {
    if (typeof input !== 'string') return input;
    try {
      return load(input);
    } catch (error) {
      const message = error instanceof Error ? error.message.split('\n')[0] : 'unreadable';
      throw this.unprocessable([{ severity: 'error', code: 'shape', path: '', document, message: `The ${document} document is not valid YAML or JSON: ${message}` }]);
    }
  }

  /**
   * The answer to a write of one concept, then the projection refresh. The
   * written layer is still in memory, so only the concept itself is read back
   * (as stored: normalised, with its version). It is let go before the
   * refresh, which reads the layer itself (#712).
   */
  private async answerThenRefresh(
    ontologyId: string,
    name: string,
    result: WriteResult,
    written: { layer?: WrittenLayer },
    extra: string[] = [],
  ): Promise<ConceptWriteResult> {
    try {
      return await this.conceptResult(ontologyId, name, result, written.layer as WrittenLayer);
    } finally {
      written.layer = undefined;
      await this.refresh(ontologyId, result.diff, extra);
    }
  }

  private async conceptResult(ontologyId: string, name: string, result: WriteResult, layer: WrittenLayer): Promise<ConceptWriteResult> {
    const stored = await this.reader.loadStoredConcept(ontologyId, name);
    if (!stored) throw new NotFoundException(`Concept "${name}" not found in this ontology`);
    const concepts = layer.document.concepts.map((c) => (c.name === name ? stored.document : c));
    const mappings = layer.mappings.map((cm) => (cm.concept === name && stored.mapping ? stored.mapping : cm));
    const written: BusinessLayer = { ...layer, document: { ...layer.document, concepts }, mappings, concepts: [] };
    return { concept: describeConcept(written, stored), warnings: result.problems, layerVersion: result.layerVersion };
  }

  /** Audit meta holds ids, names and counts only: never descriptions, expressions or documents. */
  private async audit(actorUserId: string | null, action: string, ontologyId: string, meta: Record<string, unknown>): Promise<void> {
    try {
      await this.prisma.auditEvent.create({
        data: { actorUserId, action, targetType: 'ontology', targetId: ontologyId, meta: meta as Prisma.InputJsonValue },
      });
    } catch (error) {
      this.logger.warn(`Audit ${action} for ontology ${ontologyId} failed: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  /** After commit: re-project what changed. A failure is logged, never undoes the write. */
  private async refresh(ontologyId: string, diff: LayerDiff, extra: string[] = []): Promise<void> {
    await this.refreshProjection(ontologyId, [...diff.added, ...diff.changed, ...diff.removed, ...extra]);
  }

  /**
   * Re-project these concepts. Never throws: a failure is logged, and the layer
   * stays as it was written. A request waits for it no longer than its budget
   * (#828): the write is saved and flagged for a refresh, which goes on.
   */
  async refreshProjection(ontologyId: string, touched: string[]): Promise<void> {
    const names = [...new Set(touched)];
    if (names.length === 0) return;
    const refreshed = (async () => {
      try {
        await this.projection.refresh(ontologyId, names);
      } catch (error) {
        this.logger.error(
          `Business projection refresh failed for ontology ${ontologyId} (${names.length} concepts): ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    })();
    await waitWithinBudget(refreshed);
  }
}

/** `mapping` without what names a relationship its concept no longer has; as it is when it cannot be found without one. */
function prunedMapping(layer: BusinessLayer, ontology: OntologyDocument, mapping: ConceptMapping): ConceptMapping {
  const names = (concept?: ConceptDocument) => (Array.isArray(concept?.relationships) ? concept.relationships.map((r) => r?.name) : []);
  const after = Array.isArray(ontology?.concepts) ? ontology.concepts.find((c) => c?.name === mapping.concept) : undefined;
  if (!after) return mapping;
  const kept = new Set(names(after));
  return names(layer.document.concepts.find((c) => c.name === mapping.concept))
    .filter((name) => !kept.has(name))
    .reduce((out, name) => withoutRelationship(out, name) ?? out, mapping);
}
