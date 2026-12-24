/**
 * Ossie 0.1.1 (stored) → Ossie 0.3.0.dev0 (export) adapter (SMQ.17, #325).
 *
 * Pure: no I/O, the input is never mutated. Knecta keeps storing 0.1.1; this
 * function only produces the 0.3 shape for export and for the conformance
 * check in CI. Every mapping that cannot carry the information portably is
 * recorded as a finding with a reason code, so nothing is lost silently.
 *
 * | 0.1.1                                   | 0.3                                                     |
 * |-----------------------------------------|---------------------------------------------------------|
 * | `semantic_model[0]` wrapper             | flat root with `version: "0.3.0.dev0"`                  |
 * | `custom_extensions` (data JSON string)  | `nonportable_extensions` (data object); Knecta's entry  |
 * |                                         | under `vendor_name: "KNECTA"`                           |
 * | `dialects[ANSI_SQL]`                    | `expression.sql` when it is portable Ossie SQL, else    |
 * |                                         | `nonportable_dialects` (finding `expression_not_portable`) |
 * | other dialects                          | `nonportable_dialects`, unchanged                       |
 * | Knecta `data_type`                      | `datatype` enum (`./datatype.ts`)                       |
 * | Knecta relationship `cardinality`       | `cardinality` (ManyToOne, OneToOne, OneToMany)          |
 * | field `label`                           | `display_name`                                          |
 * | metric label (Knecta `label`)           | `display_name`; not repeated in Knecta's entry          |
 * | Knecta field `default_aggregation`      | `extended_metadata.default_aggregation`                 |
 *
 * Findings name element keys, reason codes, function names and type names;
 * never an expression, a description or a literal.
 */
import { SourceRef, datasetTable } from '../../../sources/dataset-source';
import { metricLabel } from '../../../elements/element-document';
import { KNECTA_EXTENSION_KEY, KNECTA_EXTENSION_VENDOR } from '../knecta-extensions';
import { prepareOssieDocument } from '../ossie-document';
import { TEMPORAL_DATATYPES, toOssie03Datatype } from './datatype';
import { checkPortableSql, type PortableSqlContext } from './portable-sql';
import { OSSIE_03_SPEC_VERSION } from './schema-validator';

/** `vendor_name` of Knecta's entry in 0.3 (any non-empty string is allowed there). */
export const KNECTA_03_VENDOR = 'KNECTA';

/** The 0.3 dialect name under which a non-portable ANSI_SQL expression is kept. */
export const NONPORTABLE_ANSI_DIALECT = 'ANSI_SQL';

/** Knecta's entry of a field: its `is_time: false` is the exporter's, the stored field has none. The import takes both out. */
export const IS_TIME_IMPLICIT = 'is_time_implicit';

export type Ossie03FindingCode =
  /** Only the first semantic model of the wrapper is exported. */
  | 'extra_semantic_model_dropped'
  /** The ANSI_SQL expression is not portable Ossie SQL; kept in `nonportable_dialects`. */
  | 'expression_not_portable'
  /** The expression has no ANSI_SQL entry; its other dialects are kept in `nonportable_dialects`. */
  | 'expression_no_ansi_sql'
  /** The expression has no dialect at all; the element fails the 0.3 schema. */
  | 'expression_missing'
  /** The warehouse type is outside the portable vocabulary; `datatype: Opaque`, the type stays in the Knecta extension. */
  | 'datatype_opaque'
  /** The warehouse type is not recognised; `datatype` is omitted, the type stays in the Knecta extension. */
  | 'datatype_unrecognised'
  /** A temporal field without `dimension.is_time` gets `is_time: false`, since 0.3 would otherwise default it to true. */
  | 'is_time_made_explicit'
  /** 0.3 datasets have no display name; the dataset label stays in the Knecta extension. */
  | 'dataset_label_nonportable'
  /** Many-to-many has no 0.3 cardinality; `cardinality` is omitted, the value stays in the Knecta extension. */
  | 'cardinality_not_representable'
  /** A cardinality value that is not recognised; omitted, the value stays in the Knecta extension. */
  | 'cardinality_unrecognised'
  /** A default aggregation outside the 0.3 enum; omitted, the value stays in the Knecta extension. */
  | 'default_aggregation_unrecognised'
  /** Extension data that is JSON but not an object; wrapped as `{ value }`. */
  | 'extension_data_not_object'
  /** Extension data that is not JSON; kept as `{ raw }`. */
  | 'extension_data_not_json'
  /** An empty `primary_key` or `unique_keys` (0.3 requires at least one item); omitted. */
  | 'empty_key_dropped'
  /** A property the 0.1.1 element carried that 0.3 has no place for; dropped. */
  | 'unknown_property_dropped';

export interface Ossie03ExportFinding {
  /** JSON Pointer into the normalized 0.1.1 document. */
  sourcePointer: string;
  code: Ossie03FindingCode;
  /** True when information leaves the portable part of the document or is dropped. */
  lossy: boolean;
  /** A reason code, function name, type name or element name; never a value or an expression. */
  detail?: string;
}

export interface Ossie03ExportResult {
  document: Record<string, unknown>;
  findings: Ossie03ExportFinding[];
  summary: {
    lossy: number;
    expressions: { portable: number; nonportable: number };
  };
}

export class Ossie03ExportError extends Error {}

type Obj = Record<string, unknown>;

function isObject(v: unknown): v is Obj {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function pointerToken(token: string): string {
  return token.replace(/~/g, '~0').replace(/\//g, '~1');
}

const CARDINALITY: Record<string, 'ManyToOne' | 'OneToOne' | 'OneToMany'> = {
  manytoone: 'ManyToOne',
  many_to_one: 'ManyToOne',
  onetoone: 'OneToOne',
  one_to_one: 'OneToOne',
  onetomany: 'OneToMany',
  one_to_many: 'OneToMany',
};

/** The 0.3 cardinality of a Knecta one, in whatever spelling; undefined when 0.3 has none for it. */
export function toOssie03Cardinality(value: string): (typeof CARDINALITY)[string] | undefined {
  const key = value.trim().toLowerCase().replace(/[\s-]+/g, '_');
  return CARDINALITY[key] ?? CARDINALITY[key.replace(/_/g, '')];
}

const DEFAULT_AGGREGATIONS = new Set([
  'sum', 'avg', 'min', 'max', 'count', 'count_distinct', 'median', 'stddev', 'variance', 'none',
]);

const DATASET_KEYS = new Set(['name', 'source', 'primary_key', 'unique_keys', 'description', 'ai_context', 'fields', 'custom_extensions']);
const FIELD_KEYS = new Set(['name', 'expression', 'dimension', 'label', 'description', 'ai_context', 'custom_extensions']);
const RELATIONSHIP_KEYS = new Set(['name', 'from', 'to', 'from_columns', 'to_columns', 'ai_context', 'custom_extensions']);
const METRIC_KEYS = new Set(['name', 'expression', 'description', 'ai_context', 'custom_extensions']);
const MODEL_KEYS = new Set(['name', 'description', 'ai_context', 'datasets', 'relationships', 'metrics', 'custom_extensions']);

class Exporter {
  readonly findings: Ossie03ExportFinding[] = [];
  readonly expressions = { portable: 0, nonportable: 0 };

  constructor(private readonly sources: readonly SourceRef[]) {}

  private add(sourcePointer: string, code: Ossie03FindingCode, lossy: boolean, detail?: string): void {
    this.findings.push({ sourcePointer, code, lossy, ...(detail !== undefined ? { detail } : {}) });
  }

  private dropUnknown(element: Obj, known: Set<string>, at: string): void {
    for (const key of Object.keys(element)) {
      if (!known.has(key)) this.add(`${at}/${pointerToken(key)}`, 'unknown_property_dropped', true, key);
    }
  }

  /** The Knecta extension values of an element, parsed (empty when none). */
  private knecta(element: Obj): Obj {
    const list = element.custom_extensions;
    if (!Array.isArray(list)) return {};
    for (const e of list) {
      if (!isObject(e) || typeof e.data !== 'string') continue;
      const vendor = typeof e.vendor_name === 'string' ? e.vendor_name.toUpperCase() : '';
      if (vendor !== KNECTA_EXTENSION_VENDOR && vendor !== 'KNECTA') continue;
      try {
        const parsed = JSON.parse(e.data);
        if (isObject(parsed) && isObject(parsed[KNECTA_EXTENSION_KEY])) return parsed[KNECTA_EXTENSION_KEY] as Obj;
      } catch {
        /* not Knecta's */
      }
    }
    return {};
  }

  /**
   * The extensions of an element. `change` is merged into Knecta's entry; a
   * value of `undefined` is left out of it. An entry left empty is dropped,
   * unless another follows it: then it keeps its place.
   */
  extensions(element: Obj, at: string, change: Obj = {}): Obj[] | undefined {
    const list = element.custom_extensions;
    if (!Array.isArray(list) || list.length === 0) return undefined;
    const out: Obj[] = [];
    list.forEach((e, i) => {
      if (!isObject(e)) return;
      const here = `${at}/custom_extensions/${i}`;
      const vendor = typeof e.vendor_name === 'string' && e.vendor_name.trim() ? e.vendor_name : 'UNKNOWN';
      let data: Obj;
      if (isObject(e.data)) {
        data = e.data;
      } else if (typeof e.data === 'string') {
        try {
          const parsed = JSON.parse(e.data);
          if (isObject(parsed)) {
            data = parsed;
          } else {
            data = { value: parsed };
            this.add(here, 'extension_data_not_object', true, vendor);
          }
        } catch {
          data = { raw: e.data };
          this.add(here, 'extension_data_not_json', true, vendor);
        }
      } else {
        data = { value: e.data ?? null };
        this.add(here, 'extension_data_not_object', true, vendor);
      }
      const isKnecta =
        (vendor.toUpperCase() === KNECTA_EXTENSION_VENDOR || vendor.toUpperCase() === 'KNECTA') && isObject(data[KNECTA_EXTENSION_KEY]);
      if (!isKnecta) {
        out.push({ vendor_name: vendor, data });
        return;
      }
      const values = Object.fromEntries(Object.entries({ ...(data[KNECTA_EXTENSION_KEY] as Obj), ...change }).filter(([, v]) => v !== undefined));
      const emptied = Object.keys(change).length > 0 && Object.keys(values).length === 0;
      if (!emptied || i < list.length - 1) out.push({ vendor_name: KNECTA_03_VENDOR, data: values });
    });
    return out.length > 0 ? out : undefined;
  }

  expression(expr: unknown, ctx: PortableSqlContext, at: string): Obj {
    const dialects = isObject(expr) && Array.isArray(expr.dialects) ? expr.dialects.filter(isObject) : [];
    if (dialects.length === 0) {
      this.add(`${at}/expression`, 'expression_missing', true);
      this.expressions.nonportable++;
      return {};
    }
    const ansiIndex = dialects.findIndex((d) => typeof d.dialect === 'string' && d.dialect.toUpperCase() === 'ANSI_SQL');
    const nonportable: Obj[] = [];
    let sql: string | undefined;
    dialects.forEach((d, i) => {
      const entry = { dialect: String(d.dialect ?? ''), expression: typeof d.expression === 'string' ? d.expression : String(d.expression ?? '') };
      if (i !== ansiIndex) {
        nonportable.push(entry);
        return;
      }
      const check = checkPortableSql(entry.expression, ctx);
      if (check.portable) {
        sql = entry.expression;
      } else {
        nonportable.unshift({ dialect: NONPORTABLE_ANSI_DIALECT, expression: entry.expression });
        this.add(`${at}/expression/dialects/${i}`, 'expression_not_portable', true, check.detail ? `${check.reason}:${check.detail}` : check.reason);
      }
    });
    if (ansiIndex < 0) this.add(`${at}/expression`, 'expression_no_ansi_sql', true);
    if (sql !== undefined) this.expressions.portable++;
    else this.expressions.nonportable++;
    return { ...(sql !== undefined ? { sql } : {}), ...(nonportable.length > 0 ? { nonportable_dialects: nonportable } : {}) };
  }

  field(field: Obj, at: string): Obj {
    this.dropUnknown(field, FIELD_KEYS, at);
    const ext = this.knecta(field);
    const out: Obj = { name: field.name };
    if (typeof field.label === 'string') out.display_name = field.label;
    if (field.description !== undefined) out.description = field.description;
    out.expression = this.expression(field.expression, { kind: 'field' }, at);

    const datatype = toOssie03Datatype(ext.data_type);
    if (datatype) {
      out.datatype = datatype;
      if (datatype === 'Opaque') this.add(at, 'datatype_opaque', true, String(ext.data_type));
    } else if (ext.data_type !== undefined && ext.data_type !== null && ext.data_type !== '') {
      this.add(at, 'datatype_unrecognised', true, String(ext.data_type));
    }

    const isTime = isObject(field.dimension) && typeof field.dimension.is_time === 'boolean' ? field.dimension.is_time : undefined;
    const implicit = isTime === undefined && !!datatype && TEMPORAL_DATATYPES.has(datatype);
    if (isTime !== undefined) {
      out.dimension = { is_time: isTime };
    } else if (implicit) {
      out.dimension = { is_time: false };
      this.add(at, 'is_time_made_explicit', false);
    }

    if (field.ai_context !== undefined) out.ai_context = field.ai_context;

    const agg = ext.default_aggregation;
    if (typeof agg === 'string' && DEFAULT_AGGREGATIONS.has(agg.toLowerCase())) {
      out.extended_metadata = { default_aggregation: agg.toLowerCase() };
    } else if (agg !== undefined && agg !== null) {
      this.add(at, 'default_aggregation_unrecognised', true, String(agg));
    }

    const extensions = this.extensions(field, at, implicit ? { [IS_TIME_IMPLICIT]: true } : {});
    if (extensions) out.nonportable_extensions = extensions;
    return out;
  }

  dataset(ds: Obj, at: string): Obj {
    this.dropUnknown(ds, DATASET_KEYS, at);
    const ext = this.knecta(ds);
    // A source that names no table (a query) stays the text it is
    const table = datasetTable(ds, this.sources);
    const source = table
      ? { kind: 'table', identifier: [table.database, table.schema, table.table].filter((name) => name !== null) }
      : ds.source;
    const out: Obj = { name: ds.name, source };
    if (Array.isArray(ds.primary_key)) {
      if (ds.primary_key.length > 0) out.primary_key = ds.primary_key;
      else this.add(`${at}/primary_key`, 'empty_key_dropped', false);
    }
    if (Array.isArray(ds.unique_keys)) {
      const keys = ds.unique_keys.filter((k) => Array.isArray(k) && k.length > 0);
      if (keys.length < ds.unique_keys.length) this.add(`${at}/unique_keys`, 'empty_key_dropped', false);
      if (keys.length > 0) out.unique_keys = keys;
    }
    if (ds.description !== undefined) out.description = ds.description;
    if (ds.ai_context !== undefined) out.ai_context = ds.ai_context;
    if (Array.isArray(ds.fields)) out.fields = ds.fields.map((f, i) => (isObject(f) ? this.field(f, `${at}/fields/${i}`) : f));
    if (typeof ext.label === 'string') this.add(at, 'dataset_label_nonportable', true);
    const extensions = this.extensions(ds, at);
    if (extensions) out.nonportable_extensions = extensions;
    return out;
  }

  relationship(rel: Obj, at: string): Obj {
    this.dropUnknown(rel, RELATIONSHIP_KEYS, at);
    const ext = this.knecta(rel);
    const out: Obj = { name: rel.name, from: rel.from, to: rel.to, from_columns: rel.from_columns, to_columns: rel.to_columns };
    const raw = ext.cardinality;
    if (typeof raw === 'string' && raw.trim()) {
      const mapped = toOssie03Cardinality(raw);
      if (mapped) out.cardinality = mapped;
      else if (raw.toLowerCase().replace(/[\s_-]+/g, '') === 'manytomany') this.add(at, 'cardinality_not_representable', true, raw);
      else this.add(at, 'cardinality_unrecognised', true, raw);
    } else if (raw !== undefined && raw !== null) {
      this.add(at, 'cardinality_unrecognised', true, String(raw));
    }
    if (rel.ai_context !== undefined) out.ai_context = rel.ai_context;
    const extensions = this.extensions(rel, at);
    if (extensions) out.nonportable_extensions = extensions;
    return out;
  }

  metric(metric: Obj, ctx: PortableSqlContext, at: string): Obj {
    this.dropUnknown(metric, METRIC_KEYS, at);
    const label = metricLabel(metric);
    const out: Obj = { name: metric.name, ...(label !== undefined ? { display_name: label } : {}) };
    if (metric.description !== undefined) out.description = metric.description;
    out.expression = this.expression(metric.expression, ctx, at);
    if (metric.ai_context !== undefined) out.ai_context = metric.ai_context;
    const extensions = this.extensions(metric, at, label !== undefined ? { label: undefined } : {});
    if (extensions) out.nonportable_extensions = extensions;
    return out;
  }

  model(def: Obj, at: string): Obj {
    this.dropUnknown(def, MODEL_KEYS, at);
    const datasets = Array.isArray(def.datasets) ? def.datasets : [];
    const scope = new Map<string, string[]>();
    for (const ds of datasets) {
      if (!isObject(ds) || typeof ds.name !== 'string') continue;
      const fields = Array.isArray(ds.fields) ? ds.fields.filter(isObject).map((f) => f.name).filter((n): n is string => typeof n === 'string') : [];
      scope.set(ds.name, fields);
    }
    const out: Obj = { version: OSSIE_03_SPEC_VERSION, name: def.name };
    if (def.description !== undefined) out.description = def.description;
    if (def.ai_context !== undefined) out.ai_context = def.ai_context;
    out.datasets = datasets.map((d, i) => (isObject(d) ? this.dataset(d, `${at}/datasets/${i}`) : d));
    if (Array.isArray(def.relationships)) {
      out.relationships = def.relationships.map((r, i) => (isObject(r) ? this.relationship(r, `${at}/relationships/${i}`) : r));
    }
    if (Array.isArray(def.metrics)) {
      const ctx: PortableSqlContext = { kind: 'model_metric', datasets: scope };
      out.metrics = def.metrics.map((m, i) => (isObject(m) ? this.metric(m, ctx, `${at}/metrics/${i}`) : m));
    }
    const extensions = this.extensions(def, at);
    if (extensions) out.nonportable_extensions = extensions;
    return out;
  }
}

/**
 * Export a stored (0.1.1) semantic model in the Ossie 0.3.0.dev0 shape.
 * The input is normalized first (`prepareOssieDocument`), so models stored
 * before SMQ.4 export the same way. `sources`, those of the model, give the
 * database of a dataset whose `source` names none. Throws `Ossie03ExportError` when there is
 * no semantic model to export.
 */
export function exportToOssie03(stored: unknown, sources: readonly SourceRef[] = []): Ossie03ExportResult {
  const { document } = prepareOssieDocument(stored);
  if (!isObject(document) || !Array.isArray(document.semantic_model) || !isObject(document.semantic_model[0])) {
    throw new Ossie03ExportError('The document has no semantic model to export');
  }
  const exporter = new Exporter(sources);
  const out = exporter.model(document.semantic_model[0], '/semantic_model/0');
  for (let i = 1; i < document.semantic_model.length; i++) {
    const extra = document.semantic_model[i];
    exporter.findings.push({
      sourcePointer: `/semantic_model/${i}`,
      code: 'extra_semantic_model_dropped',
      lossy: true,
      ...(isObject(extra) && typeof extra.name === 'string' ? { detail: extra.name } : {}),
    });
  }
  return {
    document: out,
    findings: exporter.findings,
    summary: { lossy: exporter.findings.filter((f) => f.lossy).length, expressions: { ...exporter.expressions } },
  };
}
