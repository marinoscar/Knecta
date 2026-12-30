/**
 * Change history (CH.5, #1166): the read routes, the same for a semantic model
 * and for the business layer of an ontology. Each layer says which subject an
 * id is, how its first version is made and what uses its elements.
 *
 * Nothing here is logged or audited: the answers hold descriptions,
 * expressions, query text and context.
 */
import { ConflictException, HttpException, HttpStatus, Logger, NotFoundException } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { totalPagesOf } from '../common/utils/paging';
import { RateLimiter } from '../oauth/rate-limiter';
import type { PrismaService } from '../prisma/prisma.service';
import { runBulkTransaction } from '../semantic-models/elements/element-batch';
import {
  compareVersions,
  contextTexts,
  hasHistory,
  historyStart,
  HistoryElementNotFoundError,
  listAuthors,
  listVersions,
  readTimeline,
  readVersion,
  type Timeline,
} from './change-reads';
import { HistoryUnreadableError, HistoryVersionNotFoundError } from './change-store';
import { HistoryStateError, type ChangeItemData, type ElementSide, type HistorySubject } from './change-types';
import type { HistoryCompareQuery, HistoryElementsQuery, HistoryListQuery } from './history-query';
import { historyRetentionDays } from './history-settings';
import { elementViewOf, NOT_KNOWN, versionViewOf, type HistoryElementView, type UsedBy } from './history-view';

/** What a route is about, as it is now. */
export interface OpenedSubject {
  subject: HistorySubject;
  /** The live number: `modelVersion`, or the version of the layer; 0 for an ontology without one. */
  currentVersion: number;
  deleting: boolean;
}

/** Requests per user per minute, each counted on its own. */
const LIMITS = { list: 120, version: 120, element: 120, compare: 60 } as const;

export abstract class HistoryReadService {
  private readonly limits: Record<keyof typeof LIMITS, RateLimiter>;

  private readonly logger = new Logger(HistoryReadService.name);

  /** `layer` names the counters: a semantic model and a business layer are counted apart. */
  protected constructor(
    protected readonly prisma: PrismaService,
    layer: 'semantic-model' | 'business',
  ) {
    this.limits = Object.fromEntries(
      Object.entries(LIMITS).map(([route, limit]) => [route, new RateLimiter(`history.${layer}.${route}`, limit, 60_000)]),
    ) as Record<keyof typeof LIMITS, RateLimiter>;
  }

  /** Throws 404 when the subject does not exist. */
  protected abstract find(id: string): Promise<OpenedSubject>;
  /** Stores the first version of a subject without history, inside the transaction. */
  protected abstract ensureHistory(tx: Prisma.TransactionClient, id: string): Promise<void>;
  /** What uses the elements today, in their order. It may throw: that is "not known". */
  protected abstract usedBy(id: string, items: readonly ChangeItemData[]): Promise<UsedBy[]>;

  /** The subject, with its first version made when it has none. One that is being deleted only shows what it has. */
  protected async open(id: string): Promise<OpenedSubject> {
    const opened = await this.find(id);
    if (opened.deleting || opened.currentVersion === 0 || (await hasHistory(this.prisma, opened.subject))) return opened;
    await runBulkTransaction(this.prisma, (tx) => this.ensureHistory(tx, id)).catch((error: unknown) => {
      throw codeOf(error) === 'BULK_TIMEOUT' ? firstVersionTimeout() : error;
    });
    return this.find(id);
  }

  async list(id: string, userId: string, query: HistoryListQuery) {
    await this.limit('list', userId);
    const { subject, currentVersion } = await this.open(id);
    const [{ rows, total }, start, retentionDays] = await Promise.all([
      listVersions(this.prisma, subject, query),
      historyStart(this.prisma, subject),
      historyRetentionDays(this.prisma),
    ]);
    return {
      items: rows.map((row) => versionViewOf(row, currentVersion)),
      total,
      ...pages(total, query),
      currentVersion,
      historyStartsAt: start?.createdAt ?? null,
      retentionDays,
    };
  }

  async authors(id: string) {
    const { subject } = await this.open(id);
    return { items: await listAuthors(this.prisma, subject) };
  }

  async getVersion(id: string, userId: string, version: number, query: HistoryElementsQuery) {
    await this.limit('version', userId);
    const { subject, currentVersion } = await this.open(id);
    const { row, previousVersion, items, total } = await answered(readVersion(this.prisma, subject, version, query));
    return {
      ...versionViewOf(row, currentVersion),
      previousVersion,
      restorableWhole: version !== currentVersion,
      items: await this.elementsOf(id, subject, items),
      total,
      ...pages(total, query),
    };
  }

  async compare(id: string, userId: string, query: HistoryCompareQuery) {
    await this.limit('compare', userId);
    const { subject } = await this.open(id);
    const { items, total, counts, contextChange } = await answered(compareVersions(this.prisma, subject, query));
    return { from: query.from, to: query.to, counts, ...(contextChange ? { contextChange } : {}), items: await this.elementsOf(id, subject, items), total, ...pages(total, query) };
  }

  async element(id: string, userId: string, lineageId: string, query: HistoryElementsQuery) {
    await this.limit('element', userId);
    const opened = await this.open(id);
    return this.timeline(opened, readTimeline(this.prisma, opened.subject, lineageId, query));
  }

  /** The answer of the routes that follow one element. */
  protected async timeline({ subject, currentVersion }: OpenedSubject, reading: Promise<Timeline>) {
    const { items, ...timeline } = await answered(reading);
    const withText = await this.withTexts(subject, items.map((e) => e.after));
    return {
      ...timeline,
      currentVersion,
      items: items.map((e) => ({ ...e, after: withText(e.after) })),
      totalPages: totalPagesOf(timeline.total, timeline.pageSize),
    };
  }

  private async elementsOf(id: string, subject: HistorySubject, items: readonly ChangeItemData[]): Promise<HistoryElementView[]> {
    if (items.length === 0) return [];
    const [uses, withText] = await Promise.all([this.usesOf(id, items), this.withTexts(subject, items.flatMap((i) => [i.before, i.after]))]);
    return items.map((item, i) => elementViewOf({ ...item, before: withText(item.before), after: withText(item.after) }, uses[i]));
  }

  /** The versions stay readable when what uses their elements cannot be told. */
  private async usesOf(id: string, items: readonly ChangeItemData[]): Promise<readonly UsedBy[]> {
    try {
      return await this.usedBy(id, items);
    } catch (error) {
      // The name of the error only: its message can quote an expression
      this.logger.warn(`What uses the elements in the history of ${id} could not be read (${error instanceof Error ? error.name : 'unknown'})`);
      return items.map(() => NOT_KNOWN);
    }
  }

  private async withTexts(subject: HistorySubject, sides: readonly (ElementSide | null)[]) {
    if ('semanticModelId' in subject) return contextTexts(this.prisma, subject.semanticModelId, sides);
    return (side: ElementSide | null) => side;
  }

  protected async limit(route: keyof typeof LIMITS, userId: string): Promise<void> {
    const { allowed, retryAfterSeconds } = await this.limits[route].hit(userId);
    if (allowed) return;
    throw new HttpException(
      { code: 'TOO_MANY_REQUESTS', message: 'Too many requests for the change history. Try again later.', details: { retryAfterSeconds } },
      HttpStatus.TOO_MANY_REQUESTS,
    );
  }
}

const codeOf = (error: unknown) => (error instanceof HttpException ? (error.getResponse() as { code?: string }).code : undefined);

/** The text of a write that ran out of time does not fit someone who only reads. */
const firstVersionTimeout = () =>
  new HttpException(
    { code: 'BULK_TIMEOUT', message: 'The first version of this history took too long to record, so nothing was recorded. Try again in a minute.' },
    HttpStatus.SERVICE_UNAVAILABLE,
  );

const pages = (total: number, { page, pageSize }: HistoryElementsQuery) => ({ page, pageSize, totalPages: totalPagesOf(total, pageSize) });

export const elementNotFound = () => new NotFoundException({ code: 'HISTORY_ELEMENT_NOT_FOUND', message: 'This element is not in the history' });

/** The errors of the library as answers. */
export async function answered<T>(reading: Promise<T>): Promise<T> {
  try {
    return await reading;
  } catch (error) {
    if (error instanceof HistoryElementNotFoundError) throw elementNotFound();
    if (error instanceof HistoryVersionNotFoundError) {
      throw new NotFoundException({
        code: 'HISTORY_VERSION_NOT_FOUND',
        message: `Version ${error.version} is not in the history. It was never recorded, or retention removed it.`,
        details: { version: error.version },
      });
    }
    if (error instanceof HistoryUnreadableError || error instanceof HistoryStateError) {
      throw new ConflictException({
        code: 'HISTORY_UNREADABLE',
        message: 'This part of the history cannot be read back exactly',
        details: { reason: error.reason, ...(error instanceof HistoryUnreadableError ? { version: error.version } : {}) },
      });
    }
    throw error;
  }
}
