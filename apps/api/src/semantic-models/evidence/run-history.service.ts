import { Injectable } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import type { EvidenceClaim } from './claims';
import { EvidenceStore } from './evidence-store';

/** A connection whose history a run reads: switched on by a person, and not taken out of this run. */
export interface HistoryConnection {
  connectionId: string;
  days: number;
  /** Names of people: never logged, reported or put into an error. */
  excludeLogins: string[];
  /** The last change of these settings. */
  settingsAt: Date;
}

/** What the model of a run has from earlier reads of one connection. */
export interface StoredHistory {
  claims: EvidenceClaim[];
  /** Read to here with the settings of now; null when everything is to be read again. */
  readUntil: Date | null;
  /** When that was stored. */
  readAt: Date | null;
}

/** What a run finds in the database before it reads a query history (#1349). It writes nothing. */
@Injectable()
export class RunHistoryService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly store: EvidenceStore,
  ) {}

  /** Of the connections of a run, those whose history it reads. The choice of the run can only leave one out. */
  async connectionsOf(runId: string, connectionIds: readonly string[]): Promise<HistoryConnection[]> {
    const [run, rows] = await Promise.all([
      this.prisma.semanticModelRun.findUnique({ where: { id: runId }, select: { queryHistory: true } }),
      this.prisma.connectionQueryHistory.findMany({ where: { connectionId: { in: [...connectionIds] }, enabled: true }, orderBy: { connectionId: 'asc' } }),
    ]);
    const choice = (run?.queryHistory ?? {}) as Record<string, unknown>;
    return rows
      .filter((row) => choice[row.connectionId] !== false)
      .map(({ connectionId, days, excludeLogins, updatedAt }) => ({ connectionId, days, excludeLogins, settingsAt: updatedAt }));
  }

  /**
   * The history claims of the model and whether they can be added to: not
   * when the settings changed since, when an older parser made them, or when
   * the last read reached less far back than `windowDays`.
   */
  async storedOf(semanticModelId: string, { connectionId, settingsAt }: HistoryConnection, sourceKeys: readonly string[], windowDays: number | null): Promise<StoredHistory> {
    const owner = { semanticModelId };
    const scope = { sourceKind: 'query_history' as const, sourceKeys };
    const [all, watermark, isOld, last] = await Promise.all([
      this.store.readClaims(owner, { sourceKinds: ['query_history'] }),
      this.prisma.semanticModelHistoryWatermark.findUnique({ where: { semanticModelId_connectionId: { semanticModelId, connectionId } } }),
      this.store.needsFullRead(owner, scope),
      this.store.lastRead(owner, { sourceKind: 'query_history', connectionId }),
    ]);
    const claims = all.filter((c) => sourceKeys.includes(c.sourceKey));
    const isValid = !!watermark && !isOld && settingsAt <= watermark.updatedAt && (last?.windowDays ?? 0) >= (windowDays ?? 0);
    return { claims, readUntil: isValid ? watermark.readUntil : null, readAt: isValid ? watermark.updatedAt : null };
  }

  /** The datasets of a model that were added after a time, by name: what was read before says nothing of their tables. */
  async datasetsSince(semanticModelId: string, since: Date): Promise<string[]> {
    const rows = await this.prisma.semanticModelElement.findMany({ where: { semanticModelId, kind: 'dataset', createdAt: { gt: since } }, select: { key: true } });
    return rows.map((row) => row.key);
  }
}

