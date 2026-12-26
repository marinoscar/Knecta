import { Prisma } from '@prisma/client';
import { diagnosticsScopeSql } from '../diagnostics/admin-diagnostics.sql';

/** Answers read per page of a rebuild. */
export const USAGE_REBUILD_PAGE_SIZE = 200;

/** A finished answer, and what is known of its record. */
export interface RebuildPageRow {
  messageId: string;
  createdAt: Date;
  /** `createdAt` with its microseconds, which a `Date` does not hold: without them a page would start with the last answer of the one before. */
  position: string;
  /** Null without a record. */
  deriveVersion: number | null;
  patternGaps: string[] | null;
}

/** The answers after `after`, oldest first: those of the Answers list (no benchmark chat, none `generating`). */
export function rebuildPageSql(ontologyId: string, after: Pick<RebuildPageRow, 'messageId' | 'position'> | null): Prisma.Sql {
  const next = after ? [Prisma.sql`(m.created_at, m.id) > (${after.position}::timestamptz, ${after.messageId}::uuid)`] : [];
  return Prisma.sql`SELECT p.id AS "messageId", p.created_at AS "createdAt", p.created_at::text AS "position",
      u.derive_version AS "deriveVersion", u.pattern_gaps AS "patternGaps"
    FROM (
      SELECT m.id, m.created_at ${diagnosticsScopeSql(ontologyId, {}, {}, next)}
      ORDER BY m.created_at, m.id
      LIMIT ${USAGE_REBUILD_PAGE_SIZE}
    ) p
    LEFT JOIN data_agent_answer_usage u ON u.message_id = p.id
    ORDER BY p.created_at, p.id`;
}
