import { Injectable, Logger, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { csvCell, type CsvCell } from '../common/utils/csv';
import { errorKind } from '../common/utils/error-kind';
import { ModelNamesService, type NamesOf } from '../llm/model-names.service';
import { PrismaService } from '../prisma/prisma.service';
import { namesOfRow } from './ai-usage-stats.service';
import type { AiUsageExportDetail, AiUsageExportFormat, AiUsageExportQuery, AiUsageFilters } from './dto/ai-usage-query.dto';

/** Rows read from the database at a time. */
export const EXPORT_BATCH_ROWS = 5_000;
/** The most rows of a file with every call: the newest. */
export const EXPORT_MAX_CALLS = 100_000;

const TOKEN_COLUMNS = ['inputTokens', 'cachedInputTokens', 'outputTokens', 'reasoningTokens', 'embeddingTokens', 'totalTokens'];

/** The registered model of the calls (#1395): last, so a reader that counts columns still finds the others. */
const NAME_COLUMNS = ['modelDisplayName', 'providerName'];

/** The columns of each file, in order, as JSON names them. CSV has the same in snake_case. */
const COLUMNS: Record<AiUsageExportDetail, string[]> = {
  daily: ['date', 'userEmail', 'calls', ...TOKEN_COLUMNS],
  daily_feature_model: ['date', 'userEmail', 'feature', 'provider', 'model', 'calls', ...TOKEN_COLUMNS, ...NAME_COLUMNS],
  calls: ['occurredAt', 'userEmail', 'feature', 'kind', 'provider', 'model', ...TOKEN_COLUMNS, 'countsTowardCap', 'estimated', ...NAME_COLUMNS],
};

const CONTENT_TYPES: Record<AiUsageExportFormat, string> = { csv: 'text/csv; charset=utf-8', json: 'application/json; charset=utf-8' };

type ExportRow = Record<string, CsvCell>;
/** A row as the database gives it: `cursorTime` and `cursorId` place a call exactly and are not in the file. */
type ReadRow = ExportRow & { cursorTime?: string; cursorId?: string };

type DailyDetail = Exclude<AiUsageExportDetail, 'calls'>;
/** UTC days, both included. */
interface Period {
  from: string;
  to: string;
}

export interface AiUsageExportFile {
  filename: string;
  contentType: string;
  /** Rows in the file. */
  count: number;
  /** Rows that matched. */
  total: number;
  truncated: boolean;
  chunks: AsyncGenerator<string, void, void>;
}

/** The usage ledger as a CSV or JSON file (#993, `docs/specs/AI-USAGE.md`, "The export file"). Token counts only. */
@Injectable()
export class AiUsageExportService {
  private readonly logger = new Logger(AiUsageExportService.name);
  /** Changed by tests only. */
  limits = { batchRows: EXPORT_BATCH_ROWS, maxCalls: EXPORT_MAX_CALLS };

  constructor(
    private readonly prisma: PrismaService,
    private readonly modelNames: ModelNamesService,
  ) {}

  /** Counts the rows and writes the audit row; the rows are read while `chunks` is. */
  async export(actorUserId: string, query: AiUsageExportQuery): Promise<AiUsageExportFile> {
    const { detail, format, from, to, userId, feature, model } = query;
    if (userId && !(await this.prisma.user.findUnique({ where: { id: userId }, select: { id: true } }))) {
      throw new NotFoundException(`User with ID ${userId} not found`);
    }
    // Calls that end while the file is written are not in it, so its rows are those counted here
    const generatedAt = new Date();
    const where = usageSql(query, generatedAt);
    const { total, periods } = await this.count(detail, where);
    const count = detail === 'calls' ? Math.min(total, this.limits.maxCalls) : total;
    const truncated = count < total;
    const filters = { userId: userId ?? null, feature: feature ?? null, model: model ?? null };
    await this.audit(actorUserId, { detail, format, from, to, ...filters, rows: count });
    const read = detail === 'calls' ? this.read((after, limit) => callsSql(where, after, limit), count) : this.dailyRows(detail, where, periods);
    const rows = detail === 'daily' ? read : withNames(read, await this.modelNames.read());
    const head = { from, to, detail, generatedAt: generatedAt.toISOString(), filters, truncated };
    return {
      filename: `knecta-ai-usage-${detail}-${from}-to-${to}.${format}`,
      contentType: CONTENT_TYPES[format],
      count,
      total,
      truncated,
      chunks: format === 'csv' ? this.csv(detail, rows) : this.json(detail, rows, head),
    };
  }

  private async *csv(detail: AiUsageExportDetail, batches: AsyncIterable<ExportRow[]>): AsyncGenerator<string, void, void> {
    const columns = COLUMNS[detail];
    yield line(columns.map((name) => name.replace(/[A-Z]/g, (letter) => `_${letter.toLowerCase()}`)));
    for await (const rows of batches) {
      yield rows.map((row) => line(columns.map((name) => row[name]))).join('');
    }
  }

  private async *json(detail: AiUsageExportDetail, batches: AsyncIterable<ExportRow[]>, head: object): AsyncGenerator<string, void, void> {
    // The text up to the first row: without the `]}` that ends it
    yield JSON.stringify({ ...head, rows: [] }).slice(0, -2);
    let separator = '\n';
    for await (const rows of batches) {
      yield separator + rows.map((row) => JSON.stringify(Object.fromEntries(COLUMNS[detail].map((name) => [name, row[name]])))).join(',\n');
      separator = ',\n';
    }
    yield '\n]}\n';
  }

  /** Period by period, so no batch adds up the whole year again. */
  private async *dailyRows(detail: DailyDetail, where: Prisma.Sql, periods: Period[]): AsyncGenerator<ExportRow[], void, void> {
    for (const period of periods) yield* this.read((after, limit) => dailySql(detail, where, period, after, limit));
  }

  /** Reads a batch at a time, each from the last row of the one before, until there are no more rows or `most` are read. */
  private async *read(sql: (after: ReadRow | undefined, limit: number) => Prisma.Sql, most = Infinity): AsyncGenerator<ExportRow[], void, void> {
    let after: ReadRow | undefined;
    for (let left = most; left > 0; ) {
      const limit = Math.min(this.limits.batchRows, left);
      const rows = await this.batch(sql(after, limit));
      if (rows.length > 0) yield rows;
      if (rows.length < limit) return;
      after = rows[rows.length - 1];
      left -= rows.length;
    }
  }

  private async batch(sql: Prisma.Sql): Promise<ReadRow[]> {
    try {
      return await this.prisma.$queryRaw<ReadRow[]>(sql);
    } catch (error) {
      // The headers are sent, so the download breaks off. The error of a query can quote it
      this.logger.error(`AI usage export failed (${errorKind(error)})`);
      throw new Error('The AI usage export failed');
    }
  }

  /** The rows of the file and, for daily totals, the days that make about one batch each. */
  private async count(detail: AiUsageExportDetail, where: Prisma.Sql): Promise<{ total: number; periods: Period[] }> {
    if (detail === 'calls') {
      const [{ total }] = await this.prisma.$queryRaw<{ total: number }[]>(Prisma.sql`SELECT count(*)::float8 AS total FROM ai_usage_events e WHERE ${where}`);
      return { total, periods: [] };
    }
    const days = await this.prisma.$queryRaw<{ day: string; total: number }[]>(Prisma.sql`
      SELECT to_char(g.usage_date, 'YYYY-MM-DD') AS "day", count(*)::float8 AS total
      FROM (SELECT e.usage_date FROM ai_usage_events e WHERE ${where} GROUP BY ${groupOf(detail)}) g
      GROUP BY g.usage_date ORDER BY g.usage_date`);
    const periods: (Period & { rows: number })[] = [];
    for (const { day, total } of days) {
      const last = periods[periods.length - 1];
      if (last && last.rows + total <= this.limits.batchRows) Object.assign(last, { to: day, rows: last.rows + total });
      else periods.push({ from: day, to: day, rows: total });
    }
    return { total: days.reduce((sum, { total }) => sum + total, 0), periods };
  }

  /** `ai_usage.exported`: codes, ids, days and a count. A failed write only logs. */
  private async audit(actorUserId: string, meta: Prisma.InputJsonObject): Promise<void> {
    try {
      await this.prisma.auditEvent.create({
        data: { actorUserId, action: 'ai_usage.exported', targetType: 'ai_usage', targetId: 'ai_usage_events', meta },
      });
    } catch (error) {
      this.logger.warn(`Audit ai_usage.exported not written (${errorKind(error)})`);
    }
  }
}

async function* withNames(batches: AsyncIterable<ExportRow[]>, namesOf: NamesOf): AsyncGenerator<ExportRow[], void, void> {
  for await (const rows of batches) {
    yield rows.map((row) => {
      const { displayName, providerName } = namesOfRow(namesOf, { kind: String(row.kind), provider: String(row.provider), model: String(row.model) });
      return { ...row, modelDisplayName: displayName, providerName };
    });
  }
}

const line = (cells: CsvCell[]) => `${cells.map(csvCell).join(',')}\r\n`;

/** `usageWhere` as SQL, up to a moment. */
function usageSql({ from, to, userId, feature, model }: AiUsageFilters, until: Date): Prisma.Sql {
  const conditions = [Prisma.sql`e.usage_date BETWEEN ${from}::date AND ${to}::date`, Prisma.sql`e.occurred_at <= ${until}`];
  if (userId !== undefined) conditions.push(Prisma.sql`e.user_id = ${userId}::uuid`);
  if (feature !== undefined) conditions.push(Prisma.sql`e.feature = ${feature}`);
  if (model !== undefined) conditions.push(Prisma.sql`e.model = ${model}`);
  return Prisma.join(conditions, ' AND ');
}

function groupOf(detail: DailyDetail): Prisma.Sql {
  return detail === 'daily' ? Prisma.sql`e.usage_date, e.user_id` : Prisma.sql`e.usage_date, e.user_id, e.feature, e.provider, e.model`;
}

/** By day, then email; the calls without a person first. The order is that of the bytes, whatever the database's. */
function dailySql(detail: DailyDetail, where: Prisma.Sql, period: Period, after: ReadRow | undefined, limit: number): Prisma.Sql {
  const byModel = detail === 'daily_feature_model';
  const key = Prisma.sql`g.usage_date, coalesce(u.email, '') COLLATE "C"${byModel ? Prisma.sql`, g.feature COLLATE "C", g.provider COLLATE "C", g.model COLLATE "C"` : Prisma.empty}`;
  const last = after && Prisma.sql`${after.date}::date, ${after.userEmail ?? ''}::text${byModel ? Prisma.sql`, ${after.feature}::text, ${after.provider}::text, ${after.model}::text` : Prisma.empty}`;
  return Prisma.sql`
    SELECT to_char(g.usage_date, 'YYYY-MM-DD') AS "date", u.email AS "userEmail", g.*
    FROM (
      SELECT ${groupOf(detail)}, min(e.kind) AS "kind", count(*)::float8 AS "calls",
        sum(e.input_tokens)::float8 AS "inputTokens", sum(e.cached_input_tokens)::float8 AS "cachedInputTokens",
        sum(e.output_tokens)::float8 AS "outputTokens", sum(e.reasoning_tokens)::float8 AS "reasoningTokens",
        sum(e.embedding_tokens)::float8 AS "embeddingTokens", sum(e.total_tokens)::float8 AS "totalTokens"
      FROM ai_usage_events e
      WHERE ${where} AND e.usage_date BETWEEN ${after?.date ?? period.from}::date AND ${period.to}::date
      GROUP BY ${groupOf(detail)}
    ) g LEFT JOIN users u ON u.id = g.user_id
    ${last ? Prisma.sql`WHERE (${key}) > (${last})` : Prisma.empty}
    ORDER BY ${key}
    LIMIT ${limit}`;
}

/** The newest first. */
function callsSql(where: Prisma.Sql, after: ReadRow | undefined, limit: number): Prisma.Sql {
  return Prisma.sql`
    SELECT to_char(e.occurred_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS "occurredAt", u.email AS "userEmail",
      e.feature, e.kind, e.provider, e.model,
      e.input_tokens AS "inputTokens", e.cached_input_tokens AS "cachedInputTokens", e.output_tokens AS "outputTokens",
      e.reasoning_tokens AS "reasoningTokens", e.embedding_tokens AS "embeddingTokens", e.total_tokens AS "totalTokens",
      e.counts_toward_cap AS "countsTowardCap", e.estimated,
      e.occurred_at::text AS "cursorTime", e.id::text AS "cursorId"
    FROM ai_usage_events e LEFT JOIN users u ON u.id = e.user_id
    WHERE ${where} ${after ? Prisma.sql`AND (e.occurred_at, e.id) < (${after.cursorTime}::timestamptz, ${after.cursorId}::uuid)` : Prisma.empty}
    ORDER BY e.occurred_at DESC, e.id DESC
    LIMIT ${limit}`;
}
