/**
 * The page of elements to review first (#1350). The database puts the rows in
 * order by the weights of `review-score.ts` and hands over one page: reading
 * 60,000 rows to order them here takes ten times as long, and 400 MB. What the
 * two say must be the same.
 */
import { Prisma } from '@prisma/client';
import type { PrismaService } from '../../prisma/prisma.service';
import { splitChildKey, type ElementKind } from './element-document';
import { CHECKED_KINDS, OWN_KINDS, RISK_POINTS, STATEMENT_KINDS } from './review-score';

type Where = Prisma.SemanticModelElementWhereInput;

const COLUMNS: Record<string, Prisma.Sql> = {
  semanticModelId: Prisma.sql`semantic_model_id::text`,
  kind: Prisma.sql`kind::text`,
  key: Prisma.sql`key`,
  origin: Prisma.sql`origin::text`,
  reviewStatus: Prisma.sql`review_status::text`,
  checkStatus: Prisma.sql`check_status::text`,
  inModel: Prisma.sql`in_model`,
  proposal: Prisma.sql`proposal`,
  provenance: Prisma.sql`provenance`,
};

const allOf = (conditions: Prisma.Sql[]) => (conditions.length > 0 ? Prisma.sql`(${Prisma.join(conditions, ' AND ')})` : Prisma.sql`true`);
const anyOf = (conditions: Prisma.Sql[]) => (conditions.length > 0 ? Prisma.sql`(${Prisma.join(conditions, ' OR ')})` : Prisma.sql`false`);

function conditionSql(name: string, condition: unknown): Prisma.Sql {
  const column = COLUMNS[name];
  if (column && name === 'semanticModelId' && typeof condition === 'string') return Prisma.sql`semantic_model_id = ${condition}::uuid`;
  if (column && (typeof condition === 'string' || typeof condition === 'boolean')) return Prisma.sql`${column} = ${condition}`;
  if (column && condition && typeof condition === 'object') {
    const operators = condition as Record<string, any>;
    const only = Object.keys(operators).sort().join();
    if (only === 'in') return Prisma.sql`${column} = ANY(${operators.in}::text[])`;
    if (only === 'startsWith') return Prisma.sql`${column} LIKE ${`${operators.startsWith}%`}`;
    if (only === 'contains,mode') return Prisma.sql`${column} ILIKE ${`%${operators.contains}%`}`;
    if (only === 'equals,path') return Prisma.sql`${column} #>> ${operators.path}::text[] = ${operators.equals}`;
    if (only === 'array_contains') return Prisma.sql`${column} @> ${JSON.stringify(operators.array_contains)}::jsonb`;
    if (only === 'equals' && operators.equals === Prisma.AnyNull) return Prisma.sql`(${column} IS NULL OR ${column} = 'null'::jsonb)`;
  }
  // A filter that is not known here must never be left out
  throw new Error(`The review order does not know the filter ${name}`);
}

/**
 * A filter of the element list as SQL: the forms that `whereFor` and
 * `namesOnlyWhere` use, read as Prisma reads them (`%` and `_` in a searched
 * text are wildcards there too), so that the total and the rows agree.
 */
export function whereSql(where: Where): Prisma.Sql {
  const many = (value: Where | Where[]) => (Array.isArray(value) ? value : [value]).map(whereSql);
  return allOf(
    Object.entries(where).map(([name, value]) => {
      if (name === 'AND') return allOf(many(value as Where | Where[]));
      if (name === 'OR') return anyOf(many(value as Where[]));
      if (name === 'NOT') return Prisma.sql`NOT coalesce(${allOf(many(value as Where | Where[]))}, false)`;
      return conditionSql(name, value);
    }),
  );
}

const pointsSql = (column: Prisma.Sql, points: Record<string, number>) =>
  Prisma.sql`CASE ${column} ${Prisma.join(Object.entries(points).map(([value, n]) => Prisma.sql`WHEN ${value} THEN ${n}::int`), ' ')} ELSE 0 END`;

const { check, finding, origin, namesOnly } = RISK_POINTS;
const { not_checked, ...checkedPoints } = check;

/** `riskOf`. */
const RISK = Prisma.sql`(
  ${pointsSql(COLUMNS.checkStatus, checkedPoints)}
  + CASE WHEN check_status::text = 'not_checked' AND kind::text = ANY(${[...CHECKED_KINDS]}::text[]) THEN ${not_checked}::int ELSE 0 END
  + ${pointsSql(Prisma.sql`reason_code`, finding)}
  + ${pointsSql(COLUMNS.origin, origin)}
  + CASE WHEN used.other_sources THEN 0 ELSE ${namesOnly}::int END
)`;

/** `usesOf` and `isNamesOnly`, of one row. */
const USED = Prisma.sql`(
  SELECT
    coalesce(sum(CASE WHEN e->>'kind' = 'view' THEN 1 WHEN e->>'kind' = ANY(${[...STATEMENT_KINDS]}::text[]) THEN coalesce((e->>'statements')::numeric, 0) ELSE 0 END), 0) AS uses,
    coalesce(bool_or(e->>'kind' <> ALL(${[...OWN_KINDS]}::text[])), false) AS other_sources
  FROM jsonb_array_elements(CASE WHEN jsonb_typeof(provenance) = 'array' THEN provenance ELSE '[]'::jsonb END) e
)`;

/**
 * The ids of one page: rows that need review first, then risk, then use, then
 * key. A total order, the same for every page: kind and key are unique in a model.
 */
export async function reviewPage(prisma: PrismaService, where: Where, { page, pageSize }: { page: number; pageSize: number }): Promise<string[]> {
  const rows = await prisma.$queryRaw<{ id: string }[]>(Prisma.sql`
    SELECT id::text AS id
    FROM semantic_model_elements CROSS JOIN LATERAL ${USED} used
    WHERE ${whereSql(where)}
    ORDER BY (review_status = 'needs_review') DESC, ${RISK} DESC, used.uses DESC, key COLLATE "C", kind::text
    LIMIT ${pageSize} OFFSET ${(page - 1) * pageSize}`);
  return rows.map((r) => r.id);
}

/** The datasets a row can belong to or name: a name may hold a dot, so every prefix of a field's key counts. */
function datasetsOf(row: { kind: string; key: string; evidence: unknown }): string[] {
  if (row.kind === 'dataset') return [row.key];
  if (row.kind === 'field') return [...row.key.matchAll(/\./g)].map((dot) => row.key.slice(0, dot.index));
  if (row.kind !== 'metric') return [];
  const used = (row.evidence as { datasetsUsed?: unknown } | null)?.datasetsUsed;
  return [splitChildKey('metric' satisfies ElementKind, row.key).dataset, ...(Array.isArray(used) ? used.filter((name) => typeof name === 'string') : [])];
}

/**
 * The part of the document that is about these rows, in the shape of a
 * document. A large one takes the database a moment to look through and the API a second to receive.
 */
export async function documentOfRows(
  prisma: PrismaService,
  semanticModelId: string,
  rows: readonly { kind: string; key: string; evidence: unknown }[],
): Promise<{ model: unknown; modelVersion: number } | null> {
  const datasets = [...new Set(rows.flatMap(datasetsOf))];
  const keysOf = (kind: string) => rows.filter((r) => r.kind === kind).map((r) => r.key);
  const [found] = await prisma.$queryRaw<{ modelVersion: number; relationships: unknown; metrics: unknown; datasets: unknown }[]>(Prisma.sql`
    SELECT m.model_version AS "modelVersion", part.relationships, part.metrics,
      jsonb_path_query_array(m.model, '$.semantic_model[0].datasets[*] ? (@.name == $names[*] || @.name == $ends[*].from || @.name == $ends[*].to)',
        jsonb_build_object('names', ${JSON.stringify(datasets)}::jsonb, 'ends', part.relationships)) AS datasets
    FROM semantic_models m CROSS JOIN LATERAL (
      SELECT
        jsonb_path_query_array(m.model, '$.semantic_model[0].relationships[*] ? (@.name == $names[*])', jsonb_build_object('names', ${JSON.stringify(keysOf('relationship'))}::jsonb)) AS relationships,
        jsonb_path_query_array(m.model, '$.semantic_model[0].metrics[*] ? (@.name == $names[*])', jsonb_build_object('names', ${JSON.stringify(keysOf('metric'))}::jsonb)) AS metrics
    ) part
    WHERE m.id = ${semanticModelId}::uuid`);
  if (!found) return null;
  const { modelVersion, ...parts } = found;
  return { model: { semantic_model: [parts] }, modelVersion };
}

/** The relationships of a dataset, in the shape of a document: what the filter by dataset looks up. */
export async function relationshipsOfDataset(prisma: PrismaService, semanticModelId: string, dataset: string): Promise<unknown> {
  const [found] = await prisma.$queryRaw<{ relationships: unknown }[]>(Prisma.sql`
    SELECT jsonb_path_query_array(model, '$.semantic_model[0].relationships[*] ? (@.from == $name || @.to == $name)', jsonb_build_object('name', ${dataset}::text)) AS relationships
    FROM semantic_models WHERE id = ${semanticModelId}::uuid`);
  return { semantic_model: [{ relationships: found?.relationships ?? [] }] };
}
