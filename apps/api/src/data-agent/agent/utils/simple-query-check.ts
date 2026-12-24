import { sourceNames } from '../../../semantic-models/sources/dataset-source';
import type { GroundedJoinTree, RouterQuery } from '../types';
import type {
  JoinResolution,
  OntologyTopology,
  TopologyEdge,
} from '../../../ontologies/join-paths/join-path-resolver';
import { classifyFanOut, FanOutResult } from './fan-out';

/**
 * Checks of the router's simple-tier query (DA2.13), before any warehouse
 * call. Pure apart from the injected join resolver:
 *
 * 1. Join check: `datasetsUsed` are ontology datasets; `relationshipsUsed` are
 *    declared edges among them and connect them (DA2.7 rule). When they do
 *    not, the resolver on `datasetsUsed` says which bridge tables are missing
 *    or that no declared path exists. A pack table that the SQL reads but
 *    `datasetsUsed` omits is an undeclared join.
 * 2. Column check: every double-quoted identifier is a word of the used
 *    datasets' schemas, a table name, or an alias the SQL defines. Unquoted
 *    names are left to the dry run.
 * 3. Fan-out classification from `measureDatasets` (DA2.8): when the join tree
 *    is not safe, the query must pre-aggregate and supply `reconcileSql`.
 *
 * The dry run (DA2.11) is the fourth check; the `validate` node runs it.
 */

export interface SimpleCheckDataset {
  name: string;
  source: string;
  yaml: string;
  /** `"query"`: read through a query, named in SQL by the dataset name (#674). */
  sourceKind?: 'query';
  sourceTables?: string[];
}

export interface SimpleCheckContext {
  topology: OntologyTopology;
  /** Maps a written dataset name to the ontology's name, or null. */
  resolveName: (name: string) => string | null;
  /** Schemas known for the check (context pack plus datasets fetched for the query). */
  datasets: Map<string, SimpleCheckDataset>;
  /** The join path resolver on a set of datasets. */
  resolve: (datasets: string[]) => Promise<JoinResolution>;
}

export interface SimpleCheckResult {
  violations: string[];
  /** Canonical names of the datasets the query reads. */
  datasets: string[];
  measureDatasets: string[];
  /** The declared edges the query joins through (null when a dataset is unknown). */
  tree: GroundedJoinTree | null;
  fanOut: FanOutResult | null;
}

const lower = (s: string) => s.toLowerCase();

/** SQL without string literals and comments, so quotes inside them are not read as identifiers. */
export function stripSqlLiterals(sql: string): string {
  return sql
    .replace(/--[^\n]*/g, ' ')
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .replace(/'(?:[^']|'')*'/g, "''");
}

/** Every identifier-like word of a YAML schema (field names, expressions, source). */
function schemaWords(yaml: string): string[] {
  return yaml.match(/[A-Za-z_][A-Za-z0-9_$]*/g) ?? [];
}

/** Column check: double-quoted identifiers that no schema, table or SQL alias explains. */
export function checkQuotedColumns(sql: string, datasets: SimpleCheckDataset[]): string[] {
  const text = stripSqlLiterals(sql);
  const allowed = new Set<string>();
  for (const d of datasets) {
    allowed.add(lower(d.name));
    for (const part of sourceNames(d.source) ?? []) allowed.add(lower(part));
    for (const w of schemaWords(d.yaml ?? '')) allowed.add(lower(w));
  }
  // Aliases the SQL defines: `AS "x"`, CTEs `"x" AS (`, and `"x"(` column lists.
  for (const m of text.matchAll(/\bAS\s+"([^"]+)"/gi)) allowed.add(lower(m[1]));
  for (const m of text.matchAll(/"([^"]+)"\s*(?:\([^)]*\)\s*)?AS\s*\(/gi)) allowed.add(lower(m[1]));
  // Table aliases written right after a table reference: FROM a.b "t" / JOIN "a"."b" "t"
  for (const m of text.matchAll(/\b(?:FROM|JOIN)\s+[A-Za-z0-9_."]+\s+(?:AS\s+)?"([^"]+)"/gi)) allowed.add(lower(m[1]));

  const unknown: string[] = [];
  for (const m of text.matchAll(/"([^"]+)"(\s*\.)?/g)) {
    if (m[2]) continue; // qualifier (schema, table or alias) before a dot
    const name = m[1];
    if (!allowed.has(lower(name)) && !unknown.includes(name)) unknown.push(name);
  }
  return unknown.length > 0
    ? [
        `Columns ${unknown.map((c) => `"${c}"`).join(', ')} are not in the schemas of the datasets used ` +
          `(${datasets.map((d) => d.name).join(', ') || 'none'}). Use only columns from those YAML schemas.`,
      ]
    : [];
}

/** Pack tables the SQL reads without listing their dataset in datasetsUsed (schema-qualified sources only). */
export function findUnlistedTables(sql: string, used: Set<string>, datasets: SimpleCheckDataset[]): string[] {
  const text = lower(stripSqlLiterals(sql).replace(/"/g, ''));
  const found: string[] = [];
  for (const d of datasets) {
    const names = sourceNames(d.source) ?? [];
    if (used.has(d.name) || names.length < 2) continue;
    const source = lower(names.join('.')).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    if (new RegExp(`(^|[^a-z0-9_.])${source}($|[^a-z0-9_])`).test(text)) found.push(d.name);
  }
  return found;
}

/**
 * Tables the SQL reads that are no dataset of the pack but are read by the
 * query of a query dataset (#674): the dataset is read by its own name, never
 * by the tables behind it. A table written without its schema counts when the
 * queries read exactly one table of that name.
 */
export function findInlinedQueryTables(sql: string, datasets: SimpleCheckDataset[]): string[] {
  const text = lower(stripSqlLiterals(sql).replace(/"/g, ''));
  const tables = new Set(datasets.filter((d) => d.sourceKind !== 'query').map((d) => lower((sourceNames(d.source) ?? []).slice(-2).join('.'))));
  const datasetNames = new Set(datasets.map((d) => lower(d.name)));
  const tableNames = new Set(datasets.filter((d) => d.sourceKind !== 'query').map((d) => lower((sourceNames(d.source) ?? []).at(-1) ?? '')));
  /** Per table name, the `schema.table` forms the queries read. */
  const bareTables = new Map<string, Set<string>>();
  for (const d of datasets) {
    if (d.sourceKind !== 'query') continue;
    for (const read of d.sourceTables ?? []) {
      const names = (sourceNames(read) ?? []).map(lower);
      if (names.length < 2) continue;
      const name = names[names.length - 1];
      if (!bareTables.has(name)) bareTables.set(name, new Set());
      bareTables.get(name)!.add(names.slice(-2).join('.'));
    }
  }
  const violations: string[] = [];
  const seen = new Set<string>();
  for (const d of datasets) {
    if (d.sourceKind !== 'query') continue;
    for (const read of d.sourceTables ?? []) {
      const names = sourceNames(read) ?? [];
      if (names.length < 2) continue;
      const table = lower(names.slice(-2).join('.'));
      if (tables.has(table) || seen.has(table)) continue;
      const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const qualified = new RegExp(`(^|[^a-z0-9_.])([a-z0-9_]+\\.)?${escape(table)}($|[^a-z0-9_])`).test(text);
      // Without its schema: only when the queries read one table of that name, no dataset has the name, and the statement declares no CTE of it
      const bare = lower(names[names.length - 1]);
      const unqualified =
        !qualified &&
        bareTables.get(bare)?.size === 1 &&
        !datasetNames.has(bare) &&
        !tableNames.has(bare) &&
        new RegExp(`\\b(?:from|join)\\s+${escape(bare)}(?![a-z0-9_.$])`).test(text) &&
        !new RegExp(`(^|[^a-z0-9_.])${escape(bare)}\\s*(\\([^()]*\\)\\s*)?as\\s*(not\\s+)?(materialized\\s*)?\\(`).test(text);
      if (!qualified && !unqualified) continue;
      seen.add(table);
      violations.push(`The SQL reads the table ${table}, which is not a dataset. It is part of the dataset ${d.name}: read that dataset by its own name after FROM or JOIN.`);
    }
  }
  // The name of a query dataset with a schema in front: a table of the database, not the dataset
  const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  for (const d of datasets) {
    if (d.sourceKind !== 'query') continue;
    const found = new RegExp(`\\b(?:from|join)\\s+(?:only\\s+)?(?:[a-z0-9_$]+\\.)?([a-z0-9_$]+)\\.${escape(lower(d.name))}(?![a-z0-9_.$])`).exec(text);
    if (!found) continue;
    const table = `${found[1]}.${lower(d.name)}`;
    if (tables.has(table) || seen.has(table)) continue;
    seen.add(table);
    violations.push(`The SQL reads the table ${table}, which is not a dataset. The dataset ${d.name} is read by its own name alone after FROM or JOIN, with no schema in front.`);
  }
  return violations;
}

function formatPath(edges: TopologyEdge[]): string {
  return edges.map((e) => `"${e.relationshipName}" (${e.fromDataset} → ${e.toDataset})`).join(', ');
}

export async function checkSimpleQuery(query: RouterQuery, ctx: SimpleCheckContext): Promise<SimpleCheckResult> {
  const violations: string[] = [];

  // ── Datasets ──
  const datasets: string[] = [];
  const unknownDatasets: string[] = [];
  for (const raw of query.datasetsUsed) {
    const name = ctx.resolveName(raw);
    if (name === null) unknownDatasets.push(raw);
    else if (!datasets.includes(name)) datasets.push(name);
  }
  if (query.datasetsUsed.length === 0) {
    violations.push('datasetsUsed is empty; list every dataset the query reads.');
  }
  if (unknownDatasets.length > 0) {
    violations.push(`Datasets ${unknownDatasets.join(', ')} are not in the ontology. Use only the listed dataset names.`);
  }
  const used = new Set(datasets);
  const measureDatasets = query.measureDatasets
    .map((m) => ctx.resolveName(m))
    .filter((m): m is string => m !== null && used.has(m));

  // ── Joins: declared edges among the datasets used ──
  const usedEdges: TopologyEdge[] = [];
  for (const rel of query.relationshipsUsed) {
    const named = ctx.topology.edges.filter((e) => e.relationshipName === rel);
    if (named.length === 0) {
      violations.push(`Relationship "${rel}" is not declared in the ontology. Join only through the listed relationships.`);
      continue;
    }
    const inScope = named.filter((e) => !e.crossSource && used.has(e.fromDataset) && used.has(e.toDataset));
    if (named.every((e) => e.crossSource)) {
      violations.push(`Relationship "${rel}" connects datasets of different connections and cannot be joined in SQL.`);
      continue;
    }
    if (inScope.length === 0) {
      const e = named[0];
      violations.push(
        `Relationship "${rel}" joins ${e.fromDataset} and ${e.toDataset}, but datasetsUsed does not list both.`,
      );
      continue;
    }
    for (const e of inScope) if (!usedEdges.includes(e)) usedEdges.push(e);
  }

  if (datasets.length > 1) {
    const parent = new Map(datasets.map((d) => [d, d]));
    const find = (x: string): string => {
      let r = x;
      while (parent.get(r) !== r) r = parent.get(r)!;
      return r;
    };
    for (const e of usedEdges) parent.set(find(e.fromDataset), find(e.toDataset));
    const root = find(datasets[0]);
    const unjoined = datasets.filter((d) => find(d) !== root);
    if (unjoined.length > 0) {
      let hint = '';
      try {
        const resolution = await ctx.resolve(datasets);
        const trees = resolution.tree ? [resolution.tree] : resolution.alternatives ?? [];
        if (resolution.status === 'not_connected') {
          const pairs = (resolution.disconnected ?? []).map(([a, b]) => `${a} and ${b}`).join('; ');
          hint = ` The ontology declares no relationship path between ${pairs}: one query cannot join them.`;
        } else if (trees.length > 0) {
          const t = trees[0];
          hint =
            (t.bridgeDatasets.length > 0
              ? ` Missing bridge tables: ${t.bridgeDatasets.join(', ')} (add them to the query and to datasetsUsed).`
              : '') +
            ` A declared path${trees.length > 1 ? ' (one of several; choose by relationship context)' : ''}: ${formatPath(t.edges)}.`;
        }
      } catch {
        hint = '';
      }
      violations.push(
        `relationshipsUsed do not connect datasetsUsed: ${unjoined.join(', ')} ${unjoined.length === 1 ? 'is' : 'are'} not joined to ${datasets[0]}.${hint}`,
      );
    }
  } else if (datasets.length === 1 && usedEdges.some((e) => e.fromDataset !== e.toDataset)) {
    violations.push('The query reads one dataset but relationshipsUsed names a join between two datasets.');
  }

  const unlisted = findUnlistedTables(query.sql, used, [...ctx.datasets.values()]);
  if (unlisted.length > 0) {
    violations.push(
      `The SQL reads ${unlisted.join(', ')} but datasetsUsed does not list ${unlisted.length === 1 ? 'it' : 'them'}; ` +
        'list every dataset the query reads and join it only through declared relationships.',
    );
  }

  // A table that the query of a query dataset reads, written in place of the dataset (#674)
  violations.push(...findInlinedQueryTables(query.sql, [...ctx.datasets.values()]));

  // ── Columns ──
  if (unknownDatasets.length === 0) {
    const schemas = datasets.map((d) => ctx.datasets.get(d)).filter((d): d is SimpleCheckDataset => !!d);
    if (schemas.length === datasets.length) violations.push(...checkQuotedColumns(query.sql, schemas));
  }

  // ── Fan-out guard ──
  const tree: GroundedJoinTree | null =
    unknownDatasets.length === 0 && datasets.length > 0
      ? { datasets: [...datasets], bridgeDatasets: [], edges: usedEdges.map((e) => ({ ...e })) }
      : null;
  let fanOut: FanOutResult | null = null;
  if (tree && tree.edges.length > 0) {
    try {
      fanOut = classifyFanOut(tree, measureDatasets);
    } catch {
      fanOut = null;
    }
    if (fanOut && fanOut.classification !== 'safe' && !query.reconcileSql) {
      violations.push(
        `Fan-out (${fanOut.classification}): ${fanOut.reasons.join(' ')} Aggregate each measure dataset to the join grain in its own CTE, ` +
          'then join the CTEs, and supply reconcileSql (one row with each additive measure column, same aliases, aggregated on its own dataset with the same filters).',
      );
    }
  }

  return { violations, datasets, measureDatasets, tree, fanOut };
}
