import { Injectable } from '@nestjs/common';
import { resolveSemanticModelSettings } from '../../common/schemas/settings.schema';
import { PrismaService } from '../../prisma/prisma.service';
import { SystemSettingsService } from '../../settings/system-settings/system-settings.service';
import type { EvidenceClaim } from './claims';
import { EvidenceStore } from './evidence-store';

/** A connection whose history a run reads: switched on by a person, and not taken out of this run. */
export interface HistoryConnection {
  connectionId: string;
  days: number;
  /** Names of people: never logged, reported or put into an error. */
  excludeLogins: string[];
  /** The last change of these settings. It names a version: another server's clock wrote it, so it is never compared as a time. */
  settingsAt: Date;
}

/** What the model of a run has from earlier reads of one connection. */
export interface StoredHistory {
  /** None when they were read with other settings: they may count a login that is left out now. */
  claims: EvidenceClaim[];
  /** Read to here with the settings of now; null when everything is to be read again. */
  readUntil: Date | null;
  /** The tables that were looked for (`tableId`). */
  tables: string[];
}

/** What a run finds in the database before it reads a query history (#1349). It writes nothing. */
@Injectable()
export class RunHistoryService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly store: EvidenceStore,
    private readonly systemSettings: SystemSettingsService,
  ) {}

  /**
   * How a run reads the history of a connection; null when it does not. Both
   * switches are read from the database each time: a run that is on its way
   * stops at a change on any server. The choice of the run can only leave a
   * connection out.
   */
  async connectionOf(runId: string, connectionId: string): Promise<HistoryConnection | null> {
    const [system, run, own] = await Promise.all([
      this.systemSettings.getSettings(),
      this.prisma.semanticModelRun.findUnique({ where: { id: runId }, select: { queryHistory: true } }),
      this.prisma.connectionQueryHistory.findUnique({ where: { connectionId } }),
    ]);
    const { evidence } = resolveSemanticModelSettings(system?.semanticModel);
    const choice = (run?.queryHistory ?? {}) as Record<string, unknown>;
    if (!evidence.enabled || !evidence.queryHistory.enabled || !own?.enabled || choice[connectionId] === false) return null;
    return { connectionId, days: own.days, excludeLogins: own.excludeLogins, settingsAt: own.updatedAt };
  }

  /**
   * The history claims of the model and whether they can be added to: not
   * when they were read with other settings, when an older parser made them,
   * or when the last read reached less far back than `windowDays`.
   */
  async storedOf(semanticModelId: string, { connectionId, settingsAt }: HistoryConnection, sourceKeys: readonly string[], windowDays: number | null): Promise<StoredHistory> {
    const owner = { semanticModelId };
    const [all, watermark, isOld] = await Promise.all([
      this.store.readClaims(owner, { sourceKinds: ['query_history'] }),
      this.prisma.semanticModelHistoryWatermark.findUnique({ where: { semanticModelId_connectionId: { semanticModelId, connectionId } } }),
      this.store.needsFullRead(owner, { sourceKind: 'query_history', sourceKeys }),
    ]);
    if (watermark?.settingsAt.getTime() !== settingsAt.getTime()) return { claims: [], readUntil: null, tables: [] };
    const claims = all.filter((c) => sourceKeys.includes(c.sourceKey));
    const isValid = !isOld && watermark.windowDays >= (windowDays ?? 0);
    return { claims, readUntil: isValid ? watermark.readUntil : null, tables: watermark.tables };
  }
}
