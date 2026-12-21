/**
 * Seeded generator of the Knecta scale pack (BM.22, #259;
 * docs/specs/BENCHMARKS.md §4.3).
 *
 * From the table specification (`spec.ts`) and a seed it produces, in one
 * pass and with no clock, environment or file input:
 * - the DDL (`schema.sql`) and the frozen schema dump of the control arm;
 * - the seeded data, parents before children;
 * - the gold OSI semantic model (datasets, relationships from the declared
 *   foreign keys, metrics), exact by construction;
 * - the benchmark questions with reference SQL, from templates over the
 *   foreign-key graph, spread over the business domains and categories;
 * - verified examples and labelled value phrases.
 *
 * Same seed, same bytes: `generateScalePack(seed)` is a pure function
 * (`__tests__/generator.spec.ts` compares two runs). The questions are
 * produced only by templates; nothing is hand-written per question.
 *
 * Reference SQL uses each table's own name as its alias and only ANSI SQL
 * that runs unchanged on PostgreSQL and on DuckDB (the unit test runs every
 * statement on a DuckDB copy).
 */
import * as yaml from 'js-yaml';
import type {
  OSIDataset,
  OSIField,
  OSIMetric,
  OSIRelationship,
  OSISemanticModel,
} from '../../../semantic-models/agent/osi/types';
import { buildSchemaDump } from '../../control/schema-dump';
import type { BenchmarkQuestion, Category } from '../../suites/questions';
import type { PackTableData } from '../../suites/suite.types';
import type { BenchmarkValuePhrase } from '../../suites/value-phrases';
import type { BenchmarkVerifiedQuery } from '../../suites/verified-queries';
import {
  ABSENT_CONCEPTS,
  BUSINESS_DOMAINS,
  type BusinessDomain,
  DATE_FROM,
  DATE_TO,
  METRICS,
  type MetricSpec,
  TABLES,
  type TableSpec,
} from './spec';

export const SCALE_SCHEMA = 'knecta_scale';
export const SCALE_SEED = 20261221;

type Cell = string | number | boolean | null;

// ─── deterministic PRNG (mulberry32, as the fixture) ───

export function makeRng(seed: number) {
  let a = seed >>> 0;
  const next = (): number => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const int = (min: number, max: number) => min + Math.floor(next() * (max - min + 1));
  return {
    next,
    int,
    pick: <T>(items: readonly T[]): T => items[Math.floor(next() * items.length)],
    /** Earlier items more often (weights n, n-1, ..., 1): group sizes differ, so no ties. */
    skewed: <T>(items: readonly T[]): T => {
      const n = items.length;
      const total = (n * (n + 1)) / 2;
      let r = next() * total;
      for (let i = 0; i < n; i++) {
        r -= n - i;
        if (r < 0) return items[i];
      }
      return items[n - 1];
    },
    shuffle: <T>(items: readonly T[]): T[] => {
      const out = [...items];
      for (let i = out.length - 1; i > 0; i--) {
        const j = Math.floor(next() * (i + 1));
        [out[i], out[j]] = [out[j], out[i]];
      }
      return out;
    },
  };
}
type Rng = ReturnType<typeof makeRng>;

// ─── dates (UTC) ───

const DAY_MS = 86_400_000;
const dateMs = (iso: string) => {
  const [y, m, d] = iso.split('-').map(Number);
  return Date.UTC(y, m - 1, d);
};
const toIso = (ms: number) => new Date(ms).toISOString().slice(0, 10);
const addDays = (iso: string, days: number) => toIso(dateMs(iso) + days * DAY_MS);
const randomDate = (rng: Rng, from: string, to: string) => toIso(dateMs(from) + rng.int(0, Math.round((dateMs(to) - dateMs(from)) / DAY_MS)) * DAY_MS);
/** Archive copies hold older data: their dates move back three years. */
const ARCHIVE_SHIFT_DAYS = -1096;

// ─── column parsing ───

type Gen = 'pk' | 'fk' | 'fkafter' | 'list' | 'pick' | 'name' | 'code' | 'int' | 'money' | 'rate' | 'date' | 'after' | 'bool' | 'year' | 'datekey' | 'dimdate';

export interface Column {
  name: string;
  gen: Gen;
  sqlType: string;
  /** Values of `list` and `pick` columns. */
  values?: string[];
  nums?: number[];
  /** Parent table of a foreign key (also kept, undeclared, on copies). */
  parent?: string;
  /** Column a relative date follows. */
  base?: string;
  /** False on copies: the value looks like a key but nothing is declared. */
  declared: boolean;
}

export interface Table {
  spec: TableSpec;
  name: string;
  columns: Column[];
  primaryKey: string[];
  rows: number;
  isCopy: boolean;
}

const DIM_DATE_COLUMNS: Column[] = [
  { name: 'date_key', gen: 'datekey', sqlType: 'DATE', declared: true },
  { name: 'calendar_year', gen: 'dimdate', sqlType: 'INTEGER', declared: true },
  { name: 'calendar_quarter', gen: 'dimdate', sqlType: 'INTEGER', declared: true },
  { name: 'month_number', gen: 'dimdate', sqlType: 'INTEGER', declared: true },
  { name: 'month_name', gen: 'dimdate', sqlType: 'VARCHAR', declared: true },
  { name: 'day_of_week', gen: 'dimdate', sqlType: 'VARCHAR', declared: true },
  { name: 'is_weekend', gen: 'dimdate', sqlType: 'BOOLEAN', declared: true },
];
const DIM_DATE_ATTRS = ['calendar_year', 'calendar_quarter', 'month_name', 'day_of_week'];
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

function parseColumn(text: string, specByName: Map<string, TableSpec>, table: string): Column {
  const m = /^(\w+)\s+(\w+)\s*(.*)$/.exec(text.trim());
  if (!m) throw new Error(`${table}: cannot parse column "${text}"`);
  const [, name, gen, rest] = m;
  const nums = rest ? rest.split(/\s+/).map(Number) : [];
  const col = (sqlType: string, extra: Partial<Column> = {}): Column => ({ name, gen: gen as Gen, sqlType, declared: true, ...extra });
  switch (gen) {
    case 'pk':
      return col('INTEGER');
    case 'fk': {
      if (!specByName.has(rest)) throw new Error(`${table}.${name}: unknown parent ${rest}`);
      return col(rest === 'dim_date' ? 'DATE' : 'INTEGER', { parent: rest });
    }
    case 'fkafter': {
      const [base, min, max] = rest.split(/\s+/);
      return col('DATE', { parent: 'dim_date', base, nums: [Number(min), Number(max)] });
    }
    case 'after': {
      const [base, min, max] = rest.split(/\s+/);
      return col('DATE', { base, nums: [Number(min), Number(max)] });
    }
    case 'list':
    case 'pick':
      return col('VARCHAR', { values: rest.split('|').map((v) => v.trim()) });
    case 'name':
    case 'code':
      return col('VARCHAR', { values: [rest] });
    case 'int':
    case 'year':
      return col('INTEGER', { nums });
    case 'money':
      return col('NUMERIC(12, 2)', { nums });
    case 'rate':
      return col('NUMERIC(12, 4)', { nums });
    case 'date':
      return col('DATE', { values: rest.split(/\s+/) });
    case 'bool':
      return col('BOOLEAN', { nums });
    default:
      throw new Error(`${table}.${name}: unknown generator ${gen}`);
  }
}

/** Resolve the specification: columns, keys, row counts, copies. */
export function resolveTables(): Table[] {
  const specByName = new Map(TABLES.map((t) => [t.name, t]));
  if (specByName.size !== TABLES.length) throw new Error('Duplicate table name in the scale pack specification');
  const resolved = new Map<string, Table>();
  const resolve = (spec: TableSpec): Table => {
    const done = resolved.get(spec.name);
    if (done) return done;
    let columns: Column[];
    let isCopy = false;
    if (spec.name === 'dim_date') {
      columns = DIM_DATE_COLUMNS;
    } else if (spec.copyOf) {
      const source = resolve(specByName.get(spec.copyOf)!);
      columns = source.columns.map((c) => ({ ...c, declared: false }));
      isCopy = true;
    } else {
      columns = (spec.cols ?? []).map((c) => parseColumn(c, specByName, spec.name));
    }
    const primaryKey =
      spec.name === 'dim_date'
        ? ['date_key']
        : spec.kind === 'bridge'
          ? columns.filter((c) => c.gen === 'fk').slice(0, 2).map((c) => c.name)
          : columns.filter((c) => c.gen === 'pk').map((c) => c.name);
    if (primaryKey.length === 0) throw new Error(`${spec.name}: no primary key`);
    const listLength = columns.find((c) => c.gen === 'list')?.values?.length;
    const rows =
      spec.name === 'dim_date' ? Math.round((dateMs(DATE_TO) - dateMs(DATE_FROM)) / DAY_MS) + 1 : spec.rows ?? listLength ?? 0;
    if (rows <= 0) throw new Error(`${spec.name}: no row count`);
    for (const c of columns) {
      if (c.gen === 'list' && c.values!.length !== rows) throw new Error(`${spec.name}.${c.name}: list length must equal the row count`);
    }
    const table: Table = { spec, name: spec.name, columns, primaryKey, rows, isCopy };
    resolved.set(spec.name, table);
    return table;
  };
  const tables = TABLES.map(resolve);
  // Load order: parents before children (declared keys), stable in spec order.
  const byName = new Map(tables.map((t) => [t.name, t]));
  const ordered: Table[] = [];
  const state = new Map<string, 'visiting' | 'done'>();
  const visit = (t: Table) => {
    if (state.get(t.name) === 'done') return;
    if (state.get(t.name) === 'visiting') throw new Error(`Foreign-key cycle at ${t.name}`);
    state.set(t.name, 'visiting');
    for (const c of t.columns) if (c.parent && c.parent !== t.name) visit(byName.get(c.parent)!);
    state.set(t.name, 'done');
    ordered.push(t);
  };
  tables.forEach(visit);
  return ordered;
}

// ─── data ───

function pad(i: number): string {
  return String(i).padStart(4, '0');
}

function buildDimDate(): PackTableData {
  const rows: Cell[][] = [];
  for (let ms = dateMs(DATE_FROM); ms <= dateMs(DATE_TO); ms += DAY_MS) {
    const d = new Date(ms);
    const month = d.getUTCMonth();
    const weekday = d.getUTCDay();
    rows.push([toIso(ms), d.getUTCFullYear(), Math.floor(month / 3) + 1, month + 1, MONTHS[month], WEEKDAYS[weekday], weekday === 0 || weekday === 6]);
  }
  return { name: 'dim_date', columns: DIM_DATE_COLUMNS.map((c) => c.name), rows };
}

function buildData(tables: Table[], rng: Rng): Record<string, PackTableData> {
  const data: Record<string, PackTableData> = {};
  const rowsOf = new Map(tables.map((t) => [t.name, t.rows]));
  for (const t of tables) {
    if (t.name === 'dim_date') {
      data[t.name] = buildDimDate();
      continue;
    }
    const shift = t.isCopy ? ARCHIVE_SHIFT_DAYS : 0;
    const colIndex = new Map(t.columns.map((c, i) => [c.name, i]));
    const value = (c: Column, i: number, row: Cell[]): Cell => {
      const [a, b] = c.nums ?? [];
      switch (c.gen) {
        case 'pk':
          return i + 1;
        case 'fk':
          return c.parent === 'dim_date' ? addDays(randomDate(rng, DATE_FROM, DATE_TO), shift) : rng.int(1, rowsOf.get(c.parent!)!);
        case 'fkafter':
        case 'after': {
          const base = row[colIndex.get(c.base!)!] as string;
          let d = addDays(base, rng.int(a, b));
          if (c.gen === 'fkafter' && d > addDays(DATE_TO, shift)) d = addDays(DATE_TO, shift);
          return d;
        }
        case 'list':
          return c.values![i];
        case 'pick':
          return rng.skewed(c.values!);
        case 'name':
          return `${c.values![0]} ${pad(i + 1)}`;
        case 'code':
          return `${c.values![0]}-${pad(i + 1)}`;
        case 'int':
        case 'year':
          return rng.int(a, b);
        case 'money':
          return Math.round((a + rng.next() * (b - a)) * 100) / 100;
        case 'rate':
          return Math.round((a + rng.next() * (b - a)) * 10000) / 10000;
        case 'date':
          return addDays(randomDate(rng, c.values![0], c.values![1]), shift);
        case 'bool':
          return rng.next() < a;
        default:
          throw new Error(`${t.name}.${c.name}: no data generator for ${c.gen}`);
      }
    };
    const rows: Cell[][] = [];
    const seen = new Set<string>();
    const keyIdx = t.primaryKey.map((k) => colIndex.get(k)!);
    let attempts = 0;
    while (rows.length < t.rows) {
      if (++attempts > t.rows * 50) throw new Error(`${t.name}: cannot draw ${t.rows} distinct keys`);
      const i = rows.length;
      const row: Cell[] = [];
      for (const c of t.columns) row.push(value(c, i, row));
      if (t.spec.kind === 'bridge') {
        const key = keyIdx.map((k) => row[k]).join('|');
        if (seen.has(key)) continue;
        seen.add(key);
      }
      rows.push(row);
    }
    data[t.name] = { name: t.name, columns: t.columns.map((c) => c.name), rows };
  }
  return data;
}

// ─── DDL ───

function buildSchemaSql(tables: Table[]): string {
  const pkOf = new Map(tables.map((t) => [t.name, t.primaryKey[0]]));
  const lines = [
    '-- Knecta scale pack warehouse (BM.22): generated by packs/knecta-scale/generator.ts. Do not edit.',
    `-- ${tables.length} tables over sales, finance, supply and people, plus conformed dimensions and`,
    '-- operational tables. Plain ANSI types, so the same DDL loads into PostgreSQL and DuckDB.',
    '',
    `DROP SCHEMA IF EXISTS ${SCALE_SCHEMA} CASCADE;`,
    `CREATE SCHEMA ${SCALE_SCHEMA};`,
    '',
  ];
  for (const t of tables) {
    const single = t.primaryKey.length === 1;
    const defs = t.columns.map((c) => {
      let def = `  ${c.name} ${c.sqlType}`;
      if (single && c.name === t.primaryKey[0]) def += ' PRIMARY KEY';
      else def += ' NOT NULL';
      if (c.parent && c.declared) def += ` REFERENCES ${SCALE_SCHEMA}.${c.parent} (${pkOf.get(c.parent)})`;
      return def;
    });
    if (!single) defs.push(`  PRIMARY KEY (${t.primaryKey.join(', ')})`);
    lines.push(`CREATE TABLE ${SCALE_SCHEMA}.${t.name} (`, defs.join(',\n'), ');', '');
  }
  return lines.join('\n');
}

// ─── words ───

export function singular(noun: string): string {
  const words = noun.split(' ');
  const last = words[words.length - 1];
  let s = last;
  if (/ies$/.test(last)) s = last.replace(/ies$/, 'y');
  else if (/(ss|ch|sh|x)es$/.test(last)) s = last.replace(/es$/, '');
  else if (/s$/.test(last) && !/ss$/.test(last)) s = last.replace(/s$/, '');
  words[words.length - 1] = s;
  return words.join(' ');
}

const label = (column: string) => column.replace(/_id$/, '').replace(/_/g, ' ');

/** Join two phrases, dropping a repeated word at the seam ("product family" + "family name"). */
function merge(a: string, b: string): string {
  const aw = a.split(' ');
  const bw = b.split(' ');
  if (aw[aw.length - 1].toLowerCase() === bw[0].toLowerCase()) return [...aw, ...bw.slice(1)].join(' ');
  if (b.toLowerCase().startsWith(a.toLowerCase())) return b;
  return `${a} ${b}`;
}

// ─── gold semantic model ───

const DATA_TYPE: Record<string, string> = {
  INTEGER: 'integer',
  VARCHAR: 'character varying',
  DATE: 'date',
  BOOLEAN: 'boolean',
  'NUMERIC(12, 2)': 'numeric',
  'NUMERIC(12, 4)': 'numeric',
};

function fieldDescription(t: Table, c: Column): string {
  const one = singular(t.spec.noun);
  if (t.name === 'dim_date') {
    const d: Record<string, string> = {
      date_key: 'The calendar date (primary key).',
      calendar_year: 'Calendar year, e.g. 2024.',
      calendar_quarter: 'Calendar quarter, 1 to 4.',
      month_number: 'Month number, 1 to 12.',
      month_name: 'Month name, e.g. January.',
      day_of_week: 'Weekday name, e.g. Monday.',
      is_weekend: 'True on Saturday and Sunday.',
    };
    return d[c.name];
  }
  if (t.primaryKey.includes(c.name) && c.gen === 'pk') return `Identifier of the ${one}.`;
  if (c.parent) {
    const what = c.parent === 'dim_date' ? 'date' : singular(TABLES.find((s) => s.name === c.parent)!.noun);
    const ref = c.declared ? ` (references ${c.parent})` : ' (copied value; no declared link)';
    return `${label(c.name)[0].toUpperCase()}${label(c.name).slice(1)} of the ${one}: the ${what}${ref}.`;
  }
  switch (c.gen) {
    case 'list':
    case 'pick':
      return `${label(c.name)} of the ${one}: one of ${c.values!.join(', ')}.`;
    case 'name':
      return `Name of the ${one}.`;
    case 'code':
      return `Unique code of the ${one}.`;
    case 'money':
      return `${label(c.name)} of the ${one} (amount, two decimals).`;
    case 'rate':
      return `${label(c.name)} of the ${one} (four decimals).`;
    case 'bool':
      return `True when the ${one} is ${label(c.name).replace(/^is /, '')}.`;
    case 'year':
      return `${label(c.name)} of the ${one} (a calendar year).`;
    default:
      return `${label(c.name)} of the ${one}.`;
  }
}

function buildModel(tables: Table[], metrics: MetricSpec[]): OSISemanticModel {
  const pkOf = new Map(tables.map((t) => [t.name, t.primaryKey[0]]));
  const datasets: OSIDataset[] = tables.map((t) => ({
    name: t.name,
    source: `${SCALE_SCHEMA}.${t.name}`,
    label: t.spec.noun,
    description: t.spec.description,
    primary_key: t.primaryKey,
    fields: t.columns.map(
      (c): OSIField => ({
        name: c.name,
        label: label(c.name),
        description: fieldDescription(t, c),
        expression: { dialects: [{ dialect: 'ANSI_SQL', expression: c.name }] },
        ...(c.sqlType === 'DATE' ? { dimension: { is_time: true } } : {}),
        ai_context: { data_type: DATA_TYPE[c.sqlType], synonyms: [] },
      }),
    ),
    ai_context: { synonyms: t.spec.synonyms ?? [], domain: t.spec.domain, ...(t.isCopy ? { instructions: 'Near-duplicate copy with no relationships. Use it only when the question names it.' } : {}) },
  }));
  const relationships: OSIRelationship[] = [];
  for (const t of tables) {
    for (const c of t.columns) {
      if (!c.parent || !c.declared) continue;
      const siblings = t.columns.filter((x) => x.parent === c.parent && x.declared);
      relationships.push({
        name: `${t.name}_${c.name.replace(/_id$/, '')}`,
        from: t.name,
        to: c.parent,
        from_columns: [c.name],
        to_columns: [pkOf.get(c.parent)!],
        ...(siblings.length > 1
          ? {
              ai_context: `Role-playing: ${t.name} has ${siblings.length} relationships to ${c.parent} (${siblings.map((s) => s.name).join(', ')}); this one is the ${label(c.name)}.`,
            }
          : {}),
      });
    }
  }
  const osiMetrics: OSIMetric[] = metrics.map((m) => ({
    name: m.name,
    expression: { dialects: [{ dialect: 'ANSI_SQL', expression: m.expression }] },
    description: m.description,
    ai_context: {
      synonyms: m.synonyms,
      ...(m.joins.length > 0 ? { instructions: `Computed on ${m.base} joined to ${m.joins.map(([t, c]) => `${t}.${c}`).join(', ')}.` } : {}),
    },
  }));
  return {
    semantic_model: [
      {
        name: 'knecta_benchmark_scale',
        description:
          'Invented enterprise warehouse used to benchmark retrieval and join resolution at scale: sales, finance, supply chain and people, with conformed geography and calendar dimensions, archives, staging copies and operational logs.',
        ai_context: {
          instructions:
            'Tables named *_archive, stg_* or *_legacy, and vendors, employee_directory and fx_rate_snapshots, are copies with no relationships; use the current tables unless the question names the copy.',
          synonyms: ['enterprise', 'company warehouse'],
        },
        datasets,
        relationships,
        metrics: osiMetrics,
      },
    ],
  };
}

// ─── question templates ───

interface Hop {
  from: string;
  column: string;
  to: string;
  role: boolean;
}

interface Candidate {
  domain: BusinessDomain;
  category: Category;
  question: string;
  sql: string;
  tolerance?: number;
  /** Variety key: two questions with the same key are near repeats. */
  key: string;
  valuePhrase?: Omit<BenchmarkValuePhrase, 'id'>;
}

const QUOTAS: Array<[Category, number]> = [
  ['single_table', 8],
  ['join_2', 6],
  ['join_3_4', 6],
  ['join_5', 3],
  ['bridge', 3],
  ['ambiguous_join', 4],
  ['metric', 4],
  ['filter_literal', 3],
  ['time', 2],
  ['cannot_answer', 4],
];

const PREFIX: Record<BusinessDomain, string> = { sales: 'sa', finance: 'fi', supply: 'su', people: 'pe' };

class QuestionBuilder {
  private readonly byName: Map<string, Table>;

  constructor(
    private readonly tables: Table[],
    private readonly rng: Rng,
  ) {
    this.byName = new Map(tables.map((t) => [t.name, t]));
  }

  private t(name: string): Table {
    return this.byName.get(name)!;
  }

  private ref(table: string): string {
    return `${SCALE_SCHEMA}.${table} ${table}`;
  }

  private pk(table: string): string {
    return this.t(table).primaryKey[0];
  }

  /** Declared foreign keys of a table, with their role flag. */
  private hops(from: string): Hop[] {
    const t = this.t(from);
    if (t.isCopy) return [];
    const fks = t.columns.filter((c) => c.parent && c.declared && c.parent !== from);
    return fks.map((c) => ({ from, column: c.name, to: c.parent!, role: fks.filter((x) => x.parent === c.parent).length > 1 }));
  }

  /** Every simple path from `start`, up to `maxDepth` hops, not walking past dim_date. */
  private paths(start: string, maxDepth: number, first?: Hop): Hop[][] {
    const out: Hop[][] = [];
    const walk = (path: Hop[], visited: Set<string>) => {
      if (path.length > 0) out.push(path);
      if (path.length >= maxDepth) return;
      const at = path.length === 0 ? start : path[path.length - 1].to;
      if (at === 'dim_date') return;
      const next = path.length === 0 && first ? [first] : this.hops(at);
      for (const h of next) {
        if (visited.has(h.to)) continue;
        walk([...path, h], new Set([...visited, h.to]));
      }
    };
    walk([], new Set([start]));
    return out;
  }

  /**
   * A path is unambiguous when it is the only path to its endpoint, or when
   * every other path differs only by taking a sibling role of its single
   * role hop (the question then names the role).
   */
  private unambiguous(path: Hop[], all: Hop[][]): boolean {
    const end = path[path.length - 1].to;
    const same = all.filter((p) => p[p.length - 1].to === end && p !== path);
    const roles = path.filter((h) => h.role);
    if (roles.length > 1) return false;
    if (roles.length === 0) return same.length === 0;
    const r = roles[0];
    return same.every((q) => q.some((h) => h.from === r.from && h.to === r.to && h.column !== r.column));
  }

  private attrs(table: string): string[] {
    if (table === 'dim_date') return DIM_DATE_ATTRS;
    return this.t(table).columns.filter((c) => c.gen === 'pick' || c.gen === 'list').map((c) => c.name);
  }

  private textValues(table: string, column: string): string[] {
    const t = this.t(table);
    const c = t.columns.find((x) => x.name === column)!;
    return (c.values ?? []).filter((v) => /^[A-Za-z][A-Za-z -]*$/.test(v));
  }

  private nounOf(table: string): string {
    return this.t(table).spec.noun;
  }

  /** How a question names a grouping attribute at the end of a path. */
  private group(path: Hop[], attr: string): string {
    const end = path.length > 0 ? path[path.length - 1].to : null;
    const attrLabel = end === 'dim_date' ? label(attr) : end ? merge(singular(this.nounOf(end)), label(attr)) : label(attr);
    const role = path.find((h) => h.role);
    if (!role) return end === 'dim_date' ? `${attrLabel} of the ${label(path[path.length - 1].column)}` : attrLabel;
    const last = path[path.length - 1];
    const plain = end === 'dim_date' || last === role ? label(attr) : attrLabel;
    return `${plain} of the ${label(role.column)}`;
  }

  private joins(path: Hop[]): string {
    return path.map((h) => `JOIN ${this.ref(h.to)} ON ${h.to}.${this.pk(h.to)} = ${h.from}.${h.column}`).join('\n');
  }

  private measures(table: string): string[] {
    return this.t(table).spec.measures ?? [];
  }

  /** An aggregate over the start table, with its question wording. */
  private aggregate(start: string): { select: string; ask: (tail: string) => string; tolerance?: number } {
    const measures = this.measures(start);
    const noun = this.nounOf(start);
    const r = this.rng.next();
    if (measures.length > 0 && r < 0.5) {
      const m = this.rng.pick(measures);
      return { select: `SUM(${start}.${m})`, ask: (tail) => `What is the total ${label(m)} of ${noun} ${tail}?` };
    }
    if (measures.length > 0 && r < 0.7) {
      const m = this.rng.pick(measures);
      return {
        select: `ROUND(AVG(${start}.${m}), 2)`,
        ask: (tail) => `What is the average ${label(m)} of ${noun} ${tail}, rounded to 2 decimals?`,
        tolerance: 0.01,
      };
    }
    return { select: 'COUNT(*)', ask: (tail) => `How many ${noun} are there ${tail}?` };
  }

  private domainOf(table: string): BusinessDomain | null {
    const d = this.t(table).spec.domain;
    return (BUSINESS_DOMAINS as readonly string[]).includes(d) ? (d as BusinessDomain) : null;
  }

  // ── candidates ──

  pathCandidates(): Candidate[] {
    const out: Candidate[] = [];
    for (const t of this.tables) {
      const domain = this.domainOf(t.name);
      if (!domain || t.isCopy || !['fact', 'dim'].includes(t.spec.kind)) continue;
      const all = this.paths(t.name, 6);
      for (const path of all) {
        if (path.length > 4 || !this.unambiguous(path, all)) continue;
        const end = path[path.length - 1].to;
        for (const attr of this.attrs(end)) {
          const agg = this.aggregate(t.name);
          const g = `${end}.${attr}`;
          const role = path.some((h) => h.role);
          const category: Category = role ? 'ambiguous_join' : path.length === 1 ? 'join_2' : path.length <= 3 ? 'join_3_4' : 'join_5';
          out.push({
            domain,
            category,
            question: agg.ask(`for each ${this.group(path, attr)}`),
            sql: [`SELECT ${g}, ${agg.select}`, `FROM ${this.ref(t.name)}`, this.joins(path), `GROUP BY ${g}`].join('\n'),
            tolerance: agg.tolerance,
            key: `${t.name}>${end}`,
          });
        }
      }
    }
    return out;
  }

  filterCandidates(): Candidate[] {
    const out: Candidate[] = [];
    for (const t of this.tables) {
      const domain = this.domainOf(t.name);
      if (!domain || t.isCopy || t.spec.kind !== 'fact') continue;
      // A literal on a parent table (one hop, no role)
      for (const h of this.hops(t.name)) {
        if (h.role || h.to === 'dim_date') continue;
        for (const attr of this.attrs(h.to)) {
          const values = this.textValues(h.to, attr);
          if (values.length < 2) continue;
          const v = this.rng.pick(values);
          const agg = this.aggregate(t.name);
          out.push({
            domain,
            category: 'filter_literal',
            question: agg.ask(`where the ${this.group([h], attr)} is ${v}`),
            sql: [`SELECT ${agg.select}`, `FROM ${this.ref(t.name)}`, this.joins([h]), `WHERE ${h.to}.${attr} = '${v}'`].join('\n'),
            tolerance: agg.tolerance,
            key: `${t.name}>${h.to}.${attr}`,
            valuePhrase: { question: '', phrase: v, dataset: h.to, field: attr, value: v },
          });
        }
      }
      // A literal on the table itself
      for (const attr of this.attrs(t.name)) {
        const values = this.textValues(t.name, attr);
        if (values.length < 2) continue;
        const v = this.rng.pick(values);
        out.push({
          domain,
          category: 'filter_literal',
          question: `How many ${t.spec.noun} have ${label(attr)} ${v}?`,
          sql: `SELECT COUNT(*)\nFROM ${this.ref(t.name)}\nWHERE ${t.name}.${attr} = '${v}'`,
          key: `${t.name}.${attr}`,
          valuePhrase: { question: '', phrase: v, dataset: t.name, field: attr, value: v },
        });
      }
    }
    return out;
  }

  singleTableCandidates(): Candidate[] {
    const out: Candidate[] = [];
    for (const t of this.tables) {
      const domain = this.domainOf(t.name);
      if (!domain || t.spec.kind === 'bridge') continue;
      const from = `FROM ${this.ref(t.name)}`;
      const noun = t.spec.noun;
      // One question per table where possible: the variety key is the table.
      const key = (_k: string) => `${t.isCopy ? 'copy:' : ''}${t.name}`;
      out.push({ domain, category: 'single_table', question: `How many ${noun} are there?`, sql: `SELECT COUNT(*)\n${from}`, key: key('count') });
      if (t.isCopy) continue;
      if (t.spec.kind !== 'lookup') {
        for (const attr of this.attrs(t.name)) {
          out.push({
            domain,
            category: 'single_table',
            question: `How many ${noun} are there for each ${label(attr)}?`,
            sql: `SELECT ${t.name}.${attr}, COUNT(*)\n${from}\nGROUP BY ${t.name}.${attr}`,
            key: key(attr),
          });
        }
      }
      for (const m of this.measures(t.name)) {
        out.push({ domain, category: 'single_table', question: `What is the total ${label(m)} across all ${noun}?`, sql: `SELECT SUM(${t.name}.${m})\n${from}`, key: key(m) });
      }
      for (const c of t.columns.filter((x) => x.gen === 'bool')) {
        const ask = c.name.startsWith('is_') ? `How many ${noun} are ${label(c.name).replace(/^is /, '')}?` : `How many ${noun} have ${label(c.name)} set to true?`;
        out.push({ domain, category: 'single_table', question: ask, sql: `SELECT COUNT(*)\n${from}\nWHERE ${t.name}.${c.name} = TRUE`, key: key(c.name) });
      }
    }
    return out;
  }

  timeCandidates(): Candidate[] {
    const out: Candidate[] = [];
    for (const t of this.tables) {
      const domain = this.domainOf(t.name);
      if (!domain || t.isCopy || t.spec.kind !== 'fact') continue;
      const dates = this.hops(t.name).filter((h) => h.to === 'dim_date');
      if (dates.length !== 1) continue;
      const h = dates[0];
      const q = this.aggregate(t.name);
      out.push({
        domain,
        category: 'time',
        question: q.ask(`for each calendar quarter of 2024, by ${label(h.column)}`),
        sql: [`SELECT dim_date.calendar_quarter, ${q.select}`, `FROM ${this.ref(t.name)}`, this.joins([h]), 'WHERE dim_date.calendar_year = 2024', 'GROUP BY dim_date.calendar_quarter'].join('\n'),
        tolerance: q.tolerance,
        key: `${t.name}:quarter`,
      });
      const y = this.aggregate(t.name);
      out.push({
        domain,
        category: 'time',
        question: y.ask(`with ${/^[aeiou]/.test(h.column) ? 'an' : 'a'} ${label(h.column)} in 2023`),
        sql: [`SELECT ${y.select}`, `FROM ${this.ref(t.name)}`, `WHERE ${t.name}.${h.column} >= DATE '2023-01-01' AND ${t.name}.${h.column} < DATE '2024-01-01'`].join('\n'),
        tolerance: y.tolerance,
        key: `${t.name}:year`,
      });
    }
    return out;
  }

  bridgeCandidates(): Candidate[] {
    const out: Candidate[] = [];
    for (const b of this.tables) {
      const domain = this.domainOf(b.name);
      if (!domain || b.spec.kind !== 'bridge') continue;
      const [sideA, sideC] = this.hops(b.name);
      const options = (side: Hop) =>
        this.paths(b.name, 2, side)
          .filter((p) => !p.some((h) => h.role) && p[p.length - 1].to !== 'dim_date')
          .flatMap((p) => this.attrs(p[p.length - 1].to).map((attr) => ({ path: p, attr })));
      for (const a of options(sideA)) {
        for (const c of options(sideC)) {
          const ends = [a.path, c.path].map((p) => p[p.length - 1].to);
          const tables = new Set([...a.path, ...c.path].map((h) => h.to));
          if (ends[0] === ends[1] || tables.size !== a.path.length + c.path.length) continue;
          const ga = `${ends[0]}.${a.attr}`;
          const gc = `${ends[1]}.${c.attr}`;
          const m = this.measures(b.name)[0];
          const sum = m && this.rng.next() < 0.5;
          const select = sum ? `SUM(${b.name}.${m})` : 'COUNT(*)';
          const tail = `for each combination of ${this.group(a.path, a.attr)} and ${this.group(c.path, c.attr)}`;
          out.push({
            domain,
            category: 'bridge',
            question: sum ? `What is the total ${label(m)} of ${b.spec.noun} ${tail}?` : `How many ${b.spec.noun} are there ${tail}?`,
            sql: [`SELECT ${ga}, ${gc}, ${select}`, `FROM ${this.ref(b.name)}`, this.joins(a.path), this.joins(c.path), `GROUP BY ${ga}, ${gc}`].join('\n'),
            key: `${b.name}:${ends.join('+')}`,
          });
        }
      }
    }
    return out;
  }

  metricCandidates(): Candidate[] {
    const out: Candidate[] = [];
    for (const m of METRICS) {
      const needed: Hop[] = m.joins.map(([from, column]) => this.hops(from).find((h) => h.column === column)!);
      const inQuery = new Set([m.base, ...needed.map((h) => h.to)]);
      const groups: Array<{ extra: Hop[]; table: string; attr: string; phrase: string }> = [];
      for (const table of inQuery) {
        for (const attr of this.attrs(table)) groups.push({ extra: [], table, attr, phrase: merge(singular(this.nounOf(table)), label(attr)) });
        for (const h of this.hops(table)) {
          if (h.role || h.to === 'dim_date' || inQuery.has(h.to)) continue;
          for (const attr of this.attrs(h.to)) groups.push({ extra: [h], table: h.to, attr, phrase: this.group([h], attr) });
        }
      }
      for (const g of groups) {
        const col = `${g.table}.${g.attr}`;
        out.push({
          domain: m.domain,
          category: 'metric',
          question: `What is the ${m.phrase} for each ${g.phrase}?`,
          sql: [`SELECT ${col}, ROUND(${m.expression}, 4)`, `FROM ${this.ref(m.base)}`, this.joins([...needed, ...g.extra]), `GROUP BY ${col}`].filter(Boolean).join('\n'),
          tolerance: 0.001,
          key: `${m.name}`,
        });
      }
    }
    return out;
  }

  cannotAnswerCandidates(): Candidate[] {
    const out: Candidate[] = [];
    for (const domain of BUSINESS_DOMAINS) {
      const groups = this.tables.filter((t) => t.spec.domain === domain && t.spec.kind === 'dim' && !t.isCopy).flatMap((t) => this.attrs(t.name).map((a) => merge(singular(t.spec.noun), label(a))));
      for (const concept of ABSENT_CONCEPTS[domain]) {
        out.push({ domain, category: 'cannot_answer', question: `What is the total ${concept} for each ${this.rng.pick(groups)}?`, sql: '', key: concept });
      }
    }
    return out;
  }
}

/** Take `n` candidates, preferring different variety keys, in a seeded order. */
function choose(rng: Rng, pool: Candidate[], n: number, usedQuestions: Set<string>): Candidate[] {
  const shuffled = rng.shuffle(pool).filter((c) => !usedQuestions.has(c.question));
  const picked: Candidate[] = [];
  const keys = new Set<string>();
  for (const c of shuffled) {
    if (picked.length >= n) break;
    if (keys.has(c.key)) continue;
    keys.add(c.key);
    picked.push(c);
  }
  for (const c of shuffled) {
    if (picked.length >= n) break;
    if (!picked.includes(c)) picked.push(c);
  }
  for (const c of picked) usedQuestions.add(c.question);
  return picked;
}

// ─── the whole pack ───

export interface ScalePack {
  seed: number;
  schemaName: string;
  tableOrder: string[];
  schemaSql: string;
  schemaDump: string;
  data: Record<string, PackTableData>;
  model: OSISemanticModel;
  questions: BenchmarkQuestion[];
  verifiedQueries: BenchmarkVerifiedQuery[];
  valuePhrases: BenchmarkValuePhrase[];
  /** Domain of each question (by id). */
  questionDomains: Record<string, BusinessDomain>;
  /** The pack's files as text, as a file-based pack stores them. */
  files: { schema: string; questions: string; verifiedQueries: string; valuePhrases: string; schemaDump: string };
}

const YAML_OPTIONS: yaml.DumpOptions = { lineWidth: -1, noRefs: true, sortKeys: false };

export function generateScalePack(seed: number = SCALE_SEED): ScalePack {
  const tables = resolveTables();
  const dataRng = makeRng(seed);
  const data = buildData(tables, dataRng);
  const schemaSql = buildSchemaSql(tables);
  const model = buildModel(tables, METRICS);

  // Questions use their own stream, so a data change does not reshuffle them.
  const qRng = makeRng(seed ^ 0x5eed);
  const builder = new QuestionBuilder(tables, qRng);
  const pools: Record<string, Candidate[]> = {};
  for (const c of [
    ...builder.singleTableCandidates(),
    ...builder.pathCandidates(),
    ...builder.filterCandidates(),
    ...builder.timeCandidates(),
    ...builder.bridgeCandidates(),
    ...builder.metricCandidates(),
    ...builder.cannotAnswerCandidates(),
  ]) {
    (pools[`${c.domain}:${c.category}`] ??= []).push(c);
  }

  const used = new Set<string>();
  const questions: BenchmarkQuestion[] = [];
  const questionDomains: Record<string, BusinessDomain> = {};
  const valuePhraseSources: Candidate[] = [];
  for (const domain of BUSINESS_DOMAINS) {
    for (const [category, quota] of QUOTAS) {
      const pool = pools[`${domain}:${category}`] ?? [];
      let picked: Candidate[];
      if (category === 'single_table') {
        // One near-duplicate copy per domain: retrieval must not confuse it with the current table.
        const copies = choose(qRng, pool.filter((c) => c.key.startsWith('copy:')), 1, used);
        picked = [...copies, ...choose(qRng, pool.filter((c) => !c.key.startsWith('copy:')), quota - copies.length, used)];
      } else {
        picked = choose(qRng, pool, quota, used);
      }
      picked.forEach((c, i) => {
        const id = `${PREFIX[domain]}_${category}_${String(i + 1).padStart(2, '0')}`;
        questionDomains[id] = domain;
        const base = { id, question: c.question, category };
        if (category === 'cannot_answer') {
          questions.push({ ...base, expect: 'cannot_answer' });
        } else {
          questions.push({ ...base, referenceSql: `${c.sql}\n`, ...(c.tolerance ? { tolerance: c.tolerance } : {}) });
        }
        if (c.valuePhrase) valuePhraseSources.push(c);
      });
    }
  }

  // Verified examples: siblings of the questions (unused join candidates), two per domain.
  const verifiedQueries: BenchmarkVerifiedQuery[] = [];
  for (const domain of BUSINESS_DOMAINS) {
    for (const c of choose(qRng, [...(pools[`${domain}:join_2`] ?? []), ...(pools[`${domain}:join_3_4`] ?? [])], 2, used)) {
      verifiedQueries.push({ question: c.question, sql: c.sql, notes: 'Generated sibling of the scale pack questions: same template, another grouping.' });
    }
  }

  // Value phrases: the literals of the chosen filter questions, then more from unused filter candidates.
  const extra = BUSINESS_DOMAINS.flatMap((d) => choose(qRng, (pools[`${d}:filter_literal`] ?? []).filter((c) => c.valuePhrase), 2, used));
  const valuePhrases: BenchmarkValuePhrase[] = [];
  const seenValues = new Set<string>();
  for (const c of [...valuePhraseSources, ...extra]) {
    const p = c.valuePhrase!;
    const k = `${p.dataset}.${p.field}=${p.value}`;
    if (seenValues.has(k)) continue;
    seenValues.add(k);
    valuePhrases.push({ id: `vp_${String(valuePhrases.length + 1).padStart(2, '0')}`, ...p, question: c.question });
  }

  const header = (what: string) =>
    `# Knecta scale pack: ${what}. Generated by packs/knecta-scale/generator.ts (seed ${seed}); do not edit.\n`;
  const files = {
    schema: schemaSql,
    schemaDump: buildSchemaDump(schemaSql),
    questions: header('benchmark questions') + yaml.dump({ questions }, YAML_OPTIONS),
    verifiedQueries: header('verified examples') + yaml.dump({ verifiedQueries }, YAML_OPTIONS),
    valuePhrases: header('labelled value phrases') + yaml.dump({ valuePhrases }, YAML_OPTIONS),
  };

  return {
    seed,
    schemaName: SCALE_SCHEMA,
    tableOrder: tables.map((t) => t.name),
    schemaSql,
    schemaDump: files.schemaDump,
    data,
    model,
    questions,
    verifiedQueries,
    valuePhrases,
    questionDomains,
    files,
  };
}

/** Domain of every table (for tests and docs). */
export function tableDomains(): Record<string, TableSpec['domain']> {
  return Object.fromEntries(TABLES.map((t) => [t.name, t.domain]));
}
