import { HttpException, HttpStatus, Injectable, Logger } from '@nestjs/common';
import type { PersonActor } from '../access/access-actor';
import { AccessService } from '../access/access.service';
import { yieldToEventLoop } from '../common/utils/yield-to-event-loop';
import { outsideRequestBudget } from '../common/request-budget';
import type { QueryHistoryAccess, QueryHistoryStatement } from '../connections/drivers';
import { HISTORY_KEPT_MS, lastDays, QueryHistoryService, type ConnectionHistorySettings } from '../connections/query-history/query-history.service';
import { Remembered } from '../connections/query-history/remembered';
import { DiscoveryService } from '../discovery/discovery.service';
import { RateLimiter } from '../oauth/rate-limiter';
import { readRelationTokens, type NamePart } from '../semantic-models/sources/relation-tokens';
import { statementTokens } from '../semantic-models/sources/statement-tokens';

/** Requests per user and minute. */
export const CATALOG_USAGE_RATE_LIMIT = 10;
export const MAX_USED_TABLES = 5_000;

/** What one answer is made of: the newest statements, within the time of a request. */
const MAX_STATEMENTS = 20_000;
const MAX_CHARACTERS = 100_000_000;
const MAX_TEXT_LENGTH = 50_000;
const READ_TIMEOUT_MS = 28_000;
/** Tables counted at once; a new one over it is left out. */
const MAX_COUNTED_TABLES = 50_000;
const SLICE_MS = 20;

export interface CatalogTableUsage {
  database: string;
  schema: string;
  table: string;
  queries: number;
  people: number;
}

/** `GET /api/catalog/usage`. */
export interface CatalogUsage {
  status: 'ok' | 'off' | 'needs_permission' | 'not_supported' | 'unavailable';
  days: number;
  tables: CatalogTableUsage[];
  /** Not every statement of the period was counted, or there are more tables. */
  truncated: boolean;
}

/** A name as the catalog of Snowflake, the one engine read so far, stores it. */
const storedName = ({ text, quoted }: NamePart): string => (quoted ? text : text.toUpperCase());

/** The tables one statement reads, each once; none when it cannot be read one way only. */
export function tablesOfStatement({ text, database, schema }: Pick<QueryHistoryStatement, 'text' | 'database' | 'schema'>): Array<Pick<CatalogTableUsage, 'database' | 'schema' | 'table'>> {
  if (!text) return [];
  const found = new Map<string, Pick<CatalogTableUsage, 'database' | 'schema' | 'table'>>();
  try {
    for (const relation of readRelationTokens(text, statementTokens(text, 'snowflake')).relations) {
      const names = relation.parts.map(storedName);
      if (relation.fn || names.length === 0 || names.length > 3) continue;
      if (names.length === 1 && relation.visibleCtes.some((cte) => storedName(cte) === names[0])) continue;
      const [inDatabase, inSchema, table] = [names.at(-3) ?? database, names.at(-2) ?? schema, names.at(-1)!];
      if (!inDatabase || !inSchema || inSchema === 'INFORMATION_SCHEMA' || inDatabase === 'SNOWFLAKE') continue;
      found.set(JSON.stringify([inDatabase, inSchema, table]), { database: inDatabase, schema: inSchema, table });
    }
  } catch {
    // The error can quote the statement: it goes nowhere
    return [];
  }
  return [...found.values()];
}

/**
 * How often people query the tables of a connection (#1349), read live from
 * its query history for the table picker: names of tables and counts. The
 * texts are looked through in memory and dropped; the answer is kept there for
 * 15 minutes, and nothing is written.
 */
@Injectable()
export class CatalogUsageService {
  private readonly logger = new Logger(CatalogUsageService.name);
  readonly limiter = new RateLimiter('catalog.usage', CATALOG_USAGE_RATE_LIMIT, 60_000);
  private readonly answers = new Remembered<CatalogUsage>(HISTORY_KEPT_MS, undefined, 50);

  constructor(
    private readonly history: QueryHistoryService,
    private readonly discovery: DiscoveryService,
    private readonly access: AccessService,
  ) {}

  private async checkRateLimit(userId: string): Promise<void> {
    const hit = await this.limiter.hit(userId);
    if (hit.allowed) return;
    throw new HttpException(
      { code: 'TOO_MANY_REQUESTS', message: 'Too many requests for table usage; try again later', details: { retryAfterSeconds: hit.retryAfterSeconds } },
      HttpStatus.TOO_MANY_REQUESTS,
    );
  }

  /** Needs `use` on the connection, checked before the request is counted and before anything in memory is read. */
  async usage(connectionId: string, person: PersonActor, asked?: number): Promise<CatalogUsage> {
    await this.access.assert(person, 'connection', connectionId, 'use');
    await this.checkRateLimit(person.id);
    const settings = await this.history.settingsOf(connectionId);
    const days = asked ?? settings.days;
    const none = (status: CatalogUsage['status']): CatalogUsage => ({ status, days, tables: [], truncated: false });
    if (!settings.supported) return none('not_supported');
    if (!settings.available || !settings.enabled) return none('off');
    const access = await this.history.access(settings);
    if (!access) return none('unavailable');
    if (access.access !== 'yes') return none(access.access);
    // Shared with other requests: the end of this one does not stop it
    return this.answers.get(`${settings.stamp}:${days}`, () => outsideRequestBudget(() => this.count(settings, access, days))).catch(() => {
      this.logger.warn(`The table usage of connection ${connectionId} could not be read`);
      return none('unavailable');
    });
  }

  private async count(settings: ConnectionHistorySettings, access: Extract<QueryHistoryAccess, { access: 'yes' }>, asked: number): Promise<CatalogUsage> {
    const { since, until, days } = lastDays(access, asked);
    const window = { source: access.source, since, until, databases: [], excludeLogins: settings.excludeLogins };
    const startedAt = Date.now();
    const tables = new Map<string, { names: Pick<CatalogTableUsage, 'database' | 'schema' | 'table'>; queries: number; people: Set<string> }>();
    let read = 0;
    let characters = 0;
    let isFull = false;
    let pausedAt = performance.now();
    const pages = this.discovery.readQueryHistory(settings.connectionId, { ...window, limit: MAX_STATEMENTS, maxTextLength: MAX_TEXT_LENGTH, maxCharacters: MAX_CHARACTERS }, { timeoutMs: READ_TIMEOUT_MS });
    for await (const page of pages) {
      for (const statement of page) {
        read++;
        characters += statement.text?.length ?? 0;
        for (const names of tablesOfStatement(statement)) {
          const key = JSON.stringify(names);
          let entry = tables.get(key);
          if (!entry) {
            if (tables.size >= MAX_COUNTED_TABLES) {
              isFull = true;
              continue;
            }
            tables.set(key, (entry = { names, queries: 0, people: new Set() }));
          }
          entry.queries++;
          if (statement.loginHash) entry.people.add(statement.loginHash);
        }
        if (performance.now() - pausedAt >= SLICE_MS) {
          await yieldToEventLoop();
          pausedAt = performance.now();
        }
      }
    }
    const byText = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
    const used = [...tables.values()]
      .map(({ names, queries, people }): CatalogTableUsage => ({ ...names, queries, people: people.size }))
      .sort((a, b) => b.queries - a.queries || b.people - a.people || byText(JSON.stringify(a), JSON.stringify(b)));
    // A read ends at its limits without a sign
    const isCut = isFull || read >= MAX_STATEMENTS || characters >= MAX_CHARACTERS - MAX_TEXT_LENGTH || Date.now() - startedAt >= READ_TIMEOUT_MS;
    this.logger.log(`Counted ${used.length} used tables of connection ${settings.connectionId} in ${read} past statements`);
    return { status: 'ok', days, tables: used.slice(0, MAX_USED_TABLES), truncated: isCut || used.length > MAX_USED_TABLES };
  }
}
