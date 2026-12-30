/**
 * SMQ.16 (#324): regenerate part of a semantic model, read its schema drift,
 * and apply or dismiss the regenerated version of one element.
 *
 * - `POST /semantic-models/:id/runs` starts a regeneration run;
 *   `POST /semantic-models/runs/:runId/stream` only follows it (AgentLog).
 * - `GET /semantic-models/:id/drift` compares the model with the live catalog
 *   (read-only, no model call).
 * - `GET /semantic-models/:id/elements/:elementId` gives the element's
 *   fragment and its regenerated proposal; `POST .../proposal` applies or
 *   dismisses it with `If-Match`.
 */
import { providerFaultText } from '../utils/providerFault';
import { api, ApiError } from './api';
import { catalogFailureMessage } from './catalogFailure';
import { CONNECTION_ACCESS_REQUIRED } from './errorCodes';
import type { SemanticModelRun, SemanticModelSource, TableRequest } from '../types';
import type { RegenerationReport, RegenerationScope, SemanticModelRunReport } from './semanticModelRuns';
import { listElements, type ElementKind, type ElementQuery, type ModelElement } from './semanticModelElements';
import { contextSizeMessage } from './semanticModelSuggestions';

export type { RegenerationScope } from './semanticModelRuns';

export interface RegenerationRequest {
  scope: RegenerationScope;
  /** Dataset names of the model (scopes `datasets` and `context_change`). */
  datasets?: string[];
  /** Scope `new_tables`, optional for `failed_tables`. A model with several sources names the source of each. */
  tables?: TableRequest[];
  instructions?: string;
  includeMetrics?: boolean;
  /** SMS.1: `model` (default) reads the saved generation context; `override` reads `context` for this run. */
  contextMode?: 'model' | 'override';
  /** With `override` (no length limit; "" runs without a context). */
  context?: string;
  /** With `override`: also save `context` as the model's generation context. */
  saveContext?: boolean;
}

/** A failed table that no later run recovered (`GET /semantic-models/:id`). */
/** Where an entry is; only with several sources, and the database only when the source has several. */
export interface EntryScope {
  sourceKey?: string;
  database?: string;
  /** #676: the sources of a dataset whose query reads several connections, in place of `sourceKey`. */
  sourceKeys?: string[];
}

export interface OutstandingFailedTable extends EntryScope {
  table: string;
  reasonCode: string;
  message: string;
  runId: string;
  /** #673: what failed is a query dataset; `table` is then `(query).<dataset>`, which is no table. */
  sourceKind?: 'query';
  dataset?: string;
}

export function createRegenerationRun(modelId: string, body: RegenerationRequest, modelVersion?: number): Promise<SemanticModelRun> {
  return api.post<SemanticModelRun>(
    `/semantic-models/${modelId}/runs`,
    body,
    modelVersion !== undefined ? { headers: { 'If-Match': `"${modelVersion}"` } } : undefined,
  );
}

// ---------------------------------------------------------------- drift

export type DriftStatus = 'checked' | 'partial' | 'inconclusive';

/** What could be read of one source of the model. */
export interface SourceDrift {
  key: string;
  /** `partial`: part of it was not read. `unavailable`: nothing was, so its changes are unknown. */
  status: 'checked' | 'partial' | 'unavailable';
  reasonCode?: string;
}

/** #673: an entry of a dataset whose source is a query. Its `table` is empty: the columns are those of the query's result. */
export interface FromQuery {
  sourceKind?: 'query';
}

export interface SchemaDrift {
  semanticModelId: string;
  modelVersion: number;
  checkedAt: string;
  status: DriftStatus;
  schemas: ({ schema: string; status: 'checked' | 'inconclusive'; reasonCode?: string } & EntryScope)[];
  newTables: ({ table: string; type: string; previouslyFailed: boolean } & EntryScope)[];
  removedTables: ({ dataset: string; table: string } & EntryScope & FromQuery)[];
  newColumns: ({ dataset: string; table: string; column: string; dataType: string } & EntryScope & FromQuery)[];
  removedColumns: ({ dataset: string; table: string; field: string; column: string } & EntryScope & FromQuery)[];
  changedTypes: ({ dataset: string; table: string; field: string; column: string; modelType: string; liveType: string } & EntryScope & FromQuery)[];
  /**
   * Without a source key for a dataset whose source is not known (`source_unknown`).
   * A query dataset that was not compared is here with its reason, never left out.
   * `column`: of a query over several connections, the column of `table` the reason is about (`input_type_not_supported`).
   */
  inconclusiveTables: ({ dataset: string; table: string; column?: string; reasonCode: string } & EntryScope & FromQuery)[];
  uncheckedFields: number;
  counts: { newTables: number; removedTables: number; newColumns: number; removedColumns: number; changedTypes: number };
  failedTables?: OutstandingFailedTable[];
  /** Only for a model with several sources. */
  sources?: SourceDrift[];
}

export function getSchemaDrift(modelId: string): Promise<SchemaDrift> {
  return api.get<SchemaDrift>(`/semantic-models/${modelId}/drift`);
}

/** Words for a failed schema check. A 429 says when to try again, never the API's own message. */
export function driftErrorMessage(err: unknown): string {
  if (err instanceof ApiError && err.status === 429) {
    const s = Number((err.details as { retryAfterSeconds?: unknown } | undefined)?.retryAfterSeconds);
    const wait = Number.isFinite(s) && s > 0 ? Math.ceil(s) : null;
    return wait
      ? `Too many schema checks in a short time. Try again in ${wait} ${wait === 1 ? 'second' : 'seconds'}.`
      : 'Too many schema checks in a short time. Try again in a minute.';
  }
  return err instanceof Error ? err.message : 'The schema check failed';
}

/** Total number of changes the drift found. */
export function driftChangeCount(d: SchemaDrift): number {
  const c = d.counts;
  return c.newTables + c.removedTables + c.newColumns + c.removedColumns + c.changedTypes;
}

// ---------------------------------------------------------------- proposals

export interface ElementDetail extends Omit<ModelElement, 'name' | 'dataset' | 'summary' | 'regeneratedProposal' | 'reviewCounts'> {
  fragment: Record<string, unknown> | null;
  regeneratedProposal: { runId: string | null; fragment: Record<string, unknown> } | null;
  modelVersion: number;
}

export function getElementDetail(modelId: string, elementId: string): Promise<ElementDetail> {
  return api.get<ElementDetail>(`/semantic-models/${modelId}/elements/${elementId}`);
}

export type ProposalAction = 'apply' | 'dismiss';

export interface ProposalResult {
  action: ProposalAction;
  modelVersion: number;
  element: unknown;
}

export function resolveProposal(modelId: string, elementId: string, action: ProposalAction, modelVersion: number): Promise<ProposalResult> {
  return api.post<ProposalResult>(`/semantic-models/${modelId}/elements/${elementId}/proposal`, { action }, { headers: { 'If-Match': `"${modelVersion}"` } });
}

/** Elements asked for one by one; above it their list is read. */
const FEW = 3;

/**
 * Which of the elements a run gave a new version (`report.regeneration.items.proposals`)
 * still wait for a decision, in the order of the report. Fields are read by
 * dataset, the others by kind, and no page after the last one that is needed.
 */
export async function getWaitingProposals(modelId: string, { items, datasets }: Pick<RegenerationReport, 'items' | 'datasets'>): Promise<ModelElement[]> {
  const ids = (items.proposals ?? []).filter((id) => !id.startsWith('+'));
  const wanted = new Set(ids);
  const groups = new Map<string, { query: ElementQuery; keys: string[] }>();
  for (const id of ids) {
    const at = id.indexOf(':');
    const [kind, key] = [id.slice(0, at) as ElementKind, id.slice(at + 1)];
    const dataset = kind === 'field' ? datasets.find((d) => key.startsWith(`${d}.`)) : undefined;
    const name = `${kind}:${dataset ?? ''}`;
    const group = groups.get(name) ?? { query: { kind, dataset }, keys: [] };
    group.keys.push(key);
    groups.set(name, group);
  }
  const found = new Map<string, ModelElement>();
  const read = async (query: ElementQuery) => {
    const page = await listElements(modelId, { ...query, pageSize: 100 });
    for (const el of page.items) if (wanted.has(`${el.kind}:${el.key}`)) found.set(`${el.kind}:${el.key}`, el);
    return page.totalPages;
  };
  await Promise.all(
    [...groups.values()].map(async ({ query, keys }) => {
      if (keys.length <= FEW) {
        for (const q of keys) await read({ ...query, q });
        return;
      }
      const missing = () => keys.some((key) => !found.has(`${query.kind}:${key}`));
      for (let page = 1, pages = 1; page <= pages && missing(); page += 1) pages = await read({ ...query, page });
    }),
  );
  return ids.flatMap((id) => found.get(id) ?? []).filter((el) => el.regeneratedProposal);
}

// ---------------------------------------------------------------- run report

/** `report.regeneration` of a regeneration run: one type, kept with the run report's own types. */
export type { RegenerationReport } from './semanticModelRuns';

/** The regeneration block of a run's report, when the run is a regeneration. */
export function regenerationOf(run: { report?: unknown } | null | undefined): RegenerationReport | null {
  const r = (run?.report as Pick<SemanticModelRunReport, 'regeneration'> | null | undefined)?.regeneration;
  return r && typeof r === 'object' && r.merge ? r : null;
}

// ---------------------------------------------------------------- errors

/** The run that works already, when the API refused to start a second one (409 `RUN_IN_PROGRESS`); else null. */
export function runInProgressOf(err: unknown): string | null {
  if (!(err instanceof ApiError) || err.code !== 'RUN_IN_PROGRESS') return null;
  return (err.details as { runId?: string } | undefined)?.runId ?? null;
}

/** Words for a refused regeneration request, by the API's code. `canOpenProviders`: `useCanOpenLlmProviders()`. */
export function regenerationErrorMessage(err: unknown, canOpenProviders = false, sources: readonly SemanticModelSource[] = []): string {
  if (!(err instanceof ApiError)) return err instanceof Error ? err.message : 'The run could not be started';
  const size = contextSizeMessage(err);
  if (size) return size;
  const provider = providerFaultText(err.code, canOpenProviders);
  if (provider) return provider;
  const keys = ((err.details as { keys?: string[] } | undefined)?.keys ?? []).join(', ');
  switch (err.code) {
    case 'MODEL_VERSION_STALE':
      return 'Someone changed this model since you opened it. Reload to see the latest version, then try again.';
    case 'MODEL_EMPTY':
      return 'This model has no document yet, so there is nothing to regenerate.';
    case 'RUN_IN_PROGRESS':
      return 'Another run of this model is still working. Wait for it to finish, then try again.';
    case 'NO_FAILED_TABLES':
      return 'No failed tables are left to retry.';
    case 'TABLES_IN_MODEL':
      return `These tables are already in the model: ${keys || 'see the model'}.`;
    case 'UNKNOWN_DATASETS':
      return `These datasets are not in the model: ${keys || 'unknown'}.`;
    case 'DATASET_WITHOUT_TABLE':
      return `These datasets name neither a table nor a query as their source, so they cannot be regenerated: ${keys || 'unknown'}.`;
    case 'NOT_FAILED_TABLES':
      return `These tables are not on the failed list: ${keys || 'unknown'}.`;
    case 'UNKNOWN_SOURCE':
      return 'The model no longer has one of these connections. Reload to see its connections, then try again.';
    case CONNECTION_ACCESS_REQUIRED: {
      const refused = (err.details as { sourceKeys?: string[] } | undefined)?.sourceKeys ?? [];
      const names = [...new Set(sources.filter((s) => refused.includes(s.key)).map((s) => s.connectionName))];
      return names.length > 0 ? `This needs access to ${names.length === 1 ? 'the connection' : 'the connections'} ${names.join(', ')}. Ask its owner or an administrator for it.` : err.message;
    }
    case 'SOURCE_NOT_DISCOVERABLE':
      return catalogFailureMessage(err) ?? 'Knecta cannot list the tables of one of these connections. Test the connection first, then try again.';
    default:
      return err.message;
  }
}
