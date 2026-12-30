import { Injectable, Logger } from '@nestjs/common';
import { itemNotFound } from '../../access/access-items';
import type { CsvCell } from '../../common/utils/csv';
import { errorKind } from '../../common/utils/error-kind';
import { totalPagesOf } from '../../common/utils/paging';
import { BusinessItemsReader, type BusinessItem } from '../../ontologies/business/business-items';
import { UNASSIGNED_DOMAIN } from '../../ontologies/business/business-slices';
import { PrismaService } from '../../prisma/prisma.service';
import { ANSWERS_EXPORT_CONTENT_TYPES, writeAnswersFile } from '../answers/answers-export';
import { periodOrLastDays } from '../answers/history-window';
import { AnswerUsageRecorder } from './answer-usage.recorder';
import { auditedPeriod, type Page } from './answer-usage.service';
import type { UsageScope } from './answer-usage.sql';
import { askedItemsSql, gapTotalsSql, type AskedItemRow, type GapCounts } from './data-gaps.sql';
import type { DataGapsExportQuery, DataGapsFilters, DataGapsQuery } from './dto/data-gaps.dto';
import { USAGE_DEFAULT_DAYS } from './dto/usage-query.dto';
import { USAGE_GAPS_DERIVE_VERSION } from './usage-codes';

/** Most rows in one file. */
export const DATA_GAPS_EXPORT_MAX = 10_000;

export const COUNTS_REASONS = ['usage_off', 'nothing_recorded'] as const;
export type CountsReason = (typeof COUNTS_REASONS)[number];

/** An item without data. The counts are null when they are not recorded, and 0 when nobody asked. */
export interface DataGap extends BusinessItem {
  questions: number | null;
  people: number | null;
  lastAskedAt: string | null;
}

export interface DataGapsPage extends Page<DataGap> {
  summary: { withoutData: number; allItems: number; questions: number | null; people: number | null; olderAnswersNotCounted: boolean };
  domains: string[];
  countsRecorded: boolean;
  countsReason: CountsReason | null;
  from: string;
  to: string;
}

export interface DataGapsFile {
  /** The ontology id only: never a name. */
  filename: string;
  contentType: string;
  body: Buffer;
  /** Rows in the file. */
  count: number;
  /** Items that match the filters. */
  total: number;
  truncated: boolean;
}

interface Gaps extends Omit<DataGapsPage, keyof Page<DataGap>> {
  /** Every item that matches, in order. */
  matching: DataGap[];
  /** The domain asked for when the business model has it, else a code: what a person typed is not audited. */
  auditedDomain: string | null;
}

/**
 * What the business needs and the data does not have (BF.7, #1234;
 * docs/specs/QUESTION-USAGE.md, "Data gaps"): the items of the business model
 * whose status is `none`, with how often a question needed them. The items
 * come from the model of now, so one that gets data leaves the list by itself.
 *
 * Nothing says who asked or what: no question, SQL, value or person.
 */
@Injectable()
export class DataGapsListService {
  private readonly logger = new Logger(DataGapsListService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly recorder: AnswerUsageRecorder,
    private readonly businessItems: BusinessItemsReader,
  ) {}

  async list(ontologyId: string, query: DataGapsQuery): Promise<DataGapsPage> {
    const started = Date.now();
    const { matching, auditedDomain: _audited, ...rest } = await this.gaps(ontologyId, query);
    const { page, pageSize } = query;
    const total = matching.length;
    const items = matching.slice((page - 1) * pageSize, page * pageSize);
    this.logger.log(`Data gaps listed: ontology=${ontologyId} page=${page} items=${items.length} total=${total} ms=${Date.now() - started}`);
    return { items, total, page, pageSize, totalPages: totalPagesOf(total, pageSize), ...rest };
  }

  /** Every item that matches, as a file. Audited. */
  async export(ontologyId: string, userId: string, query: DataGapsExportQuery): Promise<DataGapsFile> {
    const { matching, auditedDomain } = await this.gaps(ontologyId, query);
    const { format, kind, sort } = query;
    const total = matching.length;
    const rows = matching.slice(0, DATA_GAPS_EXPORT_MAX);
    const truncated = rows.length < total;
    const body = writeAnswersFile(format, dataGapsTable(rows), 'Data gaps');
    const meta = {
      ontologyId,
      format,
      filters: { ...auditedPeriod(query), domain: auditedDomain, kind: kind ?? null },
      sort,
      count: rows.length,
      truncated,
    };
    await this.prisma.auditEvent
      .create({ data: { actorUserId: userId, action: 'ontology.data_gaps_exported', targetType: 'ontology', targetId: ontologyId, meta } })
      .catch((error: unknown) => this.logger.warn(`Audit ontology.data_gaps_exported for ontology ${ontologyId} not written (${errorKind(error)})`));
    this.logger.log(`Data gaps exported: ontology=${ontologyId} format=${format} count=${rows.length} truncated=${truncated}`);
    return { filename: `data-gaps-ontology-${ontologyId}.${format}`, contentType: ANSWERS_EXPORT_CONTENT_TYPES[format], body, count: rows.length, total, truncated };
  }

  private async gaps(ontologyId: string, query: DataGapsFilters): Promise<Gaps> {
    const ontology = await this.prisma.ontology.findUnique({ where: { id: ontologyId }, select: { id: true } });
    if (!ontology) throw itemNotFound('ontology', ontologyId);
    const scope: UsageScope = { ontologyId, ...periodOrLastDays(query, USAGE_DEFAULT_DAYS) };
    const [{ byName, withoutData, total: allItems }, countsReason, older] = await Promise.all([
      this.businessItems.itemsOf(ontologyId),
      this.whyNoCounts(ontologyId),
      this.prisma.dataAgentAnswerUsage.findFirst({
        where: { ontologyId, answeredAt: { gte: scope.from, lt: scope.to }, deriveVersion: { lt: USAGE_GAPS_DERIVE_VERSION } },
        select: { id: true },
      }),
    ]);

    const asked = new Map<string, AskedItemRow>();
    let totals: GapCounts | null = null;
    if (countsReason === null) {
      const rows = new Map((await this.prisma.$queryRaw<AskedItemRow[]>(askedItemsSql(scope))).map((row) => [row.name, row]));
      // Only what still has no data: a question that all its items can answer now is not counted
      for (const { name } of withoutData) if (rows.has(name)) asked.set(name, rows.get(name) as AskedItemRow);
      totals = asked.size === 0 ? { questions: 0, people: 0 } : (await this.prisma.$queryRaw<GapCounts[]>(gapTotalsSql(scope, [...asked.keys()])))[0];
    }

    const { domain, kind, sort } = query;
    const matching = withoutData.filter((i) => (!kind || i.kind === kind) && (!domain || (i.domain ?? UNASSIGNED_DOMAIN) === domain));
    const isDomain = domain === UNASSIGNED_DOMAIN || [...byName.values()].some((i) => i.domain === domain);
    return {
      auditedDomain: domain === undefined ? null : isDomain ? domain : 'unknown',
      matching: inOrder(matching, asked, sort).map((item) => {
        const row = asked.get(item.name);
        return {
          ...item,
          questions: row?.questions ?? (totals && 0),
          people: row?.people ?? (totals && 0),
          lastAskedAt: row?.lastAskedAt.toISOString() ?? null,
        };
      }),
      summary: { withoutData: withoutData.length, allItems, questions: totals?.questions ?? null, people: totals?.people ?? null, olderAnswersNotCounted: older !== null },
      domains: domainsOf(withoutData),
      countsRecorded: countsReason === null,
      countsReason,
      from: scope.from.toISOString(),
      to: scope.to.toISOString(),
    };
  }

  private async whyNoCounts(ontologyId: string): Promise<CountsReason | null> {
    if (!(await this.recorder.isEnabled())) return 'usage_off';
    // Older records do not say what was missed: 0 would not be true for them
    const recorded = await this.prisma.dataAgentAnswerUsage.findFirst({
      where: { ontologyId, deriveVersion: { gte: USAGE_GAPS_DERIVE_VERSION } },
      select: { id: true },
    });
    return recorded ? null : 'nothing_recorded';
  }
}

/** `items` are by name. Those nobody asked for come last, except by name; ties go to the latest asked, then the name. */
function inOrder(items: BusinessItem[], asked: ReadonlyMap<string, AskedItemRow>, sort: DataGapsFilters['sort']): BusinessItem[] {
  if (sort === 'name') return items;
  const value = ({ name }: BusinessItem): number => {
    const row = asked.get(name) as AskedItemRow;
    return sort === 'lastAsked' ? row.lastAskedAt.getTime() : row[sort];
  };
  const lastAsked = ({ name }: BusinessItem): number => (asked.get(name) as AskedItemRow).lastAskedAt.getTime();
  const first = items.filter((i) => asked.has(i.name)).sort((a, b) => value(b) - value(a) || lastAsked(b) - lastAsked(a));
  return [...first, ...items.filter((i) => !asked.has(i.name))];
}

/** By name; `Unassigned` last, when an item has no domain. */
function domainsOf(items: readonly BusinessItem[]): string[] {
  const names = new Set(items.map((i) => i.domain));
  const named = [...names].filter((d): d is string => d !== null).sort((a, b) => a.localeCompare(b, 'en'));
  return names.has(null) ? [...named, UNASSIGNED_DOMAIN] : named;
}

const COLUMNS: ReadonlyArray<readonly [name: string, value: (gap: DataGap) => CsvCell]> = [
  ['item', (g) => g.displayName],
  ['kind', (g) => g.kind],
  ['concept', (g) => g.conceptDisplayName],
  ['domain', (g) => g.domain],
  ['questions', (g) => g.questions],
  ['people', (g) => g.people],
  ['last_asked_at', (g) => g.lastAskedAt],
  ['name', (g) => g.name],
];

/** The header row, then one row per item. A count that is not recorded is an empty cell. */
export const dataGapsTable = (gaps: readonly DataGap[]): CsvCell[][] => [COLUMNS.map(([name]) => name), ...gaps.map((gap) => COLUMNS.map(([, value]) => value(gap)))];
