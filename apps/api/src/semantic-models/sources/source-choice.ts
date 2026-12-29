/**
 * The source a request names for a table (#647, design record 8.9): one the
 * model has, by its key, or a connection and database, which the model need
 * not have yet. A new source is stored by the write that adds its first
 * dataset; until then it has only the key it would get.
 */
import { BadRequestException, ForbiddenException, Injectable, UnprocessableEntityException } from '@nestjs/common';
import type { RequestUser } from '../../auth/interfaces/authenticated-user.interface';
import { PERMISSIONS } from '../../common/constants/roles.constants';
import { PrismaService } from '../../prisma/prisma.service';
import { SemanticModelsService } from '../semantic-models.service';
import { isQueryDataset, setQuerySources, setSourceKey, sourceOfDataset, statedSourceKey, statedSourceKeys, type SourceRef } from './dataset-source';
import { normalizeSelection } from './run-selection';
import { RunSource, runScope, severalSources, withSourceKeys } from './run-sources';

export type SourceChoice = { sourceKey: string } | { connectionId: string; database: string };

/** The sources of the model with the chosen one among them. */
export interface ChosenSource {
  source: RunSource;
  database: string;
  sources: RunSource[];
  /** The chosen source when the model does not have it yet, else empty. */
  added: RunSource[];
}

/**
 * #1325: the database every table of a query has to name, or null. A request
 * named a database, and the source of the model that covers it reads every
 * database of its connection: the stored dataset would not say which one, so
 * only the query can. A table that names none, or another, is not read.
 */
export function databaseToName(choice: ChosenSource | null | undefined): string | null {
  return choice && !choice.source.databaseName && choice.database !== '' ? choice.database : null;
}

/** Whether a `datasetSource` names a connection, for `assertMayNameConnection`. */
export const namesConnection = (body: { datasetSource?: SourceChoice | null }): boolean => !!body.datasetSource && 'connectionId' in body.datasetSource;

/** 403 when a request names a connection and the user may not read connections. */
export function assertMayNameConnection(user: Pick<RequestUser, 'permissions'>, namesConnection: boolean): void {
  if (namesConnection && !user.permissions.includes(PERMISSIONS.CONNECTIONS_READ)) {
    throw new ForbiddenException('Naming a connection needs the permission connections:read');
  }
}

/** 400 `UNKNOWN_SOURCE`: the model has no source with the key. */
export function unknownSource(key: string): BadRequestException {
  return new BadRequestException({ code: 'UNKNOWN_SOURCE', message: 'The model has no such source', details: { keys: [key] } });
}

/** 422 `SOURCE_REQUIRED`: which connection the dataset is in cannot be told. */
export function sourceRequired(dataset: string): UnprocessableEntityException {
  return new UnprocessableEntityException({
    code: 'SOURCE_REQUIRED',
    message: `The model does not tell which of its connections the dataset ${dataset} belongs to`,
    details: { dataset },
  });
}

/**
 * #673: the `datasetSource` of a dataset whose source is a query. A query says
 * which source it reads by `source_keys`, and its rules are checked against
 * the sources the model has. So:
 *
 * - `{ sourceKey }` of a source the model has is the query's one source: the
 *   same as `source_keys: [key]` in the fragment, which is written here
 *   (mutates `dataset`). A fragment that states another source is 422
 *   `QUERY_DATASET_SOURCE_NOT_ALLOWED`; a key the model lacks is 400
 *   `UNKNOWN_SOURCE`.
 * - a connection and database is refused with 422
 *   `QUERY_DATASET_SOURCE_NOT_ALLOWED`, also when the model already reads it:
 *   placing the query in a new source would store a query nobody ran there.
 *   `POST elements/from-query` runs it first and takes one (#1325); the check
 *   of a dataset that is not stored takes one too (`readQueryIn`).
 *
 * Before anything is read or written. Returns true when the dataset is a query
 * dataset and the choice was taken here: the caller then places the dataset by
 * its `source_keys` and passes the choice no further.
 */
export function takeSourceChoiceOfQuery(dataset: unknown, choice: unknown, sources: readonly SourceRef[] = []): boolean {
  if (choice === undefined || choice === null || !isQueryDataset(dataset, sources)) return false;
  const key = (choice as { sourceKey?: unknown }).sourceKey;
  if (typeof key !== 'string' || key === '') {
    throw querySourceNotAllowed(
      'This route takes the key of a source the model has for a dataset from a query, never a connection. Send the query and the connection to `POST elements/from-query`, which runs the query there before it stores the dataset',
    );
  }
  if (!sources.some((s) => s.key === key)) throw unknownSource(key);
  placeQueryIn(dataset as object, key);
  return true;
}

/** #1325: a dataset from a query that is not stored reads the chosen source, which the model need not have yet (mutates it). The same 422 as above for a fragment that states another. */
export function readQueryIn(dataset: object, choice: ChosenSource): void {
  placeQueryIn(dataset, choice.source.key);
}

function placeQueryIn(dataset: object, key: string): void {
  const stated = [...new Set([...statedSourceKeys(dataset), ...(statedSourceKey(dataset) === null ? [] : [statedSourceKey(dataset)!])])];
  if (stated.some((k) => k !== key)) {
    throw querySourceNotAllowed('`datasetSource` names another source than the `source_keys` of the dataset: state one of them, or the same key in both');
  }
  setQuerySources(dataset, [key]);
}

function querySourceNotAllowed(message: string): UnprocessableEntityException {
  return new UnprocessableEntityException({ code: 'QUERY_DATASET_SOURCE_NOT_ALLOWED', message, details: { pointer: '/datasetSource' } });
}

@Injectable()
export class SourceChoiceService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly semanticModels: SemanticModelsService,
  ) {}

  /** 400 `UNKNOWN_SOURCE`; for a connection the model does not read yet also 404 and 422 `SOURCE_NOT_DISCOVERABLE`. */
  async choose(sources: readonly RunSource[], choice: SourceChoice): Promise<ChosenSource> {
    if ('sourceKey' in choice) {
      const source = sources.find((s) => s.key === choice.sourceKey);
      if (!source) throw unknownSource(choice.sourceKey);
      return { source, database: source.databaseName ?? '', sources: [...sources], added: [] };
    }
    const [table] = normalizeSelection([{ ...choice, schema: '', table: '' }]);
    const scope = runScope([table], [], sources);
    if (scope.added.length === 0) return chosen(scope, choice.database);
    await this.semanticModels.assertNewSources([table.connectionId]);
    const connections = await this.prisma.dataConnection.findMany({
      where: { id: table.connectionId },
      select: { id: true, name: true, dbType: true },
    });
    return chosen(runScope([table], connections, sources), choice.database);
  }
}

function chosen({ sources, added, tables }: ReturnType<typeof runScope>, database: string): ChosenSource {
  const source = sources.find((s) => s.key === tables[0].sourceKey)!;
  return { source, database: source.databaseName ?? database, sources, added };
}

/**
 * A dataset a person adds, in the document it goes into. With several sources
 * it names its own, and so does every dataset the model already has. 422
 * `SOURCE_REQUIRED` when neither the request nor the dataset tells which. Pure;
 * returns copies where it writes.
 */
export function placeDataset<D, F extends Record<string, any>>(
  document: D,
  fragment: F,
  modelSources: readonly RunSource[],
  choice: ChosenSource | null,
): { document: D; fragment: F; sources: readonly RunSource[] } {
  const sources = choice?.sources ?? modelSources;
  if (sources.length === 0) return { document, fragment, sources };
  if (!choice) assertKnownSource(fragment, sources);
  // #676: a query over several sources is in none of them: its `source_keys` name every source it reads, and no `source_key` is written
  const queryKeys = !choice && isQueryDataset(fragment, sources) ? [...new Set(statedSourceKeys(fragment))] : [];
  if (queryKeys.length > 1) {
    if (queryKeys.some((key) => !sources.some((s) => s.key === key))) throw sourceRequired(String(fragment.name ?? ''));
    return { document: withSourceKeys(document, modelSources), fragment, sources };
  }
  const source = choice?.source ?? sourceOfDataset(fragment, sources);
  if (!source) throw sourceRequired(String(fragment.name ?? ''));
  const own = JSON.parse(JSON.stringify(fragment)) as F;
  if (severalSources(sources)) setSourceKey(own, source.key);
  else if (choice) setSourceKey(own, null);
  return { document: severalSources(sources) ? withSourceKeys(document, modelSources) : document, fragment: own, sources };
}

/** 422 `SOURCE_REQUIRED` when a dataset names a source that the model does not have; `stored` may already name it. */
export function assertKnownSource(fragment: Record<string, any>, sources: readonly RunSource[], stored?: unknown): void {
  const key = statedSourceKey(fragment);
  if (sources.length === 0 || key === null || key === statedSourceKey(stored) || sources.some((s) => s.key === key)) return;
  throw sourceRequired(String(fragment.name ?? ''));
}
