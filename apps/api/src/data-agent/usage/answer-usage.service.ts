import { Injectable, Logger, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { resolveDataAgentSettings } from '../../common/schemas/settings.schema';
import { errorKind } from '../../common/utils/error-kind';
import { totalPagesOf } from '../../common/utils/paging';
import { BusinessOntologyReadService } from '../../ontologies/business/business-ontology-read.service';
import { PrismaService } from '../../prisma/prisma.service';
import { SystemSettingsService } from '../../settings/system-settings/system-settings.service';
import { periodOrLastDays, readHistoryWindow } from '../answers/history-window';
import {
  byTierSql,
  gapsSql,
  groupCountSql,
  groupsPageSql,
  periodKindsSql,
  repeatedSql,
  usageCountsSql,
  usedElementsSql,
  usedNamesSql,
  type GroupRow,
  type TierRow,
  type UsageCountsRow,
  type UsageScope,
  type UsedElementRow,
} from './answer-usage.sql';
import {
  USAGE_DEFAULT_DAYS,
  type UsageElementsQuery,
  type UsageExportQuery,
  type UsagePatternsQuery,
  type UsageSummaryQuery,
} from './dto/usage-query.dto';
import { modelElements, type ModelElements } from './model-elements';
import { patternLabel } from './pattern-label';
import { USAGE_GAPS, type ElementKind, type ElementRole, type PeriodKind, type UsageGap } from './usage-codes';
import { USAGE_EXPORT_CONTENT_TYPES, USAGE_EXPORT_MAX, usageFileHead, usageFileLine } from './usage-export';
import { UsageGroupsReader, type GroupAnswer } from './usage-groups.reader';
import { UsageModelFactsReader } from './usage-model-facts';
import type { UsagePattern } from './usage.types';

/** Most fields in the list of those no answer used. */
export const UNUSED_FIELDS_MAX = 2_000;
const EXPORT_BATCH_ROWS = 2_000;

export interface UsageSummary {
  period: { from: string; to: string };
  answers: number;
  dataAnswers: number;
  patterns: { complete: number; partial: number; none: number; distinct: number };
  repeated: { answers: number; patterns: number };
  gaps: Array<{ code: UsageGap; answers: number }>;
  nearVerified: { matched: number; high: number; medium: number; low: number; none: number };
  byTier: TierRow[];
  periodKinds: Array<{ kind: PeriodKind | null; answers: number }>;
}

export interface QuestionGroup extends Omit<GroupRow, 'pattern' | 'gaps'> {
  pattern: UsagePattern;
  gaps: UsageGap[];
  label: string;
  helpful: number;
  notRight: number;
  example: GroupAnswer | null;
}

export interface UsageElementItem {
  name: string;
  role?: Exclude<ElementRole, ''>;
  answers?: number;
  people?: number;
  lastUsedAt?: Date;
}

export interface Page<T> {
  items: T[];
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
}

export interface UsageElementsPage extends Page<UsageElementItem> {
  modelTotal: number | null;
  usedInModel: number | null;
  /** Fields of the model whose use is not recorded: in no count and no list. */
  untracked: number;
  truncated: boolean;
}

export interface UsageExportFile {
  /** The ontology id only: never a name. */
  filename: string;
  contentType: string;
  /** Records in the file. */
  count: number;
  truncated: boolean;
  chunks: AsyncGenerator<string, void, void>;
}

/**
 * The Questions API (QU.5, #1056; docs/specs/QUESTION-USAGE.md): what people
 * ask on an ontology and what the answers used, for an administrator. Counted
 * in SQL over the usage records; the Answers history window limits only which
 * answer a group shows as its example. It writes nothing but its audit rows.
 *
 * A question is returned in `patterns[].example` only. Audit and logs hold
 * ids, filters, codes and counts.
 */
@Injectable()
export class AnswerUsageService {
  private readonly logger = new Logger(AnswerUsageService.name);
  /** Changed by tests only. */
  exportLimits = { maxRows: USAGE_EXPORT_MAX, batchRows: EXPORT_BATCH_ROWS };

  constructor(
    private readonly prisma: PrismaService,
    private readonly systemSettings: SystemSettingsService,
    private readonly groups: UsageGroupsReader,
    private readonly businessOntology: BusinessOntologyReadService,
    private readonly modelFacts: UsageModelFactsReader,
  ) {}

  async summary(ontologyId: string, query: UsageSummaryQuery): Promise<UsageSummary> {
    const started = Date.now();
    const scope = await this.scopeOf(ontologyId, query);
    const { verifiedQueries } = await this.settings();
    const [[counts], [repeated], gaps, byTier, periodKinds] = await Promise.all([
      this.prisma.$queryRaw<UsageCountsRow[]>(usageCountsSql(scope, verifiedQueries.threshold)),
      this.prisma.$queryRaw<Array<{ distinct: number; patterns: number; answers: number }>>(repeatedSql(scope)),
      this.prisma.$queryRaw<UsageSummary['gaps']>(gapsSql(scope)),
      this.prisma.$queryRaw<TierRow[]>(byTierSql(scope)),
      this.prisma.$queryRaw<UsageSummary['periodKinds']>(periodKindsSql(scope)),
    ]);
    this.logger.log(`Usage summary: ontology=${ontologyId} answers=${counts.answers} ms=${Date.now() - started}`);
    return {
      period: { from: scope.from.toISOString(), to: scope.to.toISOString() },
      answers: counts.answers,
      dataAnswers: counts.dataAnswers,
      patterns: { complete: counts.complete, partial: counts.partial, none: counts.none, distinct: repeated.distinct },
      repeated: { answers: repeated.answers, patterns: repeated.patterns },
      gaps,
      nearVerified: { matched: counts.matched, high: counts.high, medium: counts.medium, low: counts.low, none: counts.noScore },
      byTier,
      periodKinds,
    };
  }

  /** One page of question groups. Audited: it returns question text. */
  async patterns(ontologyId: string, userId: string, query: UsagePatternsQuery): Promise<Page<QuestionGroup>> {
    const started = Date.now();
    const scope = await this.scopeOf(ontologyId, query);
    const { status, sort, page, pageSize } = query;
    const [rows, [{ total }]] = await Promise.all([
      this.prisma.$queryRaw<Array<GroupRow & { tokens: number }>>(groupsPageSql(scope, { status, sort, take: pageSize, skip: (page - 1) * pageSize })),
      this.prisma.$queryRaw<Array<{ total: number }>>(groupCountSql(scope, status)),
    ]);
    const members = await this.groups.members(scope, rows.map((r) => r.patternKey));
    const [examples, paired] = await Promise.all([this.examplesOf(scope, members), this.modelFacts.pairedRelationships(ontologyId)]);
    const items = rows.map(({ tokens: _sortedBy, pattern, gaps, ...row }): QuestionGroup => {
      const answers = members.get(row.patternKey) ?? [];
      return {
        ...row,
        pattern: pattern as UsagePattern,
        gaps: USAGE_GAPS.filter((code) => gaps?.includes(code)),
        label: patternLabel(pattern as UsagePattern, paired),
        helpful: answers.filter((a) => a.rating === 'up').length,
        notRight: answers.filter((a) => a.rating === 'down').length,
        example: examples.get(row.patternKey) ?? null,
      };
    });
    await this.audit(userId, 'data_agent.question_groups_listed', ontologyId, {
      ontologyId,
      filters: { ...auditedPeriod(query), status: status ?? null },
      sort,
      page,
      pageSize,
      count: items.length,
      total,
    });
    this.logger.log(`Question groups listed: ontology=${ontologyId} page=${page} items=${items.length} total=${total} ms=${Date.now() - started}`);
    return { items, total, page, pageSize, totalPages: totalPagesOf(total, pageSize) };
  }

  /** What the answers used, or what of the current model none of them did. A field no record can name is only counted (`untracked`). */
  async elements(ontologyId: string, query: UsageElementsQuery): Promise<UsageElementsPage> {
    const scope = await this.scopeOf(ontologyId, query);
    const { kind, used, page, pageSize } = query;
    const skip = (page - 1) * pageSize;
    const [current, usedPairs] = await Promise.all([
      this.currentElements(ontologyId, kind),
      this.prisma.$queryRaw<Array<{ name: string; role: string }>>(usedNamesSql(kind, scope)),
    ]);
    const usedNames = new Set(usedPairs.map((p) => p.name));
    const names = current?.names ?? null;
    const unused = names?.filter((name) => !usedNames.has(name)) ?? [];
    const counts = { modelTotal: names?.length ?? null, usedInModel: names && names.length - unused.length, untracked: current?.untracked ?? 0 };
    const paged = (items: UsageElementItem[], total: number, truncated = false): UsageElementsPage => ({
      items,
      total,
      page,
      pageSize,
      totalPages: totalPagesOf(total, pageSize),
      ...counts,
      truncated,
    });

    if (used) {
      const rows = await this.prisma.$queryRaw<UsedElementRow[]>(usedElementsSql(kind, scope, { take: pageSize, skip }));
      return paged(rows.map(({ role, ...row }) => ({ ...row, ...(role ? { role: role as Exclude<ElementRole, ''> } : {}) })), usedPairs.length);
    }
    const listed = kind === 'field' ? unused.sort().slice(0, UNUSED_FIELDS_MAX) : unused.sort();
    return paged(listed.slice(skip, skip + pageSize).map((name) => ({ name })), listed.length, listed.length < unused.length);
  }

  /** The newest records of a period. Counts them and writes the audit row; they are read while `chunks` is. */
  async export(ontologyId: string, userId: string, query: UsageExportQuery): Promise<UsageExportFile> {
    const scope = await this.scopeOf(ontologyId, query);
    const { format } = query;
    const total = await this.prisma.dataAgentAnswerUsage.count({ where: { ontologyId, answeredAt: { gte: scope.from, lt: scope.to } } });
    const count = Math.min(total, this.exportLimits.maxRows);
    const truncated = count < total;
    await this.audit(userId, 'data_agent.usage_exported', ontologyId, { ontologyId, format, filters: auditedPeriod(query), count, truncated });
    this.logger.log(`Usage exported: ontology=${ontologyId} format=${format} count=${count} truncated=${truncated}`);
    return {
      filename: `question-usage-ontology-${ontologyId}.${format}`,
      contentType: USAGE_EXPORT_CONTENT_TYPES[format],
      count,
      truncated,
      chunks: this.exportChunks(scope, format, count),
    };
  }

  /** The file, a batch of records at a time, each from the last one of the batch before. */
  private async *exportChunks(scope: UsageScope, format: UsageExportQuery['format'], count: number): AsyncGenerator<string, void, void> {
    yield usageFileHead(format);
    const { ontologyId, from, to } = scope;
    let after: { answeredAt: Date; id: string } | undefined;
    for (let left = count; left > 0; ) {
      const take = Math.min(this.exportLimits.batchRows, left);
      const rows = await this.prisma.dataAgentAnswerUsage
        .findMany({
          where: {
            ontologyId,
            answeredAt: after ? { gte: from, lte: after.answeredAt } : { gte: from, lt: to },
            ...(after ? { OR: [{ answeredAt: { lt: after.answeredAt } }, { id: { lt: after.id } }] } : {}),
          },
          orderBy: [{ answeredAt: 'desc' }, { id: 'desc' }],
          take,
        })
        .catch((error: unknown) => {
          // The headers are sent, so the download breaks off
          this.logger.error(`Usage export of ontology ${ontologyId} failed (${errorKind(error)})`);
          throw new Error('The usage export failed');
        });
      if (rows.length > 0) yield rows.map((row) => usageFileLine(format, row)).join('');
      if (rows.length < take) return;
      after = rows[rows.length - 1];
      left -= rows.length;
    }
  }

  /** The latest answer of each group that can still be opened, with its question. */
  private async examplesOf(scope: UsageScope, members: Awaited<ReturnType<UsageGroupsReader['members']>>): Promise<Map<string, GroupAnswer>> {
    const { diagnostics } = await this.settings();
    const history = await readHistoryWindow(this.prisma, diagnostics.retentionDays, scope);
    const latest = await this.groups.firstStored(members, history);
    const answers = await this.groups.withQuestions([...latest.values()]);
    return new Map([...latest].flatMap(([key, messageId]) => {
      const answer = answers.get(messageId);
      return answer ? [[key, answer] as const] : [];
    }));
  }

  /** The elements of one kind in the current model; null when it cannot be read. */
  private async currentElements(ontologyId: string, kind: ElementKind): Promise<ModelElements | null> {
    try {
      if (kind === 'concept') return { names: await this.businessOntology.conceptNames(ontologyId), untracked: 0 };
      const ontology = await this.prisma.ontology.findUnique({ where: { id: ontologyId }, select: { semanticModel: { select: { model: true } } } });
      return modelElements(ontology?.semanticModel?.model, kind);
    } catch (error) {
      this.logger.warn(`The ${kind} names of ontology ${ontologyId} could not be read (${errorKind(error)})`);
      return null;
    }
  }

  /** 404 for an unknown ontology. */
  private async scopeOf(ontologyId: string, period: { from?: Date; to?: Date }): Promise<UsageScope> {
    const ontology = await this.prisma.ontology.findUnique({ where: { id: ontologyId }, select: { id: true } });
    if (!ontology) throw new NotFoundException(`Ontology with ID ${ontologyId} not found`);
    return { ontologyId, ...periodOrLastDays(period, USAGE_DEFAULT_DAYS) };
  }

  private async settings() {
    return resolveDataAgentSettings((await this.systemSettings.getSettings()).dataAgent);
  }

  /** Ids, filters, codes and counts only. A failed audit write never fails the request. */
  private async audit(
    actorUserId: string,
    action: 'data_agent.question_groups_listed' | 'data_agent.usage_exported',
    ontologyId: string,
    meta: Prisma.InputJsonObject,
  ): Promise<void> {
    try {
      await this.prisma.auditEvent.create({ data: { actorUserId, action, targetType: 'ontology', targetId: ontologyId, meta } });
    } catch (error) {
      this.logger.warn(`Audit ${action} for ontology ${ontologyId} not written (${errorKind(error)})`);
    }
  }
}

/** The period as it was asked for; null means the default. */
export const auditedPeriod = ({ from, to }: { from?: Date; to?: Date }) => ({ from: from?.toISOString() ?? null, to: to?.toISOString() ?? null });
