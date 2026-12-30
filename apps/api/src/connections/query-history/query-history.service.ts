import { ConflictException, Injectable, Logger, UnprocessableEntityException } from '@nestjs/common';
import { itemNotFound } from '../../access/access-items';
import { commitWithinBudget, outsideRequestBudget } from '../../common/request-budget';
import { resolveSemanticModelSettings, type SemanticModelSettings } from '../../common/schemas/settings.schema';
import { DiscoveryService } from '../../discovery/discovery.service';
import { PrismaService } from '../../prisma/prisma.service';
import { SystemSettingsService } from '../../settings/system-settings/system-settings.service';
import { supportsQueryHistory, type QueryHistoryAccess, type QueryHistoryWindow } from '../drivers';
import type { UpdateQueryHistory } from './query-history.dto';
import { Remembered } from './remembered';

const DAY_MS = 86_400_000;
/** Answers of a data source are kept this long in memory, per process. */
export const HISTORY_KEPT_MS = 15 * 60_000;
/** Together less than the budget of a request. */
const ACCESS_TIMEOUT_MS = 15_000;
const COUNT_TIMEOUT_MS = 25_000;

export interface QueryHistorySummary {
  queries: number;
  people: number;
  days: number;
}

/** `GET /api/connections/:id/query-history`. */
export interface ConnectionQueryHistoryView {
  supported: boolean;
  access: 'yes' | 'needs_permission' | 'not_supported' | 'unknown';
  windowDays: number | null;
  available: boolean;
  enabled: boolean;
  days: number;
  excludeLogins: string[] | null;
  grantSql: string | null;
  summary: QueryHistorySummary | null;
}

/** What applies to a connection: its own switch and the one of the system. */
export interface ConnectionHistorySettings {
  connectionId: string;
  supported: boolean;
  available: boolean;
  enabled: boolean;
  days: number;
  excludeLogins: string[];
  /** Changes with the connection and with its settings: an answer kept in memory belongs to one. */
  stamp: string;
}

type Readable = Extract<QueryHistoryAccess, { access: 'yes' }>;

/** The last days of a history, up to where the source holds every statement. */
export function lastDays(access: Readable, days: number, now = Date.now()): { since: Date; until: Date; days: number } {
  const counted = Math.min(days, access.windowDays);
  return { since: new Date(now - counted * DAY_MS), until: new Date(now - access.settleMs), days: counted };
}

/**
 * The query history of a connection (#1349): whether Knecta may read it, and
 * the switch a person turns. With the setting of the system off, no data
 * source is asked. The logins that are left out are the names of people: they
 * are stored, and neither logged nor audited.
 */
@Injectable()
export class QueryHistoryService {
  private readonly logger = new Logger(QueryHistoryService.name);
  /** A missing permission is asked for again each time: an administrator may just have given it. */
  private readonly accesses = new Remembered<QueryHistoryAccess>(HISTORY_KEPT_MS, (access) => access.access === 'yes');
  private readonly summaries = new Remembered<QueryHistorySummary>(HISTORY_KEPT_MS);

  constructor(
    private readonly prisma: PrismaService,
    private readonly discovery: DiscoveryService,
    private readonly systemSettings: SystemSettingsService,
  ) {}

  private async systemSwitch(): Promise<SemanticModelSettings['evidence']['queryHistory']> {
    return resolveSemanticModelSettings((await this.systemSettings.getSettings())?.semanticModel).evidence.queryHistory;
  }

  /** 404 for a connection that does not exist. */
  async settingsOf(connectionId: string): Promise<ConnectionHistorySettings> {
    const [connection, system] = await Promise.all([
      this.prisma.dataConnection.findUnique({ where: { id: connectionId }, select: { dbType: true, updatedAt: true, queryHistory: true } }),
      this.systemSwitch(),
    ]);
    if (!connection) throw itemNotFound('connection', connectionId);
    const own = connection.queryHistory;
    return {
      connectionId,
      supported: supportsQueryHistory(connection.dbType),
      available: system.enabled,
      enabled: own?.enabled ?? false,
      days: own?.days ?? system.defaultDays,
      excludeLogins: own?.excludeLogins ?? [],
      stamp: [connectionId, connection.updatedAt.getTime(), own?.updatedAt.getTime() ?? 0].join(':'),
    };
  }

  /** `mayChange`: the reader may change the switch. Only they see the logins and the grant, which names the role of the login. */
  async view(connectionId: string, mayChange: boolean): Promise<ConnectionQueryHistoryView> {
    const settings = await this.settingsOf(connectionId);
    const access = await this.access(settings);
    return {
      supported: settings.supported,
      access: access?.access ?? 'unknown',
      windowDays: access?.access === 'yes' ? access.windowDays : null,
      available: settings.available,
      enabled: settings.enabled,
      days: settings.days,
      excludeLogins: mayChange ? settings.excludeLogins : null,
      grantSql: mayChange && access?.access === 'needs_permission' ? await this.discovery.queryHistoryGrant(connectionId) : null,
      summary: access?.access === 'yes' && settings.enabled ? await this.summary(settings, access) : null,
    };
  }

  async update(connectionId: string, { enabled, days, excludeLogins }: UpdateQueryHistory, userId: string): Promise<ConnectionQueryHistoryView> {
    const settings = await this.settingsOf(connectionId);
    if (!settings.supported) {
      throw new UnprocessableEntityException({ code: 'QUERY_HISTORY_NOT_SUPPORTED', message: 'Knecta cannot read the query history of this type of connection yet' });
    }
    if (enabled && !settings.available) {
      throw new ConflictException({ code: 'QUERY_HISTORY_DISABLED', message: 'An administrator has query history off for all connections' });
    }
    // The same login in another letter case is the same login
    const logins = [...new Map(excludeLogins.map((login) => [login.toUpperCase(), login])).values()];
    const data = { enabled, days, excludeLogins: logins, changedById: userId };
    await commitWithinBudget(() =>
      this.prisma.$transaction([
        this.prisma.connectionQueryHistory.upsert({ where: { connectionId }, create: { connectionId, ...data }, update: data }),
        this.prisma.auditEvent.create({
          data: {
            actorUserId: userId,
            action: 'connection.query_history_changed',
            targetType: 'data_connection',
            targetId: connectionId,
            meta: { connectionId, enabled, days, excludedLogins: logins.length },
          },
        }),
      ]),
    );
    this.logger.log(`Query history of connection ${connectionId} switched ${enabled ? 'on' : 'off'} (${days} days) by user ${userId}`);
    return this.view(connectionId, true);
  }

  /** Whether the login may read the history; null when the source was not asked or did not answer. */
  async access(settings: ConnectionHistorySettings): Promise<QueryHistoryAccess | null> {
    if (!settings.supported) return { access: 'not_supported' };
    if (!settings.available) return null;
    // Shared with other requests: the end of this one does not stop it
    const read = () => outsideRequestBudget(() => this.discovery.queryHistoryAccess(settings.connectionId, { timeoutMs: ACCESS_TIMEOUT_MS }));
    return this.accesses.get(settings.stamp, read).catch(() => {
      this.logger.warn(`Whether the query history of connection ${settings.connectionId} can be read is not known: the data source did not answer`);
      return null;
    });
  }

  private async summary(settings: ConnectionHistorySettings, access: Readable): Promise<QueryHistorySummary | null> {
    const read = async () => {
      const { since, until, days } = lastDays(access, settings.days);
      const window: QueryHistoryWindow = { source: access.source, since, until, databases: [], excludeLogins: settings.excludeLogins };
      const { queries, people } = await outsideRequestBudget(() => this.discovery.countQueryHistory(settings.connectionId, window, { timeoutMs: COUNT_TIMEOUT_MS }));
      return { queries, people, days };
    };
    return this.summaries.get(`${settings.stamp}:${settings.days}`, read).catch(() => {
      this.logger.warn(`The past queries of connection ${settings.connectionId} could not be counted`);
      return null;
    });
  }
}
