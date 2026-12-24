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
import { isQueryDataset, setSourceKey, sourceOfDataset, statedSourceKey, type SourceRef } from './dataset-source';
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
 * #673: a dataset whose source is a query takes no `datasetSource`. A query
 * says which source it reads by `source_keys`, and its rules were checked
 * against the sources the model has: placing it in another one, or in a new
 * one, would store a query nobody checked there. 422
 * `QUERY_DATASET_SOURCE_NOT_ALLOWED`, before anything is read or written.
 */
export function assertNoSourceChoiceForQuery(dataset: unknown, choice: unknown, sources: readonly SourceRef[] = []): void {
  if (choice === undefined || choice === null || !isQueryDataset(dataset, sources)) return;
  throw new UnprocessableEntityException({
    code: 'QUERY_DATASET_SOURCE_NOT_ALLOWED',
    message:
      'A dataset from a query reads the source its query names (`source_keys`); `datasetSource` applies to the table of a dataset. Add the source to the model first',
    details: { pointer: '/datasetSource' },
  });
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
