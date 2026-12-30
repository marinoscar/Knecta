/**
 * The connections of a semantic model and the person who changes it (ACC.5,
 * #1379; docs/specs/ACCESS-CONTROL.md, "The connection rule"). "Can edit" on a
 * model never opens its connection: a person without `use` on one it reads may
 * change texts, and neither what is read from that connection nor read it.
 *
 * Two checks. `assertMayRead` comes before anything is sent to a connection.
 * `guard` judges a write inside its transaction, by the model before and after
 * it (`withModelHistory`), so that no writer can leave it out.
 *
 * Asked anew each time: a removed grant works on the next request.
 */
import { ForbiddenException, Injectable, Optional } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { isAdministrator, type PersonActor } from '../../access/access-actor';
import { itemNotFound } from '../../access/access-items';
import { AccessService } from '../../access/access.service';
import type { ModelWriteGuard } from '../../change-history/model-history';
import { PrismaService } from '../../prisma/prisma.service';
import { spliceCandidate, type Candidate } from '../elements/candidate-fragment';
import { ElementDocumentError, definitionOf } from '../elements/element-document';
import type { RunSource } from '../sources/run-sources';
import { readModelSources, type ModelSource } from '../sources/source-rows';
import { sourceKeysOf, sourcesOfChange, sourcesOfElement, structureChanges, type ModelSide, type StructureChange } from './model-structure';

export const CONNECTION_ACCESS_REQUIRED = 'CONNECTION_ACCESS_REQUIRED';

/** `access.missingSources` of a semantic model: names only, for the notice of the editor. */
export interface MissingSource {
  sourceKey: string;
  connectionName: string;
  /** The display name of the owner of the connection, never an email. Null without an owner or a name. */
  ownerName: string | null;
}

type Db = Prisma.TransactionClient;
type SourceOfModel = Pick<RunSource, 'key' | 'connectionId'>;

/** 403: the person may change texts, and this needs the connection of these sources. */
export const connectionAccessRequired = (sourceKeys: readonly string[]): ForbiddenException =>
  new ForbiddenException({
    code: CONNECTION_ACCESS_REQUIRED,
    message: 'This needs access to a connection of the semantic model; without it you can change its texts only',
    details: { sourceKeys: [...sourceKeys] },
  });

export const isConnectionAccessRequired = (error: unknown): error is ForbiddenException =>
  error instanceof ForbiddenException && (error.getResponse() as { code?: unknown } | null)?.code === CONNECTION_ACCESS_REQUIRED;

/**
 * 403 `CONNECTION_ACCESS_REQUIRED` when a write changes more than texts and
 * names of what is read from one of the `missing` sources.
 */
export function assertStructureUnchanged(before: ModelSide, after: ModelSide, sources: readonly RunSource[], missing: ReadonlySet<string>): void {
  const concerned = new Set(refusedChanges(before, after, sources, missing).flatMap((r) => r.sourceKeys));
  if (concerned.size > 0) throw connectionAccessRequired(sources.map((s) => s.key).filter((key) => concerned.has(key)));
}

/** Each such change with the missing sources it is about. */
export function refusedChanges(
  before: ModelSide,
  after: ModelSide,
  sources: readonly RunSource[],
  missing: ReadonlySet<string>,
): { change: StructureChange; sourceKeys: string[] }[] {
  if (missing.size === 0) return [];
  return structureChanges(before, after, sources)
    .map((change) => ({ change, sourceKeys: sourcesOfChange(change, [before, after], sources).filter((key) => missing.has(key)) }))
    .filter(({ sourceKeys }) => sourceKeys.length > 0);
}

@Injectable()
export class ModelConnections {
  /** For answers that name only what the person reaches. */
  readonly access: AccessService;

  constructor(
    private readonly prisma: PrismaService,
    @Optional() access?: AccessService,
  ) {
    this.access = access ?? new AccessService(prisma);
  }

  /** Those on a connection the person may use: what may be looked up for work that goes on without the rest. */
  async usable<T extends { connectionId: string }>(person: PersonActor, items: readonly T[]): Promise<T[]> {
    const missing = await this.missingOf(person, items.map(({ connectionId }) => ({ key: connectionId, connectionId })));
    return items.filter(({ connectionId }) => !missing.has(connectionId));
  }

  /** The sources whose connection the person may not use, by key. No query for an administrator. */
  async missingOf(person: PersonActor, sources: readonly SourceOfModel[], db?: Db): Promise<Set<string>> {
    if (sources.length === 0 || isAdministrator(person)) return new Set();
    const usable = await this.access.describe(person, 'connection', [...new Set(sources.map((s) => s.connectionId.toLowerCase()))], db);
    return new Set(sources.filter((s) => !usable.has(s.connectionId.toLowerCase())).map((s) => s.key));
  }

  /** 403 unless the person may use the connection of each source; of those in `keys` when it is given. */
  async assertMayRead(person: PersonActor, sources: readonly SourceOfModel[], keys?: readonly string[] | null): Promise<void> {
    const wanted = keys ? sources.filter((s) => keys.includes(s.key)) : sources;
    const missing = await this.missingOf(person, wanted);
    if (missing.size > 0) throw connectionAccessRequired(wanted.map((s) => s.key).filter((key) => missing.has(key)));
  }

  /** The same for the sources of a model that is not read yet; every source of it. */
  async assertMayReadModel(person: PersonActor, semanticModelId: string): Promise<void> {
    if (isAdministrator(person)) return;
    await this.assertMayRead(person, await readModelSources(this.prisma, semanticModelId));
  }

  /** The same for what a read of these datasets of a document needs; every source when one of them does not tell. */
  async assertMayReadDatasets(person: PersonActor, sources: readonly RunSource[], datasets: readonly unknown[]): Promise<void> {
    const keys = datasets.map((dataset) => sourceKeysOf(dataset, sources));
    await this.assertMayRead(person, sources, keys.length === 0 || keys.includes(null) ? null : keys.flatMap((k) => k ?? []));
  }

  /** The same by the names of the datasets; every source when one is not in the document. */
  async assertMayReadDatasetsNamed(person: PersonActor, sources: readonly RunSource[], document: unknown, names: readonly string[]): Promise<void> {
    const datasets = (definitionOf(document)?.datasets ?? []) as { name?: unknown }[];
    const found = names.map((name) => (Array.isArray(datasets) ? datasets.find((d) => d?.name === name) : undefined));
    await this.assertMayReadDatasets(person, sources, found.includes(undefined) ? [] : found);
  }

  /** The sources one element of a document reads whose connection the person may not use. */
  async missingForElement(person: PersonActor, sources: readonly RunSource[], document: unknown, element: Parameters<typeof sourcesOfElement>[1]): Promise<string[]> {
    const missing = await this.missingOf(person, sources);
    return missing.size === 0 ? [] : sourcesOfElement(document, element, sources).filter((key) => missing.has(key));
  }

  /** 403 unless the person may use every connection one element of a document reads. */
  async assertMayReadElement(person: PersonActor, sources: readonly RunSource[], document: unknown, element: Parameters<typeof sourcesOfElement>[1]): Promise<void> {
    const missing = await this.missingForElement(person, sources, document, element);
    if (missing.length > 0) throw connectionAccessRequired(missing);
  }

  /**
   * Whether the person may make this change of a model: before a write that
   * asks the connections about it, and for a preview of one. The write is
   * judged again by `guard`.
   */
  async assertMayChange(person: PersonActor, sources: readonly RunSource[], before: ModelSide, after: ModelSide): Promise<void> {
    assertStructureUnchanged(before, after, sources, await this.missingOf(person, sources));
  }

  /**
   * The same for one element a person adds or replaces. One that does not fit
   * into the document is judged as a change of everything. Answers whether it
   * is an element of a connection the person may not use: nothing may be asked
   * of that connection then, although its texts may change.
   */
  async assertMayPut(person: PersonActor, sources: readonly RunSource[], document: unknown, candidate: Candidate, databaseType: string | null = null): Promise<boolean> {
    const missing = await this.missingOf(person, sources);
    if (missing.size === 0) return false;
    let after: unknown;
    try {
      after = spliceCandidate(document, candidate, databaseType).document;
    } catch (error) {
      if (error instanceof ElementDocumentError) throw connectionAccessRequired(sources.map((s) => s.key).filter((key) => missing.has(key)));
      throw error;
    }
    assertStructureUnchanged({ document, rejected: [] }, { document: after, rejected: [] }, sources, missing);
    if (candidate.kind !== 'dataset') return false;
    return sourceKeysOf(candidate.fragment, sources)?.some((key) => missing.has(key)) ?? true;
  }

  /** Judges a write of the person inside its transaction; sources it adds count. */
  guard(person: PersonActor): ModelWriteGuard {
    return async (tx, semanticModelId) => {
      if (isAdministrator(person)) return async () => undefined;
      const had = await readModelSources(tx, semanticModelId);
      return async (before, after) => {
        const sources = await readModelSources(tx, semanticModelId);
        assertStructureUnchanged({ ...before, sources: had }, after, sources, await this.missingOf(person, sources, tx));
      };
    };
  }

  /** `access` of one model beyond what every item has: whether the person may read its connections, and with `edit` which not. */
  async describeModel(person: PersonActor, semanticModelId: string, sources: readonly ModelSource[]): Promise<{ canReadWarehouse: boolean; missingSources?: MissingSource[] }> {
    const level = await this.access.levelOf(person, 'semantic_model', semanticModelId);
    if (!level) throw itemNotFound('semantic_model', semanticModelId);
    const missing = await this.missingOf(person, sources);
    const canReadWarehouse = missing.size === 0;
    if (level === 'use') return { canReadWarehouse };
    if (canReadWarehouse) return { canReadWarehouse, missingSources: [] };
    const without = sources.filter((s) => missing.has(s.key));
    const owners = await this.prisma.dataConnection.findMany({
      where: { id: { in: [...new Set(without.map((s) => s.connectionId))] } },
      select: { id: true, owner: { select: { displayName: true, providerDisplayName: true } } },
    });
    const nameOf = new Map(owners.map(({ id, owner }) => [id, owner?.displayName || owner?.providerDisplayName || null]));
    return {
      canReadWarehouse,
      missingSources: without.map((s) => ({ sourceKey: s.key, connectionName: s.connectionName, ownerName: nameOf.get(s.connectionId) ?? null })),
    };
  }
}

