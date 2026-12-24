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
import { yieldToEventLoop } from '../../common/utils/yield-to-event-loop';
import { PrismaService } from '../../prisma/prisma.service';
import type {
  ConceptDocument,
  ConceptMapping,
  MappingDocument,
  OntologyDocument,
  Problem,
} from './business.types';
import { conceptMappingToRow, conceptToRow, ontologyToBusinessModelRow } from './business-rows';
import { isValid, validateBusinessModel } from './business-validator';
import {
  annotateProblems,
  conceptReferences,
  diffLayers,
  mergeMappings,
  mergeOntology,
  renameConcept,
  type BusinessProblem,
  type LayerDiff,
} from './business-edit';
import {
  BusinessOntologyReadService,
  describeConcept,
  findConcept,
  mappingDocumentOf,
  type BusinessLayer,
  type ConceptDetail,
} from './business-ontology-read.service';
import { BusinessProjectionService } from './business-projection.service';
import {
  MAX_DOMAIN_ASSIGN_CONCEPTS,
  cleanDomainName,
  conceptDomain,
  existingSpelling,
  listDocumentDomains,
  withDomain,
  type DomainCount,
} from './business-domains';

type Origin = 'seeded' | 'user' | 'import';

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
}

interface WriteOptions {
  userId: string | null;
  /** Origin of concepts this write adds. */
  origin: Origin;
  /** Review status of concepts this write adds. */
  reviewStatus: 'draft' | 'reviewed';
  dryRun?: boolean;
  /** Expected layer version (If-Match on import). */
  expectedLayerVersion?: number;
}

export interface WriteResult {
  dryRun: boolean;
  diff: LayerDiff;
  /** Warnings (and, in a dry run, errors). */
  problems: BusinessProblem[];
  valid: boolean;
  /** Layer version after the write (unchanged in a dry run). */
  layerVersion: number;
}

/** `POST /import`: the diff by concept name, the problems and the layer version. */
export type ImportResult = Omit<WriteResult, 'diff'> & LayerDiff;

export interface ConceptWriteResult {
  concept: ConceptDetail;
  warnings: BusinessProblem[];
  layerVersion: number;
}

export interface ImportRequest {
  mode: 'replace' | 'merge';
  dryRun?: boolean;
  /** Ossie ontology document: an object, or YAML/JSON text. */
  ontology: unknown;
  /** Optional Ossie mapping document: an object, or YAML/JSON text. */
  mapping?: unknown;
}

export interface ValidateRequest {
  ontology?: unknown;
  mapping?: unknown;
  concept?: unknown;
  conceptMapping?: unknown;
  /** With `concept`: the stored name it replaces (a rename). */
  originalName?: string;
}

/** `POST /domains/assign|rename|remove`: the layer version after the write and the domains as they now are. */
export interface DomainWriteResult {
  layerVersion: number;
  /** Concepts whose domain changed. */
  changed: number;
  domains: DomainCount[];
}

/** Thrown inside a transaction when another write changed the layer first. */
class LayerConflict extends Error {}

const TX_OPTIONS = { maxWait: 10_000, timeout: 60_000 };

function clone<T>(v: T): T {
  return v === undefined ? v : (JSON.parse(JSON.stringify(v)) as T);
}

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function json(v: unknown): Prisma.InputJsonValue | typeof Prisma.DbNull {
  return v === null || v === undefined ? Prisma.DbNull : (v as Prisma.InputJsonValue);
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
 *    layer version (optimistic: a concurrent write gives 409),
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
    const result = await this.write(ontologyId, { userId, origin: 'user', reviewStatus: 'reviewed' }, (layer) => {
      if (name !== undefined && layer.concepts.some((c) => c.name === name)) {
        throw new ConflictException({ message: `A concept named "${name}" already exists`, details: { reason: 'exists', concept: name } });
      }
      return {
        ontology: { ...layer.document, concepts: [...layer.document.concepts, body as ConceptDocument] },
        mappings: layer.mappings,
        focus: name,
      };
    });
    await this.audit(userId, 'ontology.concept_created', ontologyId, {
      ontologyId,
      concept: name,
      relationshipCount: isObject(body) && Array.isArray(body.relationships) ? body.relationships.length : 0,
    });
    await this.refresh(ontologyId, result.diff);
    return this.conceptResult(ontologyId, name as string, result);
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
    const result = await this.write(ontologyId, { userId, origin: 'user', reviewStatus: 'reviewed' }, (layer) => {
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
      return { ontology, mappings, renames, focus: newName };
    });
    await this.audit(userId, 'ontology.concept_updated', ontologyId, {
      ontologyId,
      concept: newName,
      ...(newName !== name ? { renamedFrom: name, referencesRewritten: rewritten.length } : {}),
      relationshipCount: isObject(body) && Array.isArray(body.relationships) ? body.relationships.length : 0,
    });
    await this.refresh(ontologyId, result.diff, newName !== name ? [name] : []);
    const out = await this.conceptResult(ontologyId, newName, result);
    return { ...out, ...(newName !== name ? { renamedFrom: name } : {}), rewritten };
  }

  /** `DELETE /concepts/:name`. 409 with the references while another concept names it. */
  async deleteConcept(ontologyId: string, name: string, expectedVersion: number | undefined, userId: string): Promise<void> {
    const result = await this.write(ontologyId, { userId, origin: 'user', reviewStatus: 'reviewed' }, (layer) => {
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
    const result = await this.write(ontologyId, { userId, origin: 'user', reviewStatus: 'reviewed' }, (layer) => {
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
   * without a mapping document the mappings of concepts that remain are
   * kept. `merge`: imported concepts and mappings are added or replace those
   * of the same name; the rest stays. `dryRun` returns the diff and every
   * problem and writes nothing.
   */
  async importLayer(
    ontologyId: string,
    request: ImportRequest,
    expectedLayerVersion: number | undefined,
    userId: string,
  ): Promise<ImportResult> {
    const ontology = this.parseDocument(request.ontology, 'ontology');
    const mapping = request.mapping === undefined || request.mapping === null ? undefined : this.parseDocument(request.mapping, 'mapping');
    const result = await this.write(
      ontologyId,
      { userId, origin: 'import', reviewStatus: 'reviewed', dryRun: request.dryRun === true, expectedLayerVersion },
      (layer) => this.importMutation(layer, ontology, mapping, request.mode, false),
    );
    if (!result.dryRun) {
      await this.audit(userId, 'ontology.business_imported', ontologyId, {
        ontologyId,
        mode: request.mode,
        added: result.diff.added.length,
        changed: result.diff.changed.length,
        removed: result.diff.removed.length,
        warnings: result.problems.length,
      });
      await this.refresh(ontologyId, result.diff);
    }
    const { diff, ...rest } = result;
    return { ...rest, ...diff };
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
   */
  async seed(
    ontologyId: string,
    documents: { ontology: Pick<OntologyDocument, 'concepts'> & Partial<OntologyDocument>; mapping?: MappingDocument },
    mode: 'replace' | 'add_missing' | 'map_unmapped',
    userId: string | null,
    /** False when the caller projects the concepts itself. */
    project = true,
  ): Promise<WriteResult> {
    const result = await this.write(ontologyId, { userId, origin: 'seeded', reviewStatus: 'draft' }, (layer) =>
      mode === 'map_unmapped'
        ? this.mapUnmappedMutation(layer, documents.ontology.concepts, documents.mapping?.concept_mappings ?? [])
        : this.importMutation(layer, documents.ontology, documents.mapping, mode === 'replace' ? 'replace' : 'merge', mode === 'add_missing'),
    );
    await this.audit(userId, 'ontology.business_seeded', ontologyId, {
      ontologyId,
      mode,
      added: result.diff.added.length,
      changed: result.diff.changed.length,
      removed: result.diff.removed.length,
    });
    if (project) await this.refresh(ontologyId, result.diff);
    return result;
  }

  /**
   * `POST /validate`: validate without saving. With `ontology`, the given
   * document (and `mapping`) alone; otherwise the stored layer with `concept`
   * (replacing `originalName` or the concept of the same name, or added),
   * `conceptMapping` or a whole `mapping` document applied.
   */
  async validate(ontologyId: string, request: ValidateRequest): Promise<{ valid: boolean; problems: BusinessProblem[] }> {
    if (request.ontology !== undefined) {
      const ontology = this.parseDocument(request.ontology, 'ontology');
      const mapping = request.mapping === undefined ? undefined : this.parseDocument(request.mapping, 'mapping');
      const layer = await this.reader.loadLayer(ontologyId, { withSemanticModel: true });
      const { problems } = validateBusinessModel({ ontology, mapping, semanticModel: layer.ontology.semanticModel ?? undefined });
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
    const { problems } = validateBusinessModel({ ontology, mapping, semanticModel: layer.ontology.semanticModel ?? undefined });
    const mappingList = isObject(mapping) && Array.isArray(mapping.concept_mappings) ? (mapping.concept_mappings as ConceptMapping[]) : mappings;
    return { valid: isValid({ problems }), problems: annotateProblems(problems, ontology, mappingList) };
  }

  // -------------------------------------------------------------------------
  // Domains (SMQ.20, #483): the `knecta:domain` annotation of concepts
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
    const result = await this.writeDomains(ontologyId, expectedLayerVersion, userId, (layer) => {
      const known = new Set(layer.concepts.map((c) => c.name));
      const unknown = names.filter((n) => !known.has(n));
      if (unknown.length > 0) {
        throw new UnprocessableEntityException({
          code: 'CONCEPTS_NOT_FOUND',
          message: `${unknown.length} concept${unknown.length === 1 ? ' is' : 's are'} not in this ontology; nothing was changed`,
          details: { unknown },
        });
      }
      domain = wanted === null ? null : existingSpelling(layer.document.concepts, wanted);
      const target = new Set(names);
      return (c) => (target.has(c.name) ? domain : undefined);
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
   * `POST /domains/rename`: every concept of `from` moves to `to`; when `to`
   * is already a domain this merges the two. `from` is matched exactly: 404
   * `DOMAIN_NOT_FOUND` when no concept has it. `to` takes the spelling of
   * another domain that differs only by letter case.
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
    const result = await this.writeDomains(ontologyId, expectedLayerVersion, userId, (layer) => {
      this.requireDomain(layer, from);
      to = existingSpelling(layer.document.concepts, wanted, from);
      merged = layer.document.concepts.some((c) => conceptDomain(c) === to);
      return (c) => (conceptDomain(c) === from ? to : undefined);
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
   * `POST /domains/remove`: the concepts of the domain become unassigned.
   * No concept is deleted. 404 `DOMAIN_NOT_FOUND` when no concept has it.
   */
  async removeDomain(
    ontologyId: string,
    request: { domain: string },
    expectedLayerVersion: number | undefined,
    userId: string,
  ): Promise<DomainWriteResult> {
    const name = typeof request.domain === 'string' ? request.domain.trim() : '';
    const result = await this.writeDomains(ontologyId, expectedLayerVersion, userId, (layer) => {
      this.requireDomain(layer, name);
      return (c) => (conceptDomain(c) === name ? null : undefined);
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
      undefined,
      userId,
      () => (c) => (conceptDomain(c) === null && Object.prototype.hasOwnProperty.call(assign, c.name) ? assign[c.name] : undefined),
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
   * One domain write: `plan` reads the layer (and may refuse), then says per
   * concept the domain it gets (`null` clears it, `undefined` leaves it).
   * Concepts keep their origin and review status; nothing but the annotation
   * changes. The projection is refreshed once, for the changed concepts.
   */
  private async writeDomains(
    ontologyId: string,
    expectedLayerVersion: number | undefined,
    userId: string | null,
    plan: (layer: BusinessLayer) => (concept: ConceptDocument) => string | null | undefined,
    versionRequired = true,
  ): Promise<DomainWriteResult> {
    if (versionRequired && expectedLayerVersion === undefined) {
      throw new HttpException(
        { message: 'If-Match with the layer version (from GET /business) is required to change domains' },
        HttpStatus.PRECONDITION_REQUIRED,
      );
    }
    let domains: DomainCount[] = [];
    const result = await this.write(ontologyId, { userId, origin: 'user', reviewStatus: 'reviewed', expectedLayerVersion }, (layer) => {
      const domainFor = plan(layer);
      const concepts = layer.document.concepts.map((c) => {
        const next = domainFor(c);
        return next === undefined || next === conceptDomain(c) ? c : withDomain(c, next);
      });
      domains = listDocumentDomains(concepts).domains;
      return { ontology: { ...layer.document, concepts }, mappings: layer.mappings };
    });
    await this.refresh(ontologyId, result.diff);
    return { layerVersion: result.layerVersion, changed: result.diff.changed.length, domains };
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

  private requireDomain(layer: BusinessLayer, name: string): void {
    if (name === '' || !layer.document.concepts.some((c) => conceptDomain(c) === name)) {
      throw new NotFoundException({ code: 'DOMAIN_NOT_FOUND', message: 'No concept of this ontology is in that domain' });
    }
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

  private importMutation(
    layer: BusinessLayer,
    ontologyInput: unknown,
    mappingInput: unknown,
    mode: 'replace' | 'merge',
    addOnly: boolean,
  ): Mutation {
    const imported = isObject(ontologyInput) && Array.isArray(ontologyInput.concepts) ? (clone(ontologyInput) as unknown as OntologyDocument) : null;
    const rawMapping = isObject(mappingInput) ? clone(mappingInput) : mappingInput;
    const importedMappings =
      isObject(rawMapping) && Array.isArray(rawMapping.concept_mappings) ? (rawMapping.concept_mappings as ConceptMapping[]) : undefined;
    if (!imported) {
      // Not even a list of concepts: validate as given so the problems say why.
      return { ontology: ontologyInput as OntologyDocument, mappings: [], mappingDocument: rawMapping };
    }
    delete imported.ontology_mappings;
    delete imported.version;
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

  /**
   * Load, mutate, validate and write in one transaction. Retries once when
   * another write changed the layer in between; 409 after that.
   */
  private async write(ontologyId: string, options: WriteOptions, mutate: (layer: BusinessLayer) => Mutation): Promise<WriteResult> {
    for (let attempt = 0; ; attempt++) {
      try {
        return await this.prisma.$transaction(async (tx) => {
          const layer = await this.reader.loadLayer(ontologyId, { withSemanticModel: true, client: tx });
          const layerVersion = layer.model?.version ?? 0;
          if (options.expectedLayerVersion !== undefined && options.expectedLayerVersion !== layerVersion) {
            throw new ConflictException({
              message: 'The business model changed since it was read',
              details: { reason: 'stale', currentVersion: layerVersion },
            });
          }
          // The steps below are synchronous and slow on a large layer: requests are answered between them.
          await yieldToEventLoop();
          const m = mutate(layer);
          const mappingDocument = m.mappingDocument ?? mappingDocumentOf({ ...layer, document: m.ontology }, m.mappings);
          const { problems } = validateBusinessModel({
            ontology: m.ontology,
            mapping: mappingDocument,
            semanticModel: layer.ontology.semanticModel ?? undefined,
          });
          const mappingList = isObject(mappingDocument) && Array.isArray(mappingDocument.concept_mappings)
            ? (mappingDocument.concept_mappings as ConceptMapping[])
            : m.mappings;
          await yieldToEventLoop();
          const annotated = annotateProblems(problems, m.ontology, mappingList);
          const valid = isValid({ problems });
          if (options.dryRun) {
            return { dryRun: true, diff: this.safeDiff(layer, m), problems: annotated, valid, layerVersion };
          }
          if (!valid) throw this.unprocessable(annotated);
          const diff = diffLayers(
            { concepts: layer.document.concepts, mappings: layer.mappings },
            { concepts: m.ontology.concepts, mappings: m.mappings },
            m.renames,
          );
          await yieldToEventLoop();
          const nextVersion = await this.apply(tx, ontologyId, layer, m, diff, options);
          return { dryRun: false, diff, problems: annotated, valid, layerVersion: nextVersion };
        }, TX_OPTIONS);
      } catch (error) {
        const conflict =
          error instanceof LayerConflict ||
          (error instanceof Prisma.PrismaClientKnownRequestError && (error.code === 'P2002' || error.code === 'P2034'));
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

  private safeDiff(layer: BusinessLayer, m: Mutation): LayerDiff {
    try {
      return diffLayers(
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

  /** Write the diff; returns the new layer version. */
  private async apply(
    tx: Prisma.TransactionClient,
    ontologyId: string,
    layer: BusinessLayer,
    m: Mutation,
    diff: LayerDiff,
    options: WriteOptions,
  ): Promise<number> {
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
      await tx.ontologyBusinessModel.create({ data: { ontologyId, ...rootData, version: 1, createdByUserId: userId } });
      version = 1;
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
    const mappingByConcept = new Map(m.mappings.map((cm) => [cm.concept, cm]));
    const changed = new Set(diff.changed);
    const added = new Set(diff.added);

    // Removed concepts (relationships and mappings cascade).
    const removedIds = diff.removed.map((n) => storedByName.get(n)?.id).filter((id): id is string => !!id);
    if (removedIds.length > 0) await tx.ontologyConcept.deleteMany({ where: { id: { in: removedIds } } });

    // Positions: keep stored ones and append new concepts when that keeps the
    // document order; otherwise number every concept by its index.
    const maxPosition = layer.concepts.reduce((max, c) => Math.max(max, c.position), -1);
    let next = maxPosition + 1;
    const candidate = m.ontology.concepts.map((c) => {
      const stored = storedByName.get(oldNameOf.get(c.name) ?? c.name);
      return stored && !added.has(c.name) ? stored.position : next++;
    });
    const ordered = candidate.every((p, i) => i === 0 || candidate[i - 1] < p);
    const positionOf = (i: number) => (ordered ? candidate[i] : i);

    const conceptRows: Prisma.OntologyConceptCreateManyInput[] = [];
    const relationshipRows: Prisma.OntologyConceptRelationshipCreateManyInput[] = [];
    const mappingRows: Prisma.OntologyConceptMappingCreateManyInput[] = [];
    const rewriteIds: string[] = [];

    const addChildren = (conceptId: string, doc: ConceptDocument) => {
      const { relationships } = conceptToRow(doc);
      for (const r of relationships) {
        relationshipRows.push({
          conceptId,
          ontologyId,
          name: r.name,
          description: r.description,
          roles: r.roles as unknown as Prisma.InputJsonValue,
          multiplicity: r.multiplicity,
          verbalizes: r.verbalizes,
          derivedBy: r.derivedBy,
          requires: r.requires,
          iri: r.iri,
          annotations: json(r.annotations),
          position: r.position,
          createdByUserId: userId,
          updatedByUserId: userId,
        });
      }
      const cm = mappingByConcept.get(doc.name);
      if (cm && (cm.object_mappings !== undefined || cm.link_mappings !== undefined)) {
        const row = conceptMappingToRow(cm);
        mappingRows.push({
          conceptId,
          ontologyId,
          objectMappings: row.objectMappings as unknown as Prisma.InputJsonValue,
          linkMappings: row.linkMappings as unknown as Prisma.InputJsonValue,
          createdByUserId: userId,
          updatedByUserId: userId,
        });
      }
    };

    for (let i = 0; i < m.ontology.concepts.length; i++) {
      const doc = m.ontology.concepts[i];
      const position = positionOf(i);
      const { concept } = conceptToRow(doc);
      const data = {
        name: concept.name,
        type: concept.type,
        description: concept.description,
        extends: concept.extends,
        identifyBy: concept.identifyBy,
        derivedBy: concept.derivedBy,
        requires: concept.requires,
        iri: concept.iri,
        annotations: json(concept.annotations),
        domain: concept.domain,
        displayName: concept.displayName,
        synonyms: concept.synonyms,
        position,
        updatedByUserId: userId,
      };
      if (added.has(doc.name)) {
        const id = randomUUID();
        conceptRows.push({
          id,
          ontologyId,
          ...data,
          origin: options.origin,
          reviewStatus: options.reviewStatus,
          version: 1,
          createdByUserId: userId,
        });
        addChildren(id, doc);
        continue;
      }
      const stored = storedByName.get(oldNameOf.get(doc.name) ?? doc.name);
      if (!stored) continue;
      if (changed.has(doc.name)) {
        await tx.ontologyConcept.update({ where: { id: stored.id }, data: { ...data, version: { increment: 1 } } });
        rewriteIds.push(stored.id);
        addChildren(stored.id, doc);
      } else if (stored.position !== position) {
        await tx.ontologyConcept.update({ where: { id: stored.id }, data: { position } });
      }
    }

    if (rewriteIds.length > 0) {
      await tx.ontologyConceptRelationship.deleteMany({ where: { conceptId: { in: rewriteIds } } });
      await tx.ontologyConceptMapping.deleteMany({ where: { conceptId: { in: rewriteIds } } });
    }
    if (conceptRows.length > 0) await tx.ontologyConcept.createMany({ data: conceptRows });
    if (relationshipRows.length > 0) await tx.ontologyConceptRelationship.createMany({ data: relationshipRows });
    if (mappingRows.length > 0) await tx.ontologyConceptMapping.createMany({ data: mappingRows });
    return version;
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

  private async conceptResult(ontologyId: string, name: string, result: WriteResult): Promise<ConceptWriteResult> {
    const layer = await this.reader.loadLayer(ontologyId);
    const stored = layer.concepts.find((c) => c.name === name);
    if (!stored) throw new NotFoundException(`Concept "${name}" not found in this ontology`);
    return { concept: describeConcept(layer, stored), warnings: result.problems, layerVersion: result.layerVersion };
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
    const names = [...new Set([...diff.added, ...diff.changed, ...diff.removed, ...extra])];
    if (names.length === 0) return;
    try {
      await this.projection.refresh(ontologyId, names);
    } catch (error) {
      this.logger.error(
        `Business projection refresh failed for ontology ${ontologyId} (${names.length} concepts): ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }
}
