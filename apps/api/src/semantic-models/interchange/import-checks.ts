/**
 * What the import into a model (#323) and a new model from a file (#958) say
 * the same way: reading the document of a request, the 422 of a document that
 * cannot be used, the source check in words, and the audit entry. The checks
 * themselves are in `import-document.ts` and `import-queries.ts`; the lookup of
 * the tables is `SemanticModelInterchangeService.checkSources`.
 */
import { Logger, UnprocessableEntityException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { ImportDocumentError, ImportFormat, LocatedProblem, parseImportDocument } from './import-document';
import { ReadDocument, readImportDocument } from './import-ossie-03';
import { IMPORT_QUERY_CODES } from './import-queries';

/** Whether every dataset `source` names a table or view on the model's connection. */
export interface SourceCheck {
  /** `checked`: every source was looked up; `inconclusive`: some could not be; `skipped`: no lookup ran. */
  status: 'checked' | 'inconclusive' | 'skipped';
  checked: number;
  /** For a query dataset (`sourceKind: 'query'`) `source` is a table its query reads, never the query. */
  missing: { dataset: string; source: string; pointer: string; sourceKind?: 'query' }[];
  unchecked: {
    dataset: string;
    source: string;
    pointer: string;
    reason: 'unparsed_source' | 'source_unknown' | 'listing_failed' | 'limit' | 'query_not_read' | 'connection_access_required';
    sourceKind?: 'query';
  }[];
  reason?: 'discovery_unavailable' | 'no_datasets';
}

/** How a background job follows and stops the lookup of the tables (OSL.14). */
export interface LookUpHooks {
  /** Told after each table listing: datasets looked up so far, of how many. */
  onTables?: (done: number, total: number) => void;
  /** Stops the lookup: it rejects with the reason of the signal. */
  signal?: AbortSignal;
  /** A table listing that takes longer fails with `SourceUnanswered`. */
  listingLimitMs?: number;
}

/** A connection that did not answer within the limit of a job. */
export class SourceUnanswered extends Error {
  constructor(readonly connectionId: string) {
    super('A connection did not answer');
    this.name = 'SourceUnanswered';
  }
}

/** How a new model is read and written by a caller that does more than the request (#1263). */
export interface NewModelHooks extends LookUpHooks {
  /** The document over its sources, once its checks passed: what would be or was stored. */
  onDocument?: (document: Record<string, unknown>) => void;
  /** `format` of the audit entry; else that of the request. */
  format?: string;
  /** Called before each part of the work; `save` only when not a dry run. */
  onStep?: (step: 'check_document' | 'look_up_tables' | 'save') => Promise<void>;
  /** Called last inside the transaction that creates the model. */
  onCreated?: (tx: Prisma.TransactionClient, semanticModelId: string) => Promise<void>;
}

/** The document of a request, read in the shape of either version; 422 when it cannot be. */
export function readRequestDocument(body: { document?: string | Record<string, unknown>; format?: ImportFormat }, maxValues?: number): ReadDocument {
  try {
    return readImportDocument(parseImportDocument(body.document, body.format, maxValues));
  } catch (err) {
    if (err instanceof ImportDocumentError) {
      throw new UnprocessableEntityException({ code: err.code, message: err.message, details: { problems: err.problems } });
    }
    throw err;
  }
}

/** 422 `IMPORT_INVALID`: the document breaks the schema of its version or Knecta's checks. */
export function importInvalid(specVersion: string, problems: LocatedProblem[], truncated: boolean): UnprocessableEntityException {
  return new UnprocessableEntityException({
    code: 'IMPORT_INVALID',
    message: `The document is not a valid Ossie ${specVersion} semantic model: ${problems.length} problem(s)`,
    details: { specVersion, problems, truncated },
  });
}

/** 422 `IMPORT_INVALID`: a query of the document reads a table that is not there. */
export function importQueriesInvalid(specVersion: string, problems: LocatedProblem[], truncated: boolean): UnprocessableEntityException {
  return new UnprocessableEntityException({
    code: 'IMPORT_INVALID',
    message: `The document has ${problems.length} dataset query problem(s)`,
    details: { specVersion, problems, truncated },
  });
}

export function skippedSources(): SourceCheck {
  return { status: 'skipped', checked: 0, missing: [], unchecked: [] };
}

/** The source check with its pointers in the document as given. */
export function sourcesAt(check: SourceCheck, { pointerOf }: ReadDocument): SourceCheck {
  const at = <T extends { pointer: string }>(entry: T): T => ({ ...entry, pointer: pointerOf(entry.pointer) });
  return { ...check, missing: check.missing.map(at), unchecked: check.unchecked.map(at) };
}

const queryReadsMissing = (m: SourceCheck['missing'][number]) =>
  `Dataset "${m.dataset}": its query reads ${m.source}, which is not a table or view on the connection`;

/** A table a query reads that the catalog does not list: the query cannot run, so each one blocks. */
export function missingQueryTables(sources: SourceCheck): LocatedProblem[] {
  return sources.missing
    .filter((m) => m.sourceKind === 'query')
    .map((m) => ({
      source: 'knecta' as const,
      severity: 'error' as const,
      code: IMPORT_QUERY_CODES.tableNotFound,
      pointer: m.pointer,
      message: queryReadsMissing(m),
      element: { kind: 'dataset' as const, key: m.dataset },
    }));
}

export function sourceWarnings(sources: SourceCheck): LocatedProblem[] {
  const out: LocatedProblem[] = sources.missing.map((m) => ({
    source: 'knecta' as const,
    severity: 'warning' as const,
    code: m.sourceKind === 'query' ? IMPORT_QUERY_CODES.tableNotFound : 'SOURCE_NOT_FOUND',
    pointer: m.pointer,
    message: m.sourceKind === 'query' ? queryReadsMissing(m) : `Dataset "${m.dataset}": its source is not a table or view on the connection`,
    element: { kind: 'dataset' as const, key: m.dataset },
  }));
  if (sources.status === 'inconclusive') {
    out.push({
      source: 'knecta',
      severity: 'warning',
      code: 'SOURCE_CHECK_INCONCLUSIVE',
      pointer: '',
      message: `${sources.unchecked.length} dataset source(s) could not be checked on the connection`,
      element: null,
    });
  }
  return out;
}

/** Audit meta holds ids, codes and counts only: never a document, a description, an expression or a source. */
export async function auditDocument(
  prisma: { auditEvent: { create(args: Prisma.AuditEventCreateArgs): PromiseLike<unknown> } },
  logger: Logger,
  { actorUserId, action, id }: { actorUserId: string; action: string; id: string },
  meta: Record<string, unknown>,
): Promise<void> {
  try {
    await prisma.auditEvent.create({
      data: { actorUserId, action, targetType: 'semantic_model', targetId: id, meta: meta as Prisma.InputJsonValue },
    });
  } catch (error) {
    logger.warn(`Audit ${action} for semantic model ${id} failed: ${error instanceof Error ? error.message : String(error)}`);
  }
}
