import { HttpException, HttpStatus, Injectable, Logger } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { Readable } from 'stream';
import { streamXlsx } from '../../common/excel/stream-xlsx';
import { csvCell } from '../../common/utils/csv';
import { errorKind } from '../../common/utils/error-kind';
import { RateLimiter } from '../../oauth/rate-limiter';
import { PrismaService } from '../../prisma/prisma.service';
import type { AccessReviewExportQuery } from './access-review.dto';
import { AccessReviewService, type ReviewSubject } from './access-review.service';
import { EVERYONE_WAYS, ITEM_ORDER, NAMED_WAYS, nameOf, theseItems, withItems, type ItemRef } from './access-review.sql';

export const ACCESS_EXPORT_MAX = 100_000;
/** About as many rows as are read at a time. */
export const ACCESS_EXPORT_BATCH = 5_000;
export const ACCESS_EXPORTS_PER_MINUTE = 10;

export const ACCESS_EXPORT_CONTENT_TYPES = {
  csv: 'text/csv; charset=utf-8',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
} as const;

const COLUMNS = ['item_type', 'item_id', 'item', 'owner', 'person', 'email', 'access_through', 'group', 'level'] as const;
type ExportRow = Record<(typeof COLUMNS)[number], string | null>;

/** An item and how many rows of the file it has. */
type CountedItem = ItemRef & { rows: number };

export interface AccessExportFile {
  filename: string;
  contentType: string;
  /** Rows in the file. */
  count: number;
  /** Rows that matched. */
  total: number;
  truncated: boolean;
  body: Readable;
}

/** The access review as a file (#1384): one row for each way each person got to each item. */
@Injectable()
export class AccessReviewExportService {
  private readonly logger = new Logger(AccessReviewExportService.name);
  readonly exportLimiter = new RateLimiter('access.review-export', ACCESS_EXPORTS_PER_MINUTE, 60_000);
  /** Changed by tests only. */
  limits = { batchRows: ACCESS_EXPORT_BATCH, maxRows: ACCESS_EXPORT_MAX };

  constructor(
    private readonly prisma: PrismaService,
    private readonly reviews: AccessReviewService,
  ) {}

  /** Counts one export of the user; 429 with `Retry-After` over the limit. */
  async checkRateLimit(userId: string): Promise<void> {
    const { allowed, retryAfterSeconds } = await this.exportLimiter.hit(userId);
    if (allowed) return;
    const refusal = new HttpException(
      { code: 'TOO_MANY_REQUESTS', message: 'Too many exports; try again later', details: { retryAfterSeconds } },
      HttpStatus.TOO_MANY_REQUESTS,
    );
    // The exception filter sends it as the header
    throw Object.assign(refusal, { retryAfterSeconds });
  }

  /** Counts the rows and writes the audit row; the rows are read while the file is sent. */
  async export(actorUserId: string, { format, ...filters }: AccessReviewExportQuery): Promise<AccessExportFile> {
    const { items: selected, subject } = await this.reviews.select(filters);
    const items = await this.countRows(selected, subject);
    const total = items.reduce((sum, { rows }) => sum + rows, 0);
    const count = Math.min(total, this.limits.maxRows);
    const truncated = count < total;
    await this.prisma.auditEvent.create({
      data: { actorUserId, action: 'access.review_exported', targetType: 'access_review', targetId: 'access_review', meta: { format, count, total, truncated } },
    });
    const batches = this.read(items, subject, count);
    return {
      filename: `knecta-access-review-${new Date().toISOString().slice(0, 10)}.${format}`,
      contentType: ACCESS_EXPORT_CONTENT_TYPES[format],
      count,
      total,
      truncated,
      body: format === 'csv' ? Readable.from(csv(batches), { objectMode: false }) : streamXlsx('Access', COLUMNS, batches),
    };
  }

  /** The items with a row in the file, in its order. A grant to everyone is multiplied here, not in the database. */
  private async countRows(selected: Prisma.Sql, subject: ReviewSubject | null): Promise<CountedItem[]> {
    if (subject?.kind === 'user' && subject.administrator) {
      const items = await this.prisma.$queryRaw<ItemRef[]>`SELECT items.type, items.id FROM (${selected}) items ORDER BY ${ITEM_ORDER}`;
      return items.map((item) => ({ ...item, rows: 1 }));
    }
    const perEveryone = !subject ? await this.reviews.countPeople() : subject.kind === 'user' ? 1 : 0;
    const items = await this.prisma.$queryRaw<(ItemRef & { named: number; everyone: boolean })[]>`
      ${withItems(selected)}
      SELECT items.type, items.id, coalesce(counted.named, 0) AS named,
        EXISTS (SELECT 1 FROM grants g WHERE g.type = items.type AND g.item_id = items.id AND g.subject = 'everyone') AS everyone
      FROM items LEFT JOIN (
        SELECT ways.type, ways.item_id, count(*)::int AS named
        FROM (${NAMED_WAYS}) ways JOIN people ON people.id = ways.user_id
        WHERE ${only(subject)}
        GROUP BY ways.type, ways.item_id
      ) counted ON counted.type = items.type AND counted.item_id = items.id
      ORDER BY ${ITEM_ORDER}`;
    return items.map(({ type, id, named, everyone }) => ({ type, id, rows: named + (everyone ? perEveryone : 0) })).filter(({ rows }) => rows > 0);
  }

  /** Whole items at a time, so that no batch sorts more than its own rows. */
  private async *read(items: readonly CountedItem[], subject: ReviewSubject | null, most: number): AsyncGenerator<(string | null)[][], void, void> {
    let left = most;
    for (let at = 0; at < items.length && left > 0; ) {
      const batch: CountedItem[] = [];
      for (let rows = 0; at < items.length && rows < Math.min(left, this.limits.batchRows); at++) {
        batch.push(items[at]);
        rows += items[at].rows;
      }
      const rows = await this.rowsOf(batch, subject, left);
      left -= rows.length;
      if (rows.length > 0) yield rows.map((row) => COLUMNS.map((name) => row[name]));
    }
  }

  private async rowsOf(batch: readonly ItemRef[], subject: ReviewSubject | null, limit: number): Promise<ExportRow[]> {
    const administrator = subject?.kind === 'user' && subject.administrator;
    // The one person of the file, who is not among the people of the review
    const ways = administrator
      ? Prisma.sql`SELECT type, id AS item_id, ${subject.id}::uuid AS user_id, 'administrator' AS way, NULL::uuid AS group_id, NULL::text AS group_name, 'owner' AS level FROM items`
      : Prisma.sql`${NAMED_WAYS} UNION ALL ${EVERYONE_WAYS}`;
    const person = administrator ? Prisma.sql`(SELECT u.id, ${nameOf('u')} AS name, u.email FROM users u)` : Prisma.sql`people`;
    try {
      return await this.prisma.$queryRaw<ExportRow[]>`
        ${withItems(theseItems(batch))}
        SELECT items.type AS item_type, items.id::text AS item_id, items.name AS item, ${nameOf('owner')} AS owner,
          person.name AS person, person.email, ways.way AS access_through, ways.group_name AS "group", ways.level
        FROM items
        JOIN (${ways}) ways ON ways.type = items.type AND ways.item_id = items.id
        JOIN ${person} person ON person.id = ways.user_id
        LEFT JOIN users owner ON owner.id = items.owner_id
        WHERE ${only(subject)}
        ORDER BY ${ITEM_ORDER}, lower(person.name), person.id, ways.way, ways.group_name
        LIMIT ${limit}`;
    } catch (error) {
      // The headers are sent, so the download breaks off. The error of a query can quote it
      this.logger.error(`Access review export failed (${errorKind(error)})`);
      throw new Error('The access review export failed');
    }
  }
}

/** The rows of the person or the group that was asked for; else all. */
const only = (subject: ReviewSubject | null): Prisma.Sql => {
  if (!subject) return Prisma.sql`TRUE`;
  return subject.kind === 'user' ? Prisma.sql`ways.user_id = ${subject.id}::uuid` : Prisma.sql`ways.group_id = ${subject.id}::uuid`;
};

/** With a byte order mark, so that Excel reads the accents. */
async function* csv(batches: AsyncIterable<(string | null)[][]>): AsyncGenerator<string, void, void> {
  const lines = (rows: readonly (readonly (string | null)[])[]) => rows.map((cells) => `${cells.map(csvCell).join(',')}\r\n`).join('');
  yield `\uFEFF${lines([COLUMNS])}`;
  for await (const rows of batches) yield lines(rows);
}
