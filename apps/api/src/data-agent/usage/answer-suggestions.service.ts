import { Injectable, Logger, NotFoundException } from '@nestjs/common';
import { itemNotFound } from '../../access/access-items';
import { resolveDataAgentSettings } from '../../common/schemas/settings.schema';
import { errorKind } from '../../common/utils/error-kind';
import { totalPagesOf } from '../../common/utils/paging';
import { assertNotDeleting, lockUnlessDeleting } from '../../ontologies/deletion/deletion-guard';
import { VerifiedQueryAnswersService } from '../../ontologies/verified-queries/verified-query-answers.service';
import { PrismaService } from '../../prisma/prisma.service';
import { SystemSettingsService } from '../../settings/system-settings/system-settings.service';
import { personName } from '../answers/answers.types';
import { periodOrLastDays, readHistoryWindow } from '../answers/history-window';
import { auditedPeriod, type Page } from './answer-usage.service';
import type { UsageScope } from './answer-usage.sql';
import { sqlFingerprint } from './derive-usage';
import { SUGGESTIONS_DEFAULT_DAYS, type DismissedQuery, type SuggestionsQuery } from './dto/suggestions.dto';
import { patternLabel } from './pattern-label';
import { rankSuggestions, type RankedSuggestion, type VerifiedCoverage } from './suggestions';
import { UsageGroupsReader, type GroupAnswer } from './usage-groups.reader';
import { UsageModelFactsReader } from './usage-model-facts';
import type { UsagePattern } from './usage.types';

/** 404 code: no usage record of the ontology has the pattern key. */
export const SUGGESTION_NOT_FOUND = 'SUGGESTION_NOT_FOUND';

export interface QuerySuggestion extends Omit<RankedSuggestion, 'openable'> {
  label: string;
  pattern: UsagePattern;
  answer: GroupAnswer;
}

export interface DismissedSuggestion {
  patternKey: string;
  label: string | null;
  dismissedBy: string | null;
  dismissedAt: Date;
}

/**
 * Suggested verified queries (QU.6, #1057; docs/specs/QUESTION-USAGE.md,
 * "Suggestions"): the question groups worth saving, for an administrator, and
 * the ones someone dismissed. The rules and the order are `rankSuggestions`.
 *
 * It writes dismissals and audit rows only, and is the only writer of
 * dismissals. It never creates or changes a verified query: a person saves one
 * from the answer page.
 *
 * A question is returned in `answer.question` only, and the list is audited for
 * it. The SQL of verified queries and answers is read to compare and to check,
 * and is never returned. Audit and logs hold ids, pattern keys and counts.
 */
@Injectable()
export class AnswerSuggestionsService {
  private readonly logger = new Logger(AnswerSuggestionsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly systemSettings: SystemSettingsService,
    private readonly groups: UsageGroupsReader,
    private readonly verifiedQueries: VerifiedQueryAnswersService,
    private readonly modelFacts: UsageModelFactsReader,
  ) {}

  /** One page of suggestions, best first. Audited: it returns question text. */
  async list(ontologyId: string, userId: string, query: SuggestionsQuery): Promise<Page<QuerySuggestion>> {
    const started = Date.now();
    await this.requireOntology(ontologyId);
    const scope: UsageScope = { ontologyId, ...periodOrLastDays(query, SUGGESTIONS_DEFAULT_DAYS) };
    const { page, pageSize } = query;
    const [members, verified, dismissed, history] = await Promise.all([
      this.groups.members(scope),
      this.coverageOf(ontologyId),
      this.prisma.dataAgentQuerySuggestionDismissal.findMany({ where: { ontologyId }, select: { patternKey: true } }),
      this.historyOf(scope),
    ]);
    const ranked = rankSuggestions(members, { verified, dismissed: new Set(dismissed.map((d) => d.patternKey)) });
    // Last, because it reads the stored answers: whether one can be opened and saved
    const openable = await this.groups.firstSavable(new Map(ranked.map((s) => [s.patternKey, s.openable])), history);
    const suggested = ranked.filter((s) => openable.has(s.patternKey));

    const shown = suggested.slice((page - 1) * pageSize, page * pageSize);
    const [patterns, answers, facts] = await Promise.all([
      this.groups.patterns(ontologyId, shown.map((s) => s.patternKey)),
      this.groups.withQuestions(shown.map((s) => openable.get(s.patternKey)!)),
      this.modelFacts.labelFacts(ontologyId),
    ]);
    const items = shown.flatMap(({ openable: _answers, ...suggestion }): QuerySuggestion[] => {
      const pattern = patterns.get(suggestion.patternKey);
      const answer = answers.get(openable.get(suggestion.patternKey)!);
      // Deleted since it was found
      return pattern && answer ? [{ ...suggestion, label: patternLabel(pattern, facts), pattern, answer }] : [];
    });
    const total = suggested.length;
    await this.audit(userId, 'data_agent.query_suggestions_listed', ontologyId, {
      ontologyId,
      filters: auditedPeriod(query),
      page,
      pageSize,
      count: items.length,
      total,
    });
    this.logger.log(
      `Query suggestions listed: ontology=${ontologyId} groups=${members.size} candidates=${ranked.length} total=${total} items=${items.length} ms=${Date.now() - started}`,
    );
    return { items, total, page, pageSize, totalPages: totalPagesOf(total, pageSize) };
  }

  /** The dismissed groups, latest first. No question: not audited. */
  async dismissed(ontologyId: string, { page, pageSize }: DismissedQuery): Promise<Page<DismissedSuggestion>> {
    await this.requireOntology(ontologyId);
    const [rows, total] = await Promise.all([
      this.prisma.dataAgentQuerySuggestionDismissal.findMany({
        where: { ontologyId },
        select: { patternKey: true, createdAt: true, dismissedBy: { select: { displayName: true, providerDisplayName: true } } },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        take: pageSize,
        skip: (page - 1) * pageSize,
      }),
      this.prisma.dataAgentQuerySuggestionDismissal.count({ where: { ontologyId } }),
    ]);
    const [patterns, facts] = await Promise.all([this.groups.patterns(ontologyId, rows.map((r) => r.patternKey)), this.modelFacts.labelFacts(ontologyId)]);
    const items = rows.map(({ patternKey, createdAt, dismissedBy }): DismissedSuggestion => {
      const pattern = patterns.get(patternKey);
      return { patternKey, label: pattern ? patternLabel(pattern, facts) : null, dismissedBy: personName(dismissedBy), dismissedAt: createdAt };
    });
    return { items, total, page, pageSize, totalPages: totalPagesOf(total, pageSize) };
  }

  /** Dismisses a group for everyone. One that is dismissed already keeps who did it and when. */
  async dismiss(ontologyId: string, patternKey: string, userId: string): Promise<void> {
    const count = await this.prisma.$transaction(async (tx) => {
      await lockUnlessDeleting(tx, ontologyId);
      const record = await tx.dataAgentAnswerUsage.findFirst({ where: { ontologyId, patternKey }, select: { id: true } });
      if (!record) throw new NotFoundException({ code: SUGGESTION_NOT_FOUND, message: 'No recorded answer on this ontology has this pattern key' });
      const created = await tx.dataAgentQuerySuggestionDismissal.createMany({ data: [{ ontologyId, patternKey, dismissedById: userId }], skipDuplicates: true });
      return created.count;
    });
    if (count > 0) await this.changed(userId, 'data_agent.query_suggestion_dismissed', ontologyId, patternKey);
  }

  /** The group may be suggested again. Also succeeds when it is not dismissed or its records are gone. */
  async restore(ontologyId: string, patternKey: string, userId: string): Promise<void> {
    assertNotDeleting(await this.requireOntology(ontologyId));
    const { count } = await this.prisma.dataAgentQuerySuggestionDismissal.deleteMany({ where: { ontologyId, patternKey } });
    if (count > 0) await this.changed(userId, 'data_agent.query_suggestion_restored', ontologyId, patternKey);
  }

  /** What the active verified queries cover. Their SQL is hashed here as the usage record hashes that of an answer. */
  private async coverageOf(ontologyId: string): Promise<VerifiedCoverage> {
    const active = await this.verifiedQueries.activeQueries(ontologyId);
    return {
      ids: new Set(active.map((q) => q.id)),
      sourceMessageIds: new Set(active.flatMap((q) => q.sourceMessageId ?? [])),
      fingerprints: new Set(active.flatMap((q) => sqlFingerprint(q.sql) ?? [])),
    };
  }

  private async historyOf(scope: UsageScope) {
    const { diagnostics } = resolveDataAgentSettings((await this.systemSettings.getSettings()).dataAgent);
    return readHistoryWindow(this.prisma, diagnostics.retentionDays, scope);
  }

  /** 404 for an unknown ontology. */
  private async requireOntology(ontologyId: string): Promise<{ status: string }> {
    const ontology = await this.prisma.ontology.findUnique({ where: { id: ontologyId }, select: { status: true } });
    if (!ontology) throw itemNotFound('ontology', ontologyId);
    return ontology;
  }

  private async changed(
    userId: string,
    action: 'data_agent.query_suggestion_dismissed' | 'data_agent.query_suggestion_restored',
    ontologyId: string,
    patternKey: string,
  ): Promise<void> {
    await this.audit(userId, action, ontologyId, { ontologyId, patternKey });
    this.logger.log(`${action}: ontology=${ontologyId} patternKey=${patternKey}`);
  }

  /** Ids, filters, pattern keys and counts only. A failed audit write never fails the request. */
  private async audit(
    actorUserId: string,
    action: 'data_agent.query_suggestions_listed' | 'data_agent.query_suggestion_dismissed' | 'data_agent.query_suggestion_restored',
    ontologyId: string,
    meta: { ontologyId: string } & Record<string, string | number | ReturnType<typeof auditedPeriod>>,
  ): Promise<void> {
    try {
      await this.prisma.auditEvent.create({ data: { actorUserId, action, targetType: 'ontology', targetId: ontologyId, meta } });
    } catch (error) {
      this.logger.warn(`Audit ${action} for ontology ${ontologyId} not written (${errorKind(error)})`);
    }
  }
}
