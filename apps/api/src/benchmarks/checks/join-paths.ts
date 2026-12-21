/**
 * Join paths (BM.7, #244; docs/specs/BENCHMARKS.md §7): for each multi-table
 * question, does `JoinPathResolverService.resolve` return the joins of the
 * reference SQL, with the right fan-out direction? Graded as an exact match of
 * oriented edge sets. Pure.
 *
 * Everything here works in table-key space (`tableKey`: last name component,
 * lower-cased). An edge is oriented as the resolver orients it: `from` is the
 * many side, `to` the one side. The reference SQL does not say which side is
 * the many side, so the orientation of each reference join comes from the
 * suite's gold relationships (the factory semantic model). An ontology whose
 * relationship points the wrong way therefore fails with `wrong_direction`:
 * that is the fan-out direction check.
 */
import { labelDirections, type JoinResolution, type JoinTree } from '../../ontologies/join-paths/join-path-resolver';
import { extractReferenceTables, tableKey } from '../grading/retrieval';
import {
  CHECK_NAMES,
  type CheckQuestionResult,
  type CheckResult,
  checkOutcome,
  counts,
  round,
} from './check-types';

/** A relationship in table-key space; `from` is the many side. */
export interface KeyedEdge {
  name: string;
  from: string;
  to: string;
  fromColumns: string[];
  toColumns: string[];
}

export type ExpectedJoins =
  | { status: 'single_table'; tables: string[] }
  | { status: 'ok'; tables: string[]; baseTable: string; edges: KeyedEdge[] }
  | { status: 'not_derivable'; tables: string[]; reason: string }
  | { status: 'undeclared'; tables: string[]; joins: string[] };

const IDENT = '(?:"[^"]+"|`[^`]+`|\\[[^\\]]+\\]|[A-Za-z_][\\w$]*)';
const TABLE_ALIAS = new RegExp(
  `\\b(?:from|join)\\s+(${IDENT}(?:\\s*\\.\\s*${IDENT}){0,2})(?:\\s+(?:as\\s+)?(${IDENT}))?`,
  'gi',
);
const EQUALITY = new RegExp(`(${IDENT})\\s*\\.\\s*(${IDENT})\\s*=\\s*(${IDENT})\\s*\\.\\s*(${IDENT})`, 'g');
/** Constructs where FROM does not introduce a table (as in `retrieval.ts`). */
const NON_TABLE_FROM = /\b(?:extract|substring|trim|overlay|position)\s*\([^()]*\)|\bdistinct\s+from\b/gi;
const CTE_NAME = new RegExp(`(?:\\bwith(?:\\s+recursive)?|,)\\s*(${IDENT})\\s+as\\s*\\(`, 'gi');
/** Words that can follow a table reference and are not an alias. */
const NOT_ALIAS = new Set([
  'on', 'using', 'where', 'join', 'inner', 'left', 'right', 'full', 'outer', 'cross', 'natural', 'lateral',
  'group', 'order', 'having', 'limit', 'offset', 'union', 'intersect', 'except', 'window', 'fetch', 'for',
  'and', 'or', 'as', 'select', 'from', 'with', 'returning', 'tablesample',
]);

function unquote(part: string): string {
  return part.trim().replace(/^["`[]|["`\]]$/g, '').toLowerCase();
}

/** `from(cols)>to(cols)`, the identity of an oriented edge. */
export function edgeKey(e: Pick<KeyedEdge, 'from' | 'to' | 'fromColumns' | 'toColumns'>): string {
  const cols = (c: string[]) => c.map((x) => x.toLowerCase()).join(',');
  return `${e.from}(${cols(e.fromColumns)})>${e.to}(${cols(e.toColumns)})`;
}

function reversedKey(e: KeyedEdge): string {
  return edgeKey({ from: e.to, to: e.from, fromColumns: e.toColumns, toColumns: e.fromColumns });
}

function stripLiteralsAndComments(sql: string): string {
  return sql
    .replace(/--[^\n]*/g, ' ')
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .replace(/'(?:[^']|'')*'/g, "''")
    .replace(NON_TABLE_FROM, ' ');
}

/**
 * The joins a reference SQL makes between real tables, oriented by the gold
 * relationships. `not_derivable` when the equalities between real tables do
 * not connect every table the SQL reads (joins through a CTE or a subquery)
 * or an alias names two tables; `undeclared` when a join has no gold
 * relationship.
 */
export function deriveExpectedJoins(sql: string, goldEdges: KeyedEdge[]): ExpectedJoins {
  const tables = extractReferenceTables(sql);
  if (tables.length < 2) return { status: 'single_table', tables };

  const text = stripLiteralsAndComments(sql);
  const ctes = new Set<string>();
  for (const m of text.matchAll(CTE_NAME)) ctes.add(unquote(m[1]));

  // alias (or bare table name) → table key; null = CTE or ambiguous
  const aliases = new Map<string, string | null>();
  let baseTable: string | null = null;
  const bind = (alias: string, table: string | null) => {
    const prev = aliases.get(alias);
    if (prev === undefined) aliases.set(alias, table);
    else if (prev !== table) aliases.set(alias, null);
  };
  const conflicts = new Set<string>();
  for (const m of text.matchAll(TABLE_ALIAS)) {
    const key = tableKey(m[1]);
    const table = ctes.has(key) ? null : key;
    if (table && !baseTable) baseTable = table;
    const aliasRaw = m[2] ? unquote(m[2]) : null;
    const alias = aliasRaw && !NOT_ALIAS.has(aliasRaw) ? aliasRaw : null;
    bind(key, table);
    if (alias) {
      const prev = aliases.get(alias);
      if (prev !== undefined && prev !== table) conflicts.add(alias);
      bind(alias, table);
    }
  }

  // Column pairs per (table, table): only equalities between two real tables
  const pairs = new Map<string, { a: string; b: string; cols: Array<[string, string]> }>();
  let usedConflict = false;
  for (const m of text.matchAll(EQUALITY)) {
    const [la, ca, lb, cb] = [unquote(m[1]), unquote(m[2]), unquote(m[3]), unquote(m[4])];
    if (conflicts.has(la) || conflicts.has(lb)) usedConflict = true;
    const ta = aliases.get(la);
    const tb = aliases.get(lb);
    if (!ta || !tb || ta === tb) continue;
    const swap = ta > tb || (ta === tb && la > lb);
    const [a, b, colA, colB] = swap ? [tb, ta, cb, ca] : [ta, tb, ca, cb];
    // One join per pair of aliases: a table joined twice (role-playing) gives two joins
    const id = swap ? `${lb}|${la}` : `${la}|${lb}`;
    if (!pairs.has(id)) pairs.set(id, { a, b, cols: [] });
    const entry = pairs.get(id)!;
    if (!entry.cols.some(([x, y]) => x === colA && y === colB)) entry.cols.push([colA, colB]);
  }
  if (usedConflict) {
    return { status: 'not_derivable', tables, reason: 'An alias of the reference SQL names two different tables' };
  }

  const edges: KeyedEdge[] = [];
  const undeclared: string[] = [];
  for (const { a, b, cols } of pairs.values()) {
    const match = findGoldEdge(goldEdges, a, b, cols);
    if (match) edges.push(match);
    else undeclared.push(`${a}(${cols.map((c) => c[0]).join(',')})=${b}(${cols.map((c) => c[1]).join(',')})`);
  }
  if (undeclared.length > 0) return { status: 'undeclared', tables, joins: undeclared.sort() };

  const distinct = sortEdges([...new Map(edges.map((e) => [edgeKey(e), e])).values()]);
  if (distinct.length > tables.length - 1) {
    return {
      status: 'not_derivable',
      tables,
      reason: 'The reference SQL joins a table more than once (role-playing): the resolver connects datasets, not roles',
    };
  }
  if (!connects(tables, edges)) {
    return {
      status: 'not_derivable',
      tables,
      reason: 'The reference SQL joins some tables through a CTE or a subquery: its table joins do not connect every table',
    };
  }
  return { status: 'ok', tables, baseTable: baseTable ?? tables[0], edges: distinct };
}

function findGoldEdge(gold: KeyedEdge[], a: string, b: string, cols: Array<[string, string]>): KeyedEdge | null {
  const same = (x: string[], y: string[]) =>
    x.length === y.length && [...x].map((s) => s.toLowerCase()).sort().join() === [...y].map((s) => s.toLowerCase()).sort().join();
  const pairSet = (from: string[], to: string[]) => from.map((f, i) => `${f.toLowerCase()}=${(to[i] ?? '').toLowerCase()}`);
  const sqlAB = cols.map(([x, y]) => `${x}=${y}`);
  const sqlBA = cols.map(([x, y]) => `${y}=${x}`);
  for (const r of gold) {
    const rel = pairSet(r.fromColumns, r.toColumns);
    if (r.from === a && r.to === b && same(rel, sqlAB)) return r;
    if (r.from === b && r.to === a && same(rel, sqlBA)) return r;
  }
  return null;
}

function connects(tables: string[], edges: KeyedEdge[]): boolean {
  const parent = new Map(tables.map((t) => [t, t]));
  const find = (x: string): string => {
    let r = x;
    while (parent.get(r) !== r) r = parent.get(r)!;
    return r;
  };
  for (const e of edges) {
    if (!parent.has(e.from) || !parent.has(e.to)) continue;
    parent.set(find(e.from), find(e.to));
  }
  return new Set(tables.map(find)).size === 1;
}

function sortEdges(edges: KeyedEdge[]): KeyedEdge[] {
  return [...edges].sort((x, y) => edgeKey(x).localeCompare(edgeKey(y)));
}

/** A resolver tree moved into table-key space with `datasetTable` (dataset name → table key). */
export function treeToTableKeys(tree: JoinTree, datasetTable: (name: string) => string): KeyedEdge[] {
  return tree.edges.map((e) => ({
    name: e.relationshipName,
    from: datasetTable(e.fromDataset),
    to: datasetTable(e.toDataset),
    fromColumns: e.fromColumns,
    toColumns: e.toColumns,
  }));
}

/** True when walking out from `base` over `edges` takes a one-to-many step. */
export function fanOutRisk(base: string, edges: KeyedEdge[]): boolean | null {
  const datasets = [...new Set([base, ...edges.flatMap((e) => [e.from, e.to])])];
  try {
    return labelDirections(
      {
        datasets,
        bridgeDatasets: [],
        edges: edges.map((e) => ({
          relationshipName: e.name,
          fromDataset: e.from,
          toDataset: e.to,
          fromColumns: e.fromColumns,
          toColumns: e.toColumns,
        })),
      },
      base,
    ).fanOutRisk;
  } catch {
    return null;
  }
}

export interface JoinQuestionInput {
  questionId: string;
  expected: ExpectedJoins;
  /** Resolver answer with trees in table-key space, or null when it threw. */
  resolution: (Omit<JoinResolution, 'tree' | 'alternatives'> & { edges?: KeyedEdge[]; alternatives?: KeyedEdge[][] }) | null;
  error?: string;
  durationMs?: number;
}

/** Grade one question. Single-table questions are not part of this check (`skipped`). */
export function gradeJoinQuestion(input: JoinQuestionInput): CheckQuestionResult {
  const { questionId, expected } = input;
  if (expected.status === 'single_table') {
    return { questionId, outcome: 'skipped', detail: 'Single-table question' };
  }
  if (expected.status === 'not_derivable') {
    return { questionId, outcome: 'skipped', detail: expected.reason, data: { tables: expected.tables } };
  }
  if (expected.status === 'undeclared') {
    return {
      questionId,
      outcome: 'failed',
      detail: `The reference SQL makes ${expected.joins.length} join(s) the suite's gold relationships do not declare`,
      data: { tables: expected.tables, undeclaredJoins: expected.joins, reason: 'reference_join_undeclared' },
    };
  }
  const expectedKeys = expected.edges.map(edgeKey);
  const base = {
    tables: expected.tables,
    expectedEdges: expectedKeys,
    expectedFanOut: fanOutRisk(expected.baseTable, expected.edges),
    ...(input.durationMs !== undefined ? { durationMs: input.durationMs } : {}),
  };
  const res = input.resolution;
  if (!res) {
    return {
      questionId,
      outcome: 'inconclusive',
      detail: `The join path resolver could not run: ${input.error ?? 'unknown error'}`,
      data: base,
    };
  }

  const sameSet = (edges: KeyedEdge[]) => {
    const keys = new Set(edges.map(edgeKey));
    return keys.size === expectedKeys.length && expectedKeys.every((k) => keys.has(k));
  };

  if (res.status === 'ok' && res.edges) {
    const got = sortEdges(res.edges);
    const gotKeys = got.map(edgeKey);
    const data = { ...base, status: res.status, resolvedEdges: gotKeys, resolvedFanOut: fanOutRisk(expected.baseTable, got) };
    if (sameSet(got)) {
      return { questionId, outcome: 'passed', detail: `${expectedKeys.length} edge(s) match`, data };
    }
    const gotSet = new Set(gotKeys);
    const reversed = expected.edges.filter((e) => gotSet.has(reversedKey(e))).map(edgeKey);
    const missing = expectedKeys.filter((k) => !gotSet.has(k));
    const extra = gotKeys.filter((k) => !expectedKeys.includes(k));
    const reason = reversed.length > 0 ? 'wrong_direction' : 'edge_set_mismatch';
    return {
      questionId,
      outcome: 'failed',
      detail:
        reversed.length > 0
          ? `Wrong fan-out direction on ${reversed.length} edge(s): ${reversed.join('; ')}`
          : `Edge sets differ: missing ${missing.length}, extra ${extra.length}`,
      data: { ...data, reason, missingEdges: missing, extraEdges: extra, reversedEdges: reversed },
    };
  }

  if (res.status === 'ambiguous') {
    const alternatives = res.alternatives ?? [];
    const index = alternatives.findIndex(sameSet);
    const data = { ...base, status: res.status, alternatives: alternatives.length, matchingAlternative: index >= 0 ? index : null };
    return index >= 0
      ? {
          questionId,
          outcome: 'passed',
          detail: `Ambiguous: the reference joins are alternative ${index + 1} of ${alternatives.length}`,
          data,
        }
      : {
          questionId,
          outcome: 'failed',
          detail: `Ambiguous: none of the ${alternatives.length} alternative(s) is the reference join set`,
          data: { ...data, reason: 'edge_set_mismatch' },
        };
  }

  return {
    questionId,
    outcome: 'failed',
    detail:
      res.status === 'unknown_dataset'
        ? `The ontology has no dataset for ${(res.unknown ?? []).length} reference table(s)`
        : `The resolver found no path between ${(res.disconnected ?? []).length} pair(s) of tables`,
    data: {
      ...base,
      status: res.status,
      reason: res.status,
      ...(res.unknown ? { unknown: res.unknown } : {}),
      ...(res.disconnected ? { disconnected: res.disconnected } : {}),
    },
  };
}

export function summarizeJoinPaths(perQuestion: CheckQuestionResult[], durationMs?: number): CheckResult {
  const { total, passed } = counts(perQuestion);
  const outcome = checkOutcome(perQuestion);
  const skipped = perQuestion.filter((q) => q.outcome === 'skipped' && q.detail !== 'Single-table question').length;
  const inconclusive = perQuestion.filter((q) => q.outcome === 'inconclusive').length;
  return {
    name: CHECK_NAMES.joinPaths,
    outcome,
    total,
    passed,
    ...(outcome === 'inconclusive'
      ? { reason: total === 0 ? 'No multi-table question could be checked' : `${inconclusive} question(s) could not be checked` }
      : {}),
    metrics: {
      questions: total,
      exactMatchRate: total > 0 ? round(passed / total) : null,
      wrongDirection: perQuestion.filter((q) => (q.data as { reason?: string } | undefined)?.reason === 'wrong_direction').length,
      notDerivable: skipped,
      inconclusive,
    },
    ...(durationMs !== undefined ? { durationMs } : {}),
    perQuestion,
  };
}
