import { Injectable } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';

/** The verified query a person saved from an answer: never its question, SQL or notes. */
export interface AnswerVerifiedQuery {
  id: string;
  status: 'active' | 'disabled';
  createdAt: Date;
  createdByUserId: string | null;
}

/**
 * Which answers a verified query was saved from (ANS.2, #973), for the
 * Answers routes. Reads ids, the status and the author, and for Insights
 * (ANS.7, #978) and the suggested verified queries (QU.6, #1057) the SQL,
 * which is only tokenized or hashed and never returned. It writes
 * nothing: it stands beside `VerifiedQueriesService`, which the Data Agent
 * must not reach (`test/architecture/verified-queries.spec.ts`).
 */
@Injectable()
export class VerifiedQueryAnswersService {
  constructor(private readonly prisma: PrismaService) {}

  /** Ids of the answers with an active verified query. `ontologyId` null means every ontology. */
  async verifiedMessageIds(ontologyId: string | null): Promise<string[]> {
    const rows = await this.prisma.dataAgentVerifiedQuery.findMany({
      where: { ...(ontologyId === null ? {} : { ontologyId }), status: 'active', sourceMessageId: { not: null } },
      select: { sourceMessageId: true },
    });
    return [...new Set((rows ?? []).flatMap((r) => r.sourceMessageId ?? []))];
  }

  /** Which of these answers have an active verified query saved from them (ANS.16, #1062). */
  async verifiedAmong(messageIds: string[]): Promise<Set<string>> {
    if (messageIds.length === 0) return new Set();
    const rows = await this.prisma.dataAgentVerifiedQuery.findMany({
      where: { sourceMessageId: { in: messageIds }, status: 'active' },
      select: { sourceMessageId: true },
    });
    return new Set((rows ?? []).flatMap((r) => r.sourceMessageId ?? []));
  }

  /**
   * The active verified queries of an ontology, to count which datasets they
   * read and to tell which questions they cover (QU.6, #1057). The SQL never
   * leaves the server.
   */
  async activeQueries(ontologyId: string): Promise<Array<{ id: string; sql: string; sourceMessageId: string | null }>> {
    return (
      (await this.prisma.dataAgentVerifiedQuery.findMany({
        where: { ontologyId, status: 'active' },
        select: { id: true, sql: true, sourceMessageId: true },
      })) ?? []
    );
  }

  /** The verified query of each answer, by message id: the newest active one, else the newest. */
  async forMessages(messageIds: string[]): Promise<Map<string, AnswerVerifiedQuery>> {
    const out = new Map<string, AnswerVerifiedQuery>();
    if (messageIds.length === 0) return out;
    const rows = await this.prisma.dataAgentVerifiedQuery.findMany({
      where: { sourceMessageId: { in: messageIds } },
      select: { id: true, status: true, createdAt: true, createdByUserId: true, sourceMessageId: true },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    });
    for (const { sourceMessageId, status, ...row } of rows ?? []) {
      if (sourceMessageId === null) continue;
      const active = status === 'active';
      const current = out.get(sourceMessageId);
      if (!current || (active && current.status !== 'active')) {
        out.set(sourceMessageId, { ...row, status: active ? 'active' : 'disabled' });
      }
    }
    return out;
  }
}
