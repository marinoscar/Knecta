/**
 * Ossie 0.3 → 0.1.1 import adapter (OS3.5, #768): each lossy code and each
 * blocking problem with its pointer into the 0.3 document, the value
 * mappings, `AGG` detection, pointer relocation and the upstream examples.
 */
import { readFileSync, readdirSync } from 'fs';
import { join } from 'path';
import { load } from 'js-yaml';
import { DATA_TYPE_OF, importFromOssie03, toOssie03Datatype, toOssie03Pointer, validateOssie03Document } from '../ossie-03';
import { readKnectaExtension } from '../knecta-extensions';
import { checkDocument } from '../../../interchange/import-document';
import { readImportDocument } from '../../../interchange/import-ossie-03';

const sql = (s: string) => ({ sql: s });
const knecta = (data: Record<string, unknown>) => ({ vendor_name: 'KNECTA', data });

function doc(patch?: (d: any) => void): any {
  const d: any = {
    version: '0.3.0.dev0',
    name: 'shop',
    datasets: [
      {
        name: 'orders',
        source: { kind: 'table', identifier: ['db', 'public', 'orders'] },
        primary_key: ['id'],
        fields: [
          { name: 'id', expression: sql('id'), datatype: 'Integer' },
          { name: 'at', expression: sql('at') },
        ],
      },
    ],
    metrics: [{ name: 'revenue', expression: sql('SUM(orders.id)') }],
  };
  patch?.(d);
  return d;
}

/** Import a document that passes the 0.3 schema. */
function run(patch?: (d: any) => void) {
  const input = doc(patch);
  expect(validateOssie03Document(input).problems).toEqual([]);
  const before = JSON.stringify(input);
  const out = importFromOssie03(input);
  expect(JSON.stringify(input)).toBe(before);
  const model = (out.document as any).semantic_model[0];
  return { ...out, model, field: model.datasets[0].fields[0] };
}

describe('importFromOssie03 (#768)', () => {
  it('wraps the flat root as a 0.1.1 document that passes the checks', () => {
    const r = run();
    expect(r.document.version).toBe('0.1.1');
    expect(r.model.datasets[0].source).toBe('db.public.orders');
    expect(r.model.metrics[0].expression).toEqual({ dialects: [{ dialect: 'ANSI_SQL', expression: 'SUM(orders.id)' }] });
    expect(checkDocument(r.document as any).errors).toEqual([]);
    expect(r.problems).toEqual([]);
    expect(r.findings.filter((f) => f.lossy)).toEqual([]);
  });

  const F = '/datasets/0/fields/0';
  it.each<[string, (d: any) => void, string, string | undefined]>([
    ['dialect_dropped', (d) => (d.datasets[0].fields[0].expression.nonportable_dialects = [{ dialect: 'DB_DIALECT', expression: 'x' }]), `${F}/expression/nonportable_dialects/0`, 'DB_DIALECT'],
    ['ansi_sql_dialect_dropped', (d) => (d.datasets[0].fields[0].expression.nonportable_dialects = [{ dialect: 'ANSI_SQL', expression: 'x' }]), `${F}/expression/nonportable_dialects/0`, undefined],
    ['vendor_extension_dropped', (d) => (d.datasets[0].fields[0].nonportable_extensions = [{ vendor_name: 'ACME', data: {} }]), `${F}/nonportable_extensions/0`, 'ACME'],
    ['label_dropped', (d) => Object.assign(d.datasets[0].fields[0], { display_name: 'A', label: 'B' }), `${F}/label`, undefined],
    ['label_dropped', (d) => Object.assign(d.metrics[0], { display_name: 'A', nonportable_extensions: [knecta({ label: 'B' })] }), '/metrics/0/display_name', undefined],
    ['datatype_opaque', (d) => (d.datasets[0].fields[0].datatype = 'Opaque'), `${F}/datatype`, undefined],
    ['metric_datatype_dropped', (d) => (d.metrics[0].datatype = 'Decimal'), '/metrics/0/datatype', 'Decimal'],
    ['extension_value_kept', (d) => (d.datasets[0].fields[0].nonportable_extensions = [knecta({ data_type: 'text' })]), `${F}/datatype`, 'datatype'],
    ['extension_value_kept', (d) => Object.assign(d.datasets[0].fields[0], { extended_metadata: { default_aggregation: 'sum' }, nonportable_extensions: [knecta({ default_aggregation: 'avg' })] }), `${F}/extended_metadata/default_aggregation`, 'default_aggregation'],
    ['dataset_metric_dropped', (d) => (d.datasets[0].metrics = [{ name: 'm', expression: sql('COUNT(*)') }]), '/datasets/0/metrics/0', undefined],
    ['metric_agg_dropped', (d) => (d.metrics[0].expression = sql('AGG(orders.m)')), '/metrics/0', undefined],
    ['hidden_dropped', (d) => (d.datasets[0].fields[0].extended_metadata = { hidden: true }), `${F}/extended_metadata/hidden`, undefined],
    ['group_labels_dropped', (d) => (d.metrics[0].extended_metadata = { group_labels: ['g'] }), '/metrics/0/extended_metadata/group_labels', undefined],
    ['desired_direction_dropped', (d) => (d.metrics[0].extended_metadata = { desired_direction: 'neutral' }), '/metrics/0/extended_metadata/desired_direction', undefined],
    ['default_time_granularity_dropped', (d) => (d.datasets[0].fields[1].extended_metadata = { default_time_granularity: 'day' }), '/datasets/0/fields/1/extended_metadata/default_time_granularity', undefined],
  ])('lossy %s at its pointer', (code, patch, pointer, detail) => {
    const lossy = run(patch).findings.filter((f) => f.lossy);
    expect(lossy).toEqual([expect.objectContaining({ code, pointer, ...(detail ? { detail } : {}) })]);
  });

  it('a value that is left out is not written anywhere', () => {
    const r = run((d) => {
      d.datasets[0].fields[0].extended_metadata = { hidden: true, group_labels: ['ZZGROUP'] };
      d.datasets[0].metrics = [{ name: 'zzmetric', expression: sql('COUNT(*)') }];
      d.datasets[0].fields[0].nonportable_extensions = [{ vendor_name: 'ACME', data: { k: 'zzvendor' } }];
      d.metrics[0].expression = sql('AGG(orders.zzagg)');
    });
    expect(JSON.stringify(r.document)).not.toMatch(/hidden|ZZGROUP|zzmetric|zzvendor|zzagg/);
  });

  it.each([
    ['EXPRESSION_NOT_REPRESENTABLE', (d: any) => (d.datasets[0].fields[0].expression = { nonportable_dialects: [{ dialect: 'DB_DIALECT', expression: 'x' }] }), `${F}/expression`, { kind: 'field', key: 'orders.id' }],
    ['SOURCE_IDENTIFIER_TOO_LONG', (d: any) => (d.datasets[0].source.identifier = ['a', 'b', 'c', 'd']), '/datasets/0/source/identifier', { kind: 'dataset', key: 'orders' }],
  ])('%s blocks the import, located in the 0.3 text', (code, patch, pointer, element) => {
    const input = doc(patch);
    const read = readImportDocument(input);
    expect(read.document).toBeNull();
    expect(read.problems).toEqual([expect.objectContaining({ source: 'knecta', severity: 'error', code, pointer, element })]);
  });

  it('a source.kind other than table fails the 0.3 schema', () => {
    const read = readImportDocument(doc((d) => (d.datasets[0].source = { kind: 'file', path: 'x' })));
    expect(read.document).toBeNull();
    expect(read.problems[0]).toMatchObject({ source: 'ossie', pointer: expect.stringMatching(/^\/datasets\/0\/source/) });
  });

  it('a query source stays the string it is', () => {
    const r = run((d) => (d.datasets[0].source = 'SELECT id, at FROM public.orders'));
    expect(r.model.datasets[0].source).toBe('SELECT id, at FROM public.orders');
  });

  it.each<[string[], string]>([
    [['My DB', 'public', 'order.items'], '"My DB".public."order.items"'],
    [['db', 'sales data', 'a"b'], 'db."sales data"."a""b"'],
    [['public', 'orders'], 'public.orders'],
  ])('identifier %j is written as %s', (identifier, source) => {
    expect(run((d) => (d.datasets[0].source.identifier = identifier)).model.datasets[0].source).toBe(source);
  });

  it.each(Object.entries(DATA_TYPE_OF))('datatype %s becomes a data_type that maps back', (datatype, dataType) => {
    const r = run((d) => (d.datasets[0].fields[0].datatype = datatype));
    expect(readKnectaExtension(r.field).data_type).toBe(dataType);
    expect(toOssie03Datatype(dataType)).toBe(datatype);
  });

  it('cardinality, default_aggregation and display names become Knecta values', () => {
    const r = run((d) => {
      d.datasets[0].fields[0].display_name = 'Order';
      d.datasets[0].fields[0].extended_metadata = { default_aggregation: 'sum' };
      d.metrics[0].display_name = 'Revenue';
      d.relationships = [{ name: 'self', from: 'orders', to: 'orders', from_columns: ['id'], to_columns: ['id'], cardinality: 'OneToOne' }];
    });
    expect(r.field.label).toBe('Order');
    expect(readKnectaExtension(r.field).default_aggregation).toBe('sum');
    expect(readKnectaExtension(r.model.metrics[0]).label).toBe('Revenue');
    expect(readKnectaExtension(r.model.relationships[0]).cardinality).toBe('one_to_one');
  });

  it('a temporal field with is_time unset is a time dimension, and says so without loss', () => {
    const r = run((d) => (d.datasets[0].fields[1].datatype = 'Date'));
    expect(r.model.datasets[0].fields[1].dimension).toEqual({ is_time: true });
    expect(r.findings).toEqual([expect.objectContaining({ code: 'is_time_made_explicit', lossy: false })]);
  });

  it.each([
    "SUM(CASE WHEN orders.id = 'AGG(x)' THEN 1 END)",
    'SUM(orders."agg(x)")',
    'SUM(orders.`AGG (y)`)',
    'SUM(orders.id) -- AGG(x)',
    'SUM(orders.id) /* AGG(x) */',
    'STRING_AGG(orders.id, 1)',
    'ARRAY_AGG(orders.id)',
    'SUM(orders.agg)',
    'my.agg(orders.id)',
  ])('%s is not a call of AGG', (expression) => {
    expect(run((d) => (d.metrics[0].expression = sql(expression))).model.metrics).toHaveLength(1);
  });

  it.each(['agg (orders.x)', '1 + AGG(orders.x)', "'it''s' || AGG(orders.x)"])('%s calls AGG', (expression) => {
    expect(run((d) => (d.metrics[0].expression = sql(expression))).model.metrics).toEqual([]);
  });

  describe('pointers after a metric is left out', () => {
    const patch = (d: any) => {
      d.metrics = [
        { name: 'a', expression: sql('AGG(orders.x)') },
        { name: 'b', expression: sql('SUM(orders.id)') },
      ];
    };

    it.each([
      ['/semantic_model/0/metrics/0', '/metrics/1'],
      ['/semantic_model/0/metrics/0/expression/dialects/0/expression', '/metrics/1/expression'],
      ['/semantic_model/0/metrics/0/custom_extensions/0/data', '/metrics/1/nonportable_extensions'],
      ['/semantic_model/0/datasets/0/fields/1/custom_extensions', '/datasets/0/fields/1/nonportable_extensions'],
      ['/semantic_model/0/datasets/0/source', '/datasets/0/source'],
      ['/semantic_model', ''],
      ['/version', '/version'],
    ])('%s is %s', (from, to) => {
      expect(toOssie03Pointer(from, run(patch))).toBe(to);
    });
  });

  describe('the upstream 0.3 examples', () => {
    const dir = join(__dirname, 'fixtures', 'ossie-0.3');
    /** The only findings an example gives; a file not listed imports with none. */
    const findings: Record<string, string[]> = { 'tpcds_semantic_model.yaml': ['dataset_metric_dropped', 'metric_datatype_dropped'] };

    it.each(readdirSync(dir).filter((f) => /\.(ya?ml|json)$/.test(f)))('%s passes the schema and reads with its documented findings only', (file) => {
      const input = load(readFileSync(join(dir, file), 'utf8')) as any;
      expect(validateOssie03Document(input).problems).toEqual([]);
      const read = readImportDocument(input);
      expect(read.problems).toEqual([]);
      expect([...new Set(read.lossy.map((f) => f.code))].sort()).toEqual(findings[file] ?? []);
      expect(checkDocument(read.document as any).errors.filter((p) => p.source === 'ossie')).toEqual([]);
    });
  });
});
