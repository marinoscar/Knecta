import { Prisma } from '@prisma/client';
import type { UsageScope } from './answer-usage.sql';
import { MISSING_KINDS, MISSING_ROLE } from './usage-codes';

/** The SQL of the data gaps (BF.7, #1234): the `missing` elements only. Every value is a bound parameter. */

const missingInScope = ({ ontologyId, from, to }: UsageScope): Prisma.Sql =>
  Prisma.sql`e.ontology_id = ${ontologyId}::uuid AND e.kind = ANY(${[...MISSING_KINDS]}::text[])
      AND e.answered_at >= ${from} AND e.answered_at < ${to} AND e.role = ${MISSING_ROLE}`;

const FROM = Prisma.sql`FROM data_agent_answer_usage_elements e JOIN data_agent_answer_usage u ON u.id = e.usage_id`;
/** A deleted person is not counted. */
const COUNTS = Prisma.sql`count(DISTINCT e.usage_id)::int AS "questions", count(DISTINCT u.user_id)::int AS "people"`;

export interface GapCounts {
  questions: number;
  people: number;
}

export interface AskedItemRow extends GapCounts {
  name: string;
  lastAskedAt: Date;
}

/** One row per name a question of the period needed. By name alone: an item can change its kind. */
export function askedItemsSql(scope: UsageScope): Prisma.Sql {
  return Prisma.sql`SELECT e.name AS "name", ${COUNTS}, max(e.answered_at) AS "lastAskedAt"
    ${FROM} WHERE ${missingInScope(scope)}
    GROUP BY e.name`;
}

/** The questions that needed at least one of these names, each once, and who asked them. */
export function gapTotalsSql(scope: UsageScope, names: readonly string[]): Prisma.Sql {
  return Prisma.sql`SELECT ${COUNTS} ${FROM} WHERE ${missingInScope(scope)} AND e.name = ANY(${[...names]}::text[])`;
}
