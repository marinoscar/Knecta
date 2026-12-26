import { Injectable } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import { questionsOfAnswers } from '../answer-question';
import type { HistoryWindow } from '../answers/history-window';
import { splitRatings } from '../diagnostics/rating-scope';
import { groupMembersSql, type GroupMemberRow, type UsageScope } from './answer-usage.sql';

/** One answer of a group. `rating`: any `down` wins; null when it is not rated or its chat was deleted. */
export interface GroupMember extends Omit<GroupMemberRow, 'patternKey'> {
  rating: 'up' | 'down' | null;
}

/** A stored answer with the question it replied to. */
export interface GroupAnswer {
  messageId: string;
  /** Null when its chat has no user message before it. */
  question: string | null;
}

/** Message ids of one existence read. */
const IDS_PER_READ = 5_000;

/**
 * The answers of the question groups, for the groups list (QU.5, #1056) and
 * the suggestions (QU.6). Returns question text: a caller audits its route,
 * and never logs what it gets.
 */
@Injectable()
export class UsageGroupsReader {
  constructor(private readonly prisma: PrismaService) {}

  /** The answers of each group by pattern key, newest first: of every group of the period, or of these. */
  async members(scope: UsageScope, patternKeys?: readonly string[]): Promise<Map<string, GroupMember[]>> {
    if (patternKeys?.length === 0) return new Map();
    const [rows, feedback] = await Promise.all([
      this.prisma.$queryRaw<GroupMemberRow[]>(groupMembersSql(scope, patternKeys)),
      this.prisma.dataAgentAnswerFeedback.findMany({ where: { ontologyId: scope.ontologyId }, select: { messageId: true, rating: true } }),
    ]);
    const ratings = splitRatings(feedback ?? []);
    const up = new Set(ratings.up);
    const down = new Set(ratings.down);
    const groups = new Map<string, GroupMember[]>();
    for (const { patternKey, ...row } of rows) {
      const member: GroupMember = { ...row, rating: down.has(row.messageId) ? 'down' : up.has(row.messageId) ? 'up' : null };
      const known = groups.get(patternKey);
      if (known) known.push(member);
      else groups.set(patternKey, [member]);
    }
    return groups;
  }

  /**
   * The first answer of each list whose message still exists and is inside the
   * history window. The newest of every list are looked up first, so a list
   * costs more only when its newest chats were deleted.
   */
  async firstStored(lists: ReadonlyMap<string, readonly GroupMember[]>, history: HistoryWindow | null): Promise<Map<string, string>> {
    const kept = new Set(history?.keptMessageIds);
    const found = new Map<string, string>();
    let open = [...lists].map(([key, members]) => ({
      key,
      ids: members.filter((m) => !history || m.answeredAt >= history.from || kept.has(m.messageId)).map((m) => m.messageId),
    }));
    for (let at = 0, take = 5; ; at += take, take = Math.max(1, Math.floor(IDS_PER_READ / open.length))) {
      open = open.filter(({ key, ids }) => !found.has(key) && ids.length > at);
      if (open.length === 0) return found;
      const asked = open.flatMap(({ ids }) => ids.slice(at, at + take));
      const rows = await this.prisma.dataChatMessage.findMany({ where: { id: { in: asked } }, select: { id: true } });
      const stored = new Set(rows.map((r) => r.id));
      for (const { key, ids } of open) {
        const first = ids.slice(at, at + take).find((id) => stored.has(id));
        if (first) found.set(key, first);
      }
    }
  }

  /** These answers with their questions, by message id. One deleted meanwhile is left out. */
  async withQuestions(messageIds: readonly string[]): Promise<Map<string, GroupAnswer>> {
    if (messageIds.length === 0) return new Map();
    const id = { in: [...messageIds] };
    const [messages, replies] = await Promise.all([
      this.prisma.dataChatMessage.findMany({ where: { id }, select: { id: true, chatId: true, createdAt: true } }),
      // The metadata of an answer is large: only whether it replied to a clarification is asked
      this.prisma.dataChatMessage.findMany({ where: { id, metadata: { path: ['resolvedQuestion', 'isReply'], equals: true } }, select: { id: true } }),
    ]);
    const isReply = new Set(replies.map((r) => r.id));
    const questions = await questionsOfAnswers(
      this.prisma,
      messages.map((m) => ({ messageId: m.id, chatId: m.chatId, createdAt: m.createdAt, isReply: isReply.has(m.id) })),
    );
    return new Map(messages.map((m) => [m.id, { messageId: m.id, question: questions.get(m.id)?.question ?? null }]));
  }
}
