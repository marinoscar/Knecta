import { Injectable } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { SQL_FILE_PARTS } from '../context/context-part-kind';
import { holdModelUnlessDeleting } from '../deletion/model-deletion-guard';
import { runBulkTransaction } from '../elements/element-batch';
import {
  EVIDENCE_PARSER_VERSION,
  tableId,
  type ClaimKind,
  type ClaimSubject,
  type EvidenceClaim,
  type EvidenceReadSummary,
  type EvidenceSourceKind,
  type ExpressionFilter,
} from './claims';
import { ownerlessEvidenceDeletes, runEvidenceDeletes } from './evidence-rows';
import { mergeHistoryClaims, type HistoryRead } from './history-claims';

/** Whose evidence: a model's (with the run that read it), or a run's whose model does not exist yet. */
export type EvidenceOwner = { semanticModelId: string; runId?: string | null } | { semanticModelId?: null; runId: string };

/** The part of an owner's claims that one read covers: a kind of source, of some connections or of some files or views. */
export interface EvidenceScope {
  sourceKind: EvidenceSourceKind;
  /** All when absent. */
  sourceKeys?: readonly string[];
  sourceRefs?: readonly string[];
}

/** One read of one source. Codes, counts and times only. */
export interface EvidenceReadRecord {
  sourceKind: EvidenceSourceKind;
  status: 'read' | 'partial' | 'failed' | 'skipped';
  code?: string | null;
  sourceKey?: string | null;
  sourceRef?: string | null;
  connectionId?: string | null;
  summary?: EvidenceReadSummary;
  /** Query history: the end of what has been read. */
  watermark?: Date | null;
  windowDays?: number | null;
  durationMs: number;
}

export interface StoredEvidenceRead extends Required<Omit<EvidenceReadRecord, 'summary' | 'sourceRef'>> {
  sourceRef: string;
  read: number;
  parsed: number;
  failed: EvidenceReadSummary['failed'];
  claims: EvidenceReadSummary['claims'];
  runId: string | null;
  createdAt: Date;
}

/** Claims of one kind from one source: a connection, or a SQL file. */
export interface ClaimCount {
  sourceKind: EvidenceSourceKind;
  sourceKey: string | null;
  sourceRef: string;
  kind: ClaimKind;
  claims: number;
}

const INSERT_BATCH = 1_000;

const ownerWhere = (owner: EvidenceOwner) => (owner.semanticModelId ? { semanticModelId: owner.semanticModelId } : { semanticModelId: null, runId: owner.runId as string });

const scopeWhere = (scope: EvidenceScope) => ({
  sourceKind: scope.sourceKind,
  ...(scope.sourceKeys ? { sourceKey: { in: [...scope.sourceKeys] } } : {}),
  ...(scope.sourceRefs ? { sourceRef: { in: [...scope.sourceRefs] } } : {}),
});

const inScope = (claim: EvidenceClaim, scope: EvidenceScope): boolean =>
  claim.sourceKind === scope.sourceKind && (!scope.sourceKeys || scope.sourceKeys.includes(claim.sourceKey)) && (!scope.sourceRefs || scope.sourceRefs.includes(claim.sourceRef));

/**
 * The only writer of `semantic_model_evidence_claims` and
 * `semantic_model_evidence_reads` (#1346). It logs nothing: a claim is content.
 */
@Injectable()
export class EvidenceStore {
  constructor(private readonly prisma: PrismaService) {}

  /** Store what a full read of a scope found, in place of all that was there, with the record of the read. */
  async replaceClaims(owner: EvidenceOwner, scope: EvidenceScope, claims: EvidenceClaim[], read: EvidenceReadRecord): Promise<void> {
    await this.write(owner, async (tx) => {
      await this.put(tx, owner, scope, claims);
      await this.addRead(tx, owner, read);
    });
  }

  /**
   * Add what a read of only the new statements found (query history, from the
   * watermark of `lastRead`). For a scope that `needsFullRead`, use `replaceClaims`.
   */
  async addClaims(owner: EvidenceOwner, scope: EvidenceScope, claims: EvidenceClaim[], read: EvidenceReadRecord): Promise<void> {
    await this.write(owner, async (tx) => {
      const stored = await this.claims(tx, { ...ownerWhere(owner), ...scopeWhere(scope) });
      await this.put(tx, owner, scope, mergeHistoryClaims(stored, claims, new Set()));
      await this.addRead(tx, owner, read);
    });
  }

  /** Record a read that found nothing to store: one that failed or was skipped. The claims stay as they are. */
  async recordRead(owner: EvidenceOwner, read: EvidenceReadRecord): Promise<void> {
    await this.write(owner, (tx) => this.addRead(tx, owner, read));
  }

  /** Delete the claims of a scope that is read no more: a file that was removed, a history that was switched off. */
  async removeClaims(owner: EvidenceOwner, scope: EvidenceScope): Promise<number> {
    return (await this.prisma.semanticModelEvidenceClaim.deleteMany({ where: { ...ownerWhere(owner), ...scopeWhere(scope) } })).count;
  }

  /** Give the evidence of a run to the model it made; in the transaction that creates the model. With it, the end of each query history the run read. */
  async bindRunToModel(tx: Prisma.TransactionClient, runId: string, semanticModelId: string, history: readonly HistoryRead[] = []): Promise<void> {
    const where = { runId, semanticModelId: null };
    await tx.semanticModelEvidenceClaim.updateMany({ where, data: { semanticModelId } });
    await tx.semanticModelEvidenceRead.updateMany({ where, data: { semanticModelId } });
    for (const read of history) await this.moveWatermark(tx, semanticModelId, read);
  }

  /**
   * Add what a run read of the query histories to what its model knows from
   * them (#1349). A read that built on another end than the stored one is
   * dropped: the statements between the two would be lost, or counted twice.
   */
  private async mergeHistory(tx: Prisma.TransactionClient, runId: string, semanticModelId: string, history: readonly HistoryRead[]): Promise<HistoryRead[]> {
    const merged: HistoryRead[] = [];
    for (const read of history) {
      const scope = { sourceKind: 'query_history' as const, sourceKeys: read.sourceKeys };
      const staged = { runId, semanticModelId: null, ...scopeWhere(scope) };
      const watermark = read.from && (await tx.semanticModelHistoryWatermark.findUnique({ where: { semanticModelId_connectionId: { semanticModelId, connectionId: read.connectionId } } }));
      if (!read.from || watermark?.readUntil.getTime() === read.from.getTime()) {
        const owner = { semanticModelId, runId };
        const stored = await this.claims(tx, { semanticModelId, ...scopeWhere(scope) });
        await this.put(tx, owner, scope, mergeHistoryClaims(stored, await this.claims(tx, staged), read.fresh));
        merged.push(read);
      }
      await tx.semanticModelEvidenceClaim.deleteMany({ where: staged });
    }
    return merged;
  }

  /** In the transaction that stores the claims. Without it, after a change of the settings, the next run reads everything. */
  private async moveWatermark(tx: Prisma.TransactionClient, semanticModelId: string, { connectionId, until, settingsAt, windowDays, tables }: HistoryRead): Promise<void> {
    const settings = await tx.connectionQueryHistory.findUnique({ where: { connectionId }, select: { updatedAt: true } });
    if (settings?.updatedAt.getTime() !== settingsAt.getTime()) {
      await tx.semanticModelHistoryWatermark.deleteMany({ where: { semanticModelId, connectionId } });
      return;
    }
    const data = { readUntil: until, settingsAt, windowDays, tables };
    await tx.semanticModelHistoryWatermark.upsert({
      where: { semanticModelId_connectionId: { semanticModelId, connectionId } },
      create: { semanticModelId, connectionId, ...data },
      update: data,
    });
  }

  /**
   * Put what a regeneration learned in the place of what its model knew, in
   * the transaction that merges the run. `tables` are the tables of the run
   * (`tableId`), `allViewsListed` the connections of which only closed views
   * were left out, which count as read. Of each source the run
   * read, the claims that name one of its tables are replaced; the rest
   * stays: claims about other tables only, and those of a source that failed,
   * was skipped or was switched off. Of a source that was read in part, only
   * what is claimed again is replaced.
   * Claims of a SQL file that the context no longer has are deleted. Those
   * of a query history are added to what the model has (`mergeHistory`).
   */
  async mergeRunIntoModel(tx: Prisma.TransactionClient, runId: string, semanticModelId: string, tables: ReadonlySet<string>, allViewsListed: readonly string[] = [], history: readonly HistoryRead[] = []): Promise<void> {
    // What runs that never merged left behind
    for (const statement of runEvidenceDeletes(tx, { semanticModelId, id: { not: runId }, status: { in: ['failed', 'cancelled'] } })) await statement;

    const staged = { runId, semanticModelId: null };
    const reads = await tx.semanticModelEvidenceRead.findMany({ where: staged, select: { sourceKind: true, sourceKey: true, sourceRef: true, status: true } });
    const parts = await tx.semanticModelContextPart.findMany({ where: { semanticModelId, ...SQL_FILE_PARTS }, select: { id: true } });
    await tx.semanticModelEvidenceClaim.deleteMany({ where: { semanticModelId, sourceKind: 'sql_file', sourceRef: { notIn: parts.map((p) => p.id) } } });

    const one = (sourceKind: string, sourceKey: string | null, sourceRef: string) => JSON.stringify([sourceKind, sourceKind === 'view' ? sourceKey : null, sourceRef]);
    const claimedAgain = new Set(
      (await tx.semanticModelEvidenceClaim.findMany({ where: staged, select: { sourceKind: true, sourceKey: true, sourceRef: true }, distinct: ['sourceKind', 'sourceKey', 'sourceRef'] })).map((c) =>
        one(c.sourceKind, c.sourceKey, c.sourceRef),
      ),
    );
    // Views are read by connection, files one by one
    const readWhole = new Set([...reads.filter((r) => r.status === 'read').map((r) => one(r.sourceKind, r.sourceKey, r.sourceRef)), ...allViewsListed.map((key) => one('view', key, ''))]);
    const stored = await tx.semanticModelEvidenceClaim.findMany({
      where: { semanticModelId, sourceKind: { in: ['view', 'sql_file'] } },
      select: { id: true, sourceKind: true, sourceKey: true, sourceRef: true, subject: true },
    });
    const replaced = stored.filter(
      (c) =>
        (claimedAgain.has(one(c.sourceKind, c.sourceKey, c.sourceRef)) || readWhole.has(one(c.sourceKind, c.sourceKey, c.sourceKind === 'view' ? '' : c.sourceRef))) &&
        (c.subject as unknown as ClaimSubject).tables.some((t) => tables.has(tableId(t))),
    );
    for (let i = 0; i < replaced.length; i += INSERT_BATCH) {
      await tx.semanticModelEvidenceClaim.deleteMany({ where: { id: { in: replaced.slice(i, i + INSERT_BATCH).map((c) => c.id) } } });
    }
    await this.bindRunToModel(tx, runId, semanticModelId, await this.mergeHistory(tx, runId, semanticModelId, history));
  }

  /** The newest read of each source of a model. */
  async latestReads(semanticModelId: string): Promise<StoredEvidenceRead[]> {
    const rows = await this.prisma.semanticModelEvidenceRead.findMany({
      where: { semanticModelId },
      orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
      distinct: ['sourceKind', 'sourceKey', 'sourceRef'],
    });
    return rows.map(storedRead);
  }

  /** How many claims of each kind a model has from each source; views and files apart, never what they say. */
  async countClaims(semanticModelId: string): Promise<ClaimCount[]> {
    const count = (sourceKind: Prisma.EnumSemanticEvidenceSourceKindFilter<'SemanticModelEvidenceClaim'>, by: 'sourceKey' | 'sourceRef') =>
      this.prisma.semanticModelEvidenceClaim.groupBy({ by: ['sourceKind', 'kind', by], where: { semanticModelId, sourceKind }, _count: { _all: true } });
    const rows = [...(await count({ not: 'sql_file' }, 'sourceKey')), ...(await count({ equals: 'sql_file' }, 'sourceRef'))];
    return rows.map((r) => ({
      sourceKind: r.sourceKind,
      sourceKey: r.sourceKind === 'sql_file' ? null : (r.sourceKey ?? null),
      sourceRef: r.sourceKind === 'sql_file' ? (r.sourceRef ?? '') : '',
      kind: r.kind,
      claims: r._count._all,
    }));
  }

  /** Delete the evidence of runs that made no model; before the runs are deleted. */
  async removeRunRows(tx: Prisma.TransactionClient, runIds: string[]): Promise<void> {
    for (const statement of runEvidenceDeletes(tx, { id: { in: runIds } })) await statement;
  }

  /** Delete what no model and no run owns: a run deleted by the version before this one, or while its evidence was stored. */
  async removeOwnerless(): Promise<number> {
    const deleted = await Promise.all(ownerlessEvidenceDeletes(this.prisma));
    return deleted.reduce((sum, { count }) => sum + count, 0);
  }

  /** The claims of a model or a run, those of most distinct statements first. */
  async readClaims(owner: EvidenceOwner, filter: { kinds?: ClaimKind[]; sourceKinds?: EvidenceSourceKind[] } = {}): Promise<EvidenceClaim[]> {
    return this.claims(this.prisma, {
      ...ownerWhere(owner),
      ...(filter.kinds ? { kind: { in: filter.kinds } } : {}),
      ...(filter.sourceKinds ? { sourceKind: { in: filter.sourceKinds } } : {}),
    });
  }

  /** The records of reads, newest first; of one run of a model when both are given. */
  async reads(owner: EvidenceOwner): Promise<StoredEvidenceRead[]> {
    const rows = await this.prisma.semanticModelEvidenceRead.findMany({
      where: { ...ownerWhere(owner), ...(owner.runId ? { runId: owner.runId } : {}) },
      orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
    });
    return rows.map(storedRead);
  }

  /** The newest read of a source that got through, whole or in part; with the watermark to go on from. */
  async lastRead(owner: EvidenceOwner, source: { sourceKind: EvidenceSourceKind; connectionId?: string; sourceKey?: string; sourceRef?: string }): Promise<StoredEvidenceRead | null> {
    const row = await this.prisma.semanticModelEvidenceRead.findFirst({
      where: { ...ownerWhere(owner), ...source, status: { in: ['read', 'partial'] } },
      orderBy: { createdAt: 'desc' },
    });
    return row && storedRead(row);
  }

  /** Whether a scope holds claims of an older parser: they cannot be added to, the source is read again from the start. */
  async needsFullRead(owner: EvidenceOwner, scope: EvidenceScope): Promise<boolean> {
    const old = await this.prisma.semanticModelEvidenceClaim.findFirst({
      where: { ...ownerWhere(owner), ...scopeWhere(scope), parserVersion: { lt: EVIDENCE_PARSER_VERSION } },
      select: { id: true },
    });
    return old !== null;
  }

  // ─── Rows ───

  private async write(owner: EvidenceOwner, work: (tx: Prisma.TransactionClient) => Promise<void>): Promise<void> {
    await runBulkTransaction(this.prisma, async (tx) => {
      if (owner.semanticModelId) await holdModelUnlessDeleting(tx, owner.semanticModelId);
      await work(tx);
    });
  }

  private async put(tx: Prisma.TransactionClient, owner: EvidenceOwner, scope: EvidenceScope, claims: EvidenceClaim[]): Promise<void> {
    // A claim outside the scope would stay after the next read of it
    if (!claims.every((c) => inScope(c, scope))) throw new Error('A claim does not belong to the scope it is stored for');
    await tx.semanticModelEvidenceClaim.deleteMany({ where: { ...ownerWhere(owner), ...scopeWhere(scope) } });
    for (let i = 0; i < claims.length; i += INSERT_BATCH) {
      await tx.semanticModelEvidenceClaim.createMany({
        data: claims.slice(i, i + INSERT_BATCH).map((c) => ({
          ...c,
          semanticModelId: owner.semanticModelId ?? null,
          runId: owner.runId ?? null,
          subject: c.subject as unknown as Prisma.InputJsonValue,
          filters: c.filters as unknown as Prisma.InputJsonValue,
        })),
      });
    }
  }

  private async addRead(tx: Prisma.TransactionClient, owner: EvidenceOwner, read: EvidenceReadRecord): Promise<void> {
    const { summary, ...record } = read;
    await tx.semanticModelEvidenceRead.create({
      data: {
        ...record,
        sourceRef: read.sourceRef ?? '',
        semanticModelId: owner.semanticModelId ?? null,
        runId: owner.runId ?? null,
        statementsRead: summary?.read ?? 0,
        statementsParsed: summary?.parsed ?? 0,
        failed: summary?.failed ?? {},
        claims: summary?.claims ?? {},
      },
    });
  }

  private async claims(client: Pick<Prisma.TransactionClient, 'semanticModelEvidenceClaim'>, where: Prisma.SemanticModelEvidenceClaimWhereInput): Promise<EvidenceClaim[]> {
    const rows = await client.semanticModelEvidenceClaim.findMany({ where, orderBy: [{ fingerprints: 'desc' }, { statements: 'desc' }, { subjectHash: 'asc' }, { expressionHash: 'asc' }, { id: 'asc' }] });
    return rows.map(({ id: _id, semanticModelId: _model, runId: _run, createdAt: _created, ...row }) => ({
      ...row,
      subject: row.subject as unknown as ClaimSubject,
      filters: (row.filters ?? []) as unknown as ExpressionFilter[],
      sourceKey: row.sourceKey ?? (row.subject as unknown as ClaimSubject).tables[0].sourceKey,
    }));
  }
}

function storedRead(row: Prisma.SemanticModelEvidenceReadGetPayload<object>): StoredEvidenceRead {
  return {
    sourceKind: row.sourceKind,
    status: row.status,
    code: row.code,
    sourceKey: row.sourceKey,
    sourceRef: row.sourceRef,
    connectionId: row.connectionId,
    watermark: row.watermark,
    windowDays: row.windowDays,
    durationMs: row.durationMs,
    read: row.statementsRead,
    parsed: row.statementsParsed,
    failed: row.failed as EvidenceReadSummary['failed'],
    claims: row.claims as EvidenceReadSummary['claims'],
    runId: row.runId,
    createdAt: row.createdAt,
  };
}
