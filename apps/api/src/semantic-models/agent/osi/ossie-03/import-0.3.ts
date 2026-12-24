/**
 * Ossie 0.3.0.dev0 → Ossie 0.1.1 (stored) adapter (OS3.5, #768): the inverse
 * of `export-0.3.ts`, whose header has the mapping table.
 *
 * Pure: no I/O, the input is never mutated. The input has passed the pinned
 * 0.3 schema. What 0.1.1 has no place for is left out, never guessed, with a
 * finding; what cannot be left out without changing the meaning of an element
 * is a problem, which blocks the import.
 *
 * Findings and problems name elements, dialects, vendors and types; never an
 * expression or a description.
 */
import { metricKey, metricLabel, type ElementKind } from '../../../elements/element-document';
import { sourceFromNames } from '../../../sources/dataset-source';
import { KNECTA_EXTENSION_KEY, KNECTA_EXTENSION_VENDOR, readKnectaExtension, setKnectaValues } from '../knecta-extensions';
import { OSSIE_SPEC_VERSION } from '../ossie-schema-validator';
import { TEMPORAL_DATATYPES, toOssie03Datatype, type Ossie03Datatype } from './datatype';
import { IS_TIME_IMPLICIT, KNECTA_03_VENDOR, toOssie03Cardinality } from './export-0.3';

export type Ossie03ImportFindingCode =
  /** A dialect 0.1.1 has no name for; that entry of the expression is left out. */
  | 'dialect_dropped'
  /** `sql` and another ANSI_SQL entry: `sql` is kept, the entry is left out. */
  | 'ansi_sql_dialect_dropped'
  /** An extension of a vendor 0.1.1 has no name for; left out. */
  | 'vendor_extension_dropped'
  /** Another label beside `display_name`; `display_name` is kept. */
  | 'label_dropped'
  /** `Opaque` names no type and Knecta's entry has none; the field gets no type. */
  | 'datatype_opaque'
  /** The `datatype` of a metric; left out. */
  | 'metric_datatype_dropped'
  /** Knecta's entry has another value than the portable property (named in `detail`); Knecta's is kept. */
  | 'extension_value_kept'
  /** A metric of a dataset; left out. */
  | 'dataset_metric_dropped'
  /** A model metric that evaluates another metric with `AGG(...)`; left out. */
  | 'metric_agg_dropped'
  /** Extended metadata with no place in 0.1.1; left out. */
  | 'hidden_dropped'
  | 'group_labels_dropped'
  | 'desired_direction_dropped'
  | 'default_time_granularity_dropped'
  /** Not lossy: a temporal field that leaves `is_time` unset is a time dimension in 0.3, and says so in 0.1.1. */
  | 'is_time_made_explicit';

export type Ossie03ImportProblemCode = 'EXPRESSION_NOT_REPRESENTABLE' | 'SOURCE_IDENTIFIER_TOO_LONG';

export interface Ossie03ImportFinding {
  /** JSON Pointer into the 0.3 document. */
  pointer: string;
  code: Ossie03ImportFindingCode;
  /** True when something of the document is left out. */
  lossy: boolean;
  /** Null for the model itself. */
  element: { kind: ElementKind; key: string } | null;
  /** The name of a dialect, vendor, type or property; never a value or an expression. */
  detail?: string;
}

export interface Ossie03ImportProblem {
  /** JSON Pointer into the 0.3 document. */
  pointer: string;
  code: Ossie03ImportProblemCode;
  message: string;
  element: { kind: ElementKind; key: string };
}

export interface Ossie03ImportResult {
  /** The 0.1.1 document. Not to be stored while there are `problems`. */
  document: Record<string, unknown>;
  findings: Ossie03ImportFinding[];
  problems: Ossie03ImportProblem[];
  /** Position in the 0.3 document of each model metric of `document`. */
  metricIndexes: number[];
}

type Obj = Record<string, any>;
type Element = Ossie03ImportFinding['element'];

const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
const objects = (v: unknown): Obj[] => (Array.isArray(v) ? v.filter(isObj) : []);

/** The names the 0.1.1 schema allows. */
const VENDORS = new Set(['COMMON', 'SNOWFLAKE', 'SALESFORCE', 'DBT', 'DATABRICKS', 'GOODDATA']);
const DIALECTS = new Set(['ANSI_SQL', 'SNOWFLAKE', 'MDX', 'TABLEAU', 'DATABRICKS', 'MAQL']);

/** A warehouse type name for each portable type; `toOssie03Datatype` maps each back. */
export const DATA_TYPE_OF: Record<Exclude<Ossie03Datatype, 'Opaque'>, string> = {
  String: 'varchar',
  Integer: 'integer',
  Decimal: 'decimal',
  Float: 'double precision',
  Boolean: 'boolean',
  Date: 'date',
  Time: 'time',
  DateTime: 'timestamp',
  DateTimeTz: 'timestamp with time zone',
};

const CARDINALITY_OF: Record<string, string> = { ManyToOne: 'many_to_one', OneToOne: 'one_to_one', OneToMany: 'one_to_many' };

/** Whether SQL calls `AGG(...)`, outside literals, quoted names and comments. */
function callsAgg(sql: unknown): boolean {
  if (typeof sql !== 'string') return false;
  const bare = sql.replace(/'(?:[^']|'')*'|"(?:[^"]|"")*"|`[^`]*`|--[^\n]*|\/\*[\s\S]*?\*\//g, ' ? ');
  return /(?<![\w$.])AGG\s*\(/i.test(bare);
}

/** The given properties of an element, those it has. */
function pick(from: Obj, keys: readonly string[]): Obj {
  return Object.fromEntries(keys.filter((k) => from[k] !== undefined).map((k) => [k, structuredClone(from[k])]));
}

class Importer {
  readonly findings: Ossie03ImportFinding[] = [];
  readonly problems: Ossie03ImportProblem[] = [];
  readonly metricIndexes: number[] = [];

  private add(pointer: string, code: Ossie03ImportFindingCode, element: Element, detail?: string, lossy = true): void {
    this.findings.push({ pointer, code, lossy, element, ...(detail !== undefined ? { detail } : {}) });
  }

  /** The extensions of an element, in `out`; Knecta's entry under its stored vendor and key. */
  private extensions(from: Obj, out: Obj, at: string, element: Element): void {
    const list: Obj[] = [];
    objects(from.nonportable_extensions).forEach((e, i) => {
      if (e.vendor_name === KNECTA_03_VENDOR) {
        list.push({ vendor_name: KNECTA_EXTENSION_VENDOR, data: JSON.stringify({ [KNECTA_EXTENSION_KEY]: e.data }) });
      } else if (VENDORS.has(e.vendor_name)) {
        list.push({ vendor_name: e.vendor_name, data: JSON.stringify(e.data) });
      } else {
        this.add(`${at}/nonportable_extensions/${i}`, 'vendor_extension_dropped', element, e.vendor_name);
      }
    });
    if (list.length > 0) out.custom_extensions = list;
  }

  private expression(expr: unknown, at: string, element: NonNullable<Element>): Obj {
    const { sql, nonportable_dialects: others } = isObj(expr) ? expr : ({} as Obj);
    const dialects: Obj[] = typeof sql === 'string' ? [{ dialect: 'ANSI_SQL', expression: sql }] : [];
    objects(others).forEach((d, i) => {
      const here = `${at}/expression/nonportable_dialects/${i}`;
      if (!DIALECTS.has(d.dialect)) this.add(here, 'dialect_dropped', element, d.dialect);
      else if (d.dialect === 'ANSI_SQL' && typeof sql === 'string') this.add(here, 'ansi_sql_dialect_dropped', element);
      else dialects.push({ dialect: d.dialect, expression: d.expression });
    });
    if (dialects.length === 0) {
      this.problems.push({
        pointer: `${at}/expression`,
        code: 'EXPRESSION_NOT_REPRESENTABLE',
        message: `The expression has no "sql" and no dialect Ossie ${OSSIE_SPEC_VERSION} knows (${[...DIALECTS].join(', ')})`,
        element,
      });
    }
    return { dialects };
  }

  private extendedMetadata(from: Obj, at: string, element: Element): void {
    for (const key of ['hidden', 'group_labels', 'desired_direction', 'default_time_granularity'] as const) {
      if (from.extended_metadata?.[key] !== undefined) this.add(`${at}/extended_metadata/${key}`, `${key}_dropped`, element);
    }
  }

  private field(from: Obj, dataset: string, at: string): Obj {
    const element = { kind: 'field' as const, key: `${dataset}.${from.name}` };
    const label = from.display_name ?? from.label;
    if (from.label !== undefined && from.label !== label) this.add(`${at}/label`, 'label_dropped', element);
    const out: Obj = {
      name: from.name,
      expression: this.expression(from.expression, at, element),
      ...pick(from, ['dimension']),
      ...(label !== undefined ? { label } : {}),
      ...pick(from, ['description', 'ai_context']),
    };
    this.extensions(from, out, at, element);
    this.extendedMetadata(from, at, element);

    const ext = readKnectaExtension(out);
    const values: Obj = {};
    const { datatype } = from;
    if (datatype !== undefined) {
      if (ext.data_type) {
        // A type the exporter does not recognise has no `datatype`, so one that is there was added
        if (toOssie03Datatype(ext.data_type) !== datatype) this.add(`${at}/datatype`, 'extension_value_kept', element, 'datatype');
      } else if (datatype === 'Opaque') this.add(`${at}/datatype`, 'datatype_opaque', element);
      else values.data_type = DATA_TYPE_OF[datatype as keyof typeof DATA_TYPE_OF];
    }
    const aggregation = from.extended_metadata?.default_aggregation;
    if (aggregation !== undefined) {
      if (ext.default_aggregation === undefined || ext.default_aggregation === null) values.default_aggregation = aggregation;
      else if (String(ext.default_aggregation).toLowerCase() !== aggregation) {
        this.add(`${at}/extended_metadata/default_aggregation`, 'extension_value_kept', element, 'default_aggregation');
      }
    }
    // The marker always goes; `is_time: false` beside it is the exporter's, anything else was edited since
    const implicit = IS_TIME_IMPLICIT in ext;
    if (implicit) values[IS_TIME_IMPLICIT] = undefined;
    if (implicit && out.dimension?.is_time === false) {
      delete out.dimension;
    } else if (out.dimension?.is_time === undefined && TEMPORAL_DATATYPES.has(datatype)) {
      out.dimension = { is_time: true };
      this.add(at, 'is_time_made_explicit', element, undefined, false);
    }
    if (Object.keys(values).length > 0) setKnectaValues(out, values);
    return out;
  }

  private dataset(from: Obj, at: string): Obj {
    const element = { kind: 'dataset' as const, key: String(from.name) };
    let source: unknown = from.source;
    if (isObj(source)) {
      const names = Array.isArray(source.identifier) ? source.identifier : [];
      source = sourceFromNames(names);
      if (source === null) {
        this.problems.push({
          pointer: `${at}/source/identifier`,
          code: 'SOURCE_IDENTIFIER_TOO_LONG',
          message: `A table is named by at most three parts (database, schema, table); this one has ${names.length}`,
          element,
        });
        source = '';
      }
    }
    const out: Obj = { name: from.name, source, ...pick(from, ['primary_key', 'unique_keys', 'description', 'ai_context']) };
    if (Array.isArray(from.fields)) out.fields = objects(from.fields).map((f, i) => this.field(f, from.name, `${at}/fields/${i}`));
    objects(from.metrics).forEach((m, i) =>
      this.add(`${at}/metrics/${i}`, 'dataset_metric_dropped', { kind: 'metric', key: metricKey(m.name, from.name) }),
    );
    this.extensions(from, out, at, element);
    return out;
  }

  private relationship(from: Obj, at: string): Obj {
    const element = { kind: 'relationship' as const, key: String(from.name) };
    const out = pick(from, ['name', 'from', 'to', 'from_columns', 'to_columns', 'ai_context']);
    this.extensions(from, out, at, element);
    if (from.cardinality !== undefined) {
      const own = readKnectaExtension(out).cardinality;
      if (own === undefined || own === null || own === '') setKnectaValues(out, { cardinality: CARDINALITY_OF[from.cardinality] });
      else if (toOssie03Cardinality(String(own)) !== from.cardinality) this.add(`${at}/cardinality`, 'extension_value_kept', element, 'cardinality');
    }
    return out;
  }

  /** Null for a metric that is left out. */
  private metric(from: Obj, at: string): Obj | null {
    const element = { kind: 'metric' as const, key: String(from.name) };
    const ansi = objects(from.expression?.nonportable_dialects).filter((d) => d.dialect === 'ANSI_SQL');
    if ([from.expression?.sql, ...ansi.map((d) => d.expression)].some(callsAgg)) {
      this.add(at, 'metric_agg_dropped', element);
      return null;
    }
    const out: Obj = { name: from.name, expression: this.expression(from.expression, at, element), ...pick(from, ['description', 'ai_context']) };
    this.extensions(from, out, at, element);
    this.extendedMetadata(from, at, element);
    if (from.datatype !== undefined) this.add(`${at}/datatype`, 'metric_datatype_dropped', element, from.datatype);
    if (typeof from.display_name === 'string' && from.display_name.trim() !== '' && metricLabel(out) !== from.display_name) {
      if (metricLabel(out) !== undefined) this.add(`${at}/display_name`, 'label_dropped', element);
      setKnectaValues(out, { label: from.display_name });
    }
    return out;
  }

  model(from: Obj): Obj {
    const out = pick(from, ['name', 'description', 'ai_context']);
    out.datasets = objects(from.datasets).map((d, i) => this.dataset(d, `/datasets/${i}`));
    if (Array.isArray(from.relationships)) out.relationships = objects(from.relationships).map((r, i) => this.relationship(r, `/relationships/${i}`));
    if (Array.isArray(from.metrics)) {
      out.metrics = objects(from.metrics).flatMap((m, i) => {
        const metric = this.metric(m, `/metrics/${i}`);
        if (metric === null) return [];
        this.metricIndexes.push(i);
        return [metric];
      });
    }
    this.extensions(from, out, '', null);
    return out;
  }
}

/** Read a schema-valid Ossie 0.3.0.dev0 document in the 0.1.1 shape Knecta stores. */
export function importFromOssie03(document: Record<string, unknown>): Ossie03ImportResult {
  const importer = new Importer();
  const model = importer.model(document);
  return {
    document: { version: OSSIE_SPEC_VERSION, semantic_model: [model] },
    findings: importer.findings,
    problems: importer.problems,
    metricIndexes: importer.metricIndexes,
  };
}

/**
 * Where a JSON Pointer into the 0.1.1 document of an import points in the 0.3
 * document it came from: the nearest place both have.
 */
export function toOssie03Pointer(pointer: string, { metricIndexes }: Pick<Ossie03ImportResult, 'metricIndexes'>): string {
  if (!pointer.startsWith('/semantic_model')) return pointer;
  return pointer
    .replace(/^\/semantic_model(\/0)?/, '')
    .replace(/^\/metrics\/(\d+)/, (_all, i: string) => `/metrics/${metricIndexes[Number(i)] ?? i}`)
    .replace(/^((?:\/(?:datasets|fields|relationships|metrics)\/\d+)*)\/custom_extensions(\/.*)?$/, '$1/nonportable_extensions')
    .replace(/^((?:\/(?:datasets|fields|metrics)\/\d+)+)\/expression\/.*$/, '$1/expression');
}
