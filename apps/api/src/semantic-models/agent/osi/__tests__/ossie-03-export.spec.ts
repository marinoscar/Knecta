/**
 * Ossie 0.1.1 → 0.3 export adapter (SMQ.17, #325): one test per mapping row,
 * the portable SQL check and the datatype mapping.
 */
import { readFileSync, readdirSync } from 'fs';
import { join } from 'path';
import { load } from 'js-yaml';
import {
  KNECTA_03_VENDOR,
  Ossie03ExportError,
  checkPortableSql,
  exportToOssie03,
  toOssie03Datatype,
  validateOssie03Document,
} from '../ossie-03';

const ansi = (expression: string) => ({ dialects: [{ dialect: 'ANSI_SQL', expression }] });
const knecta = (values: Record<string, unknown>) => ({ vendor_name: 'COMMON', data: JSON.stringify({ knecta: values }) });

/** A small stored (0.1.1) document; `patch` edits it before export. */
function stored(patch?: (def: any) => void) {
  const def: any = {
    name: 'shop',
    description: 'Shop model',
    ai_context: { instructions: 'Use orders for sales', synonyms: ['shop'] },
    datasets: [
      {
        name: 'orders',
        source: 'shop.public.orders',
        primary_key: ['id'],
        description: 'Orders',
        fields: [
          { name: 'id', label: 'Order id', expression: ansi('id'), custom_extensions: [knecta({ data_type: 'integer', is_primary_key: true })] },
          { name: 'customer_id', expression: ansi('customer_id') },
          { name: 'amount', label: 'Amount', expression: ansi('amount'), custom_extensions: [knecta({ data_type: 'numeric(12,2)' })] },
          { name: 'ordered_at', expression: ansi('ordered_at'), dimension: { is_time: true }, custom_extensions: [knecta({ data_type: 'timestamp with time zone' })] },
        ],
        custom_extensions: [knecta({ label: 'Customer orders' })],
      },
      { name: 'customers', source: 'shop.public.customers', primary_key: ['id'], fields: [{ name: 'id', expression: ansi('id') }] },
    ],
    relationships: [
      { name: 'orders_customers', from: 'orders', to: 'customers', from_columns: ['customer_id'], to_columns: ['id'] },
    ],
    metrics: [{ name: 'revenue', expression: ansi('SUM(orders.amount)'), description: 'Revenue' }],
  };
  patch?.(def);
  return { version: '0.1.1', semantic_model: [def] };
}

const exported = (patch?: (def: any) => void) => exportToOssie03(stored(patch));
const codes = (r: ReturnType<typeof exportToOssie03>) => r.findings.map((f) => f.code);

describe('exportToOssie03 (SMQ.17)', () => {
  it('the result validates against the pinned 0.3 schema', () => {
    const r = exported();
    expect(validateOssie03Document(r.document).problems).toEqual([]);
  });

  it('semantic_model[0] wrapper → flat root with version 0.3.0.dev0', () => {
    const { document } = exported();
    expect(Object.keys(document)).toEqual(['version', 'name', 'description', 'ai_context', 'datasets', 'relationships', 'metrics']);
    expect(document.version).toBe('0.3.0.dev0');
    expect(document).not.toHaveProperty('semantic_model');
  });

  it('a second semantic model is dropped and recorded as lossy', () => {
    const doc = stored();
    (doc.semantic_model as any[]).push({ name: 'other', datasets: [] });
    const r = exportToOssie03(doc);
    expect(r.findings).toContainEqual({ sourcePointer: '/semantic_model/1', code: 'extra_semantic_model_dropped', lossy: true, detail: 'other' });
  });

  it('refuses a document with no semantic model', () => {
    expect(() => exportToOssie03({ version: '0.1.1', semantic_model: [] })).toThrow(Ossie03ExportError);
    expect(() => exportToOssie03('nope')).toThrow(Ossie03ExportError);
  });

  it('the input is not mutated', () => {
    const doc = stored();
    const before = JSON.stringify(doc);
    exportToOssie03(doc);
    expect(JSON.stringify(doc)).toBe(before);
  });

  describe('custom_extensions (data as a JSON string) → nonportable_extensions (data as an object)', () => {
    it("Knecta's entry is an object under vendor KNECTA", () => {
      const orders = (exported().document.datasets as any[])[0];
      expect(orders.nonportable_extensions).toEqual([{ vendor_name: KNECTA_03_VENDOR, data: { label: 'Customer orders' } }]);
      expect(orders).not.toHaveProperty('custom_extensions');
      expect(orders.fields[0].nonportable_extensions).toEqual([{ vendor_name: 'KNECTA', data: { data_type: 'integer', is_primary_key: true } }]);
    });

    it('another vendor keeps its name; its JSON data becomes an object', () => {
      const r = exported((def) => {
        def.custom_extensions = [{ vendor_name: 'SNOWFLAKE', data: '{"warehouse":"wh"}' }];
      });
      expect(r.document.nonportable_extensions).toEqual([{ vendor_name: 'SNOWFLAKE', data: { warehouse: 'wh' } }]);
    });

    it('data that is not a JSON object is wrapped and recorded', () => {
      const r = exported((def) => {
        def.custom_extensions = [
          { vendor_name: 'DBT', data: 'not json' },
          { vendor_name: 'DBT', data: '[1,2]' },
        ];
      });
      expect(r.document.nonportable_extensions).toEqual([
        { vendor_name: 'DBT', data: { raw: 'not json' } },
        { vendor_name: 'DBT', data: { value: [1, 2] } },
      ]);
      expect(codes(r)).toEqual(expect.arrayContaining(['extension_data_not_json', 'extension_data_not_object']));
    });

    it('Knecta values still inside ai_context (models stored before SMQ.4) are moved first', () => {
      const r = exported((def) => {
        def.datasets[1].fields[0] = { name: 'id', expression: ansi('id'), ai_context: { data_type: 'bigint', synonyms: ['customer number'] } };
      });
      const id = (r.document.datasets as any[])[1].fields[0];
      expect(id.ai_context).toEqual({ synonyms: ['customer number'] });
      expect(id.datatype).toBe('Integer');
      expect(id.nonportable_extensions).toEqual([{ vendor_name: 'KNECTA', data: { data_type: 'bigint' } }]);
    });
  });

  describe('expression dialects[ANSI_SQL] → expression.sql or nonportable_dialects', () => {
    it('a portable field expression becomes sql', () => {
      const id = (exported().document.datasets as any[])[0].fields[0];
      expect(id.expression).toEqual({ sql: 'id' });
    });

    it('a portable model metric (dataset.field) becomes sql', () => {
      const r = exported();
      expect((r.document.metrics as any[])[0].expression).toEqual({ sql: 'SUM(orders.amount)' });
      expect(r.summary.expressions).toEqual({ portable: 6, nonportable: 0 });
    });

    it.each([
      ['a schema-qualified column', 'SUM(public.orders.amount)', 'reference_too_many_parts:public.orders.amount'],
      ['an unqualified column', 'SUM(amount)', 'unqualified_reference:amount'],
      ['an unknown dataset', 'SUM(payments.amount)', 'unknown_dataset:payments'],
      ['an unknown field', 'SUM(orders.tax)', 'unknown_field:orders.tax'],
      ['a PostgreSQL cast', 'SUM(orders.amount)::numeric', 'unsupported_token'],
      ['a vendor function', "SUM(DATE_FORMAT(orders.ordered_at, '%Y'))", 'unsupported_function:DATE_FORMAT'],
      ['a window function', 'SUM(orders.amount) OVER ()', 'window_function:SUM'],
      ['a subquery', 'SUM(orders.amount) / (SELECT COUNT(*) FROM customers)', 'unsupported_syntax:subquery'],
    ])('a metric with %s lands in nonportable_dialects, never in sql', (_label, expression, detail) => {
      const r = exported((def) => {
        def.metrics[0].expression = ansi(expression);
      });
      const metric = (r.document.metrics as any[])[0];
      expect(metric.expression).toEqual({ nonportable_dialects: [{ dialect: 'ANSI_SQL', expression }] });
      expect(metric.expression).not.toHaveProperty('sql');
      expect(r.findings).toContainEqual({ sourcePointer: '/semantic_model/0/metrics/0/expression/dialects/0', code: 'expression_not_portable', lossy: true, detail });
      expect(r.summary.expressions.nonportable).toBe(1);
      expect(validateOssie03Document(r.document).valid).toBe(true);
    });

    it('a qualified field expression is not portable (field expressions name source columns)', () => {
      const r = exported((def) => {
        def.datasets[0].fields[1].expression = ansi('orders.customer_id');
      });
      expect((r.document.datasets as any[])[0].fields[1].expression).toEqual({
        nonportable_dialects: [{ dialect: 'ANSI_SQL', expression: 'orders.customer_id' }],
      });
    });

    it('other dialects are kept in nonportable_dialects beside the portable sql', () => {
      const r = exported((def) => {
        def.datasets[0].fields[1].expression = {
          dialects: [
            { dialect: 'SNOWFLAKE', expression: 'CUSTOMER_ID' },
            { dialect: 'ANSI_SQL', expression: 'customer_id' },
          ],
        };
      });
      expect((r.document.datasets as any[])[0].fields[1].expression).toEqual({
        sql: 'customer_id',
        nonportable_dialects: [{ dialect: 'SNOWFLAKE', expression: 'CUSTOMER_ID' }],
      });
    });

    it('an expression with no ANSI_SQL entry keeps its dialects and is recorded', () => {
      const r = exported((def) => {
        def.datasets[0].fields[1].expression = { dialects: [{ dialect: 'DATABRICKS', expression: 'customer_id' }] };
      });
      expect((r.document.datasets as any[])[0].fields[1].expression).toEqual({ nonportable_dialects: [{ dialect: 'DATABRICKS', expression: 'customer_id' }] });
      expect(codes(r)).toContain('expression_no_ansi_sql');
    });
  });

  describe('Knecta data_type → datatype enum', () => {
    it('maps the warehouse type of each field', () => {
      const fields = (exported().document.datasets as any[])[0].fields;
      expect(fields.map((f: any) => f.datatype)).toEqual(['Integer', undefined, 'Decimal', 'DateTimeTz']);
    });

    it('an unrecognised type is omitted and recorded; the type stays in the extension', () => {
      const r = exported((def) => {
        def.datasets[0].fields[2].custom_extensions = [knecta({ data_type: 'mystery_type' })];
      });
      const amount = (r.document.datasets as any[])[0].fields[2];
      expect(amount).not.toHaveProperty('datatype');
      expect(amount.nonportable_extensions[0].data.data_type).toBe('mystery_type');
      expect(r.findings).toContainEqual({ sourcePointer: '/semantic_model/0/datasets/0/fields/2', code: 'datatype_unrecognised', lossy: true, detail: 'mystery_type' });
    });

    it('a type outside the portable vocabulary is Opaque and recorded', () => {
      const r = exported((def) => {
        def.datasets[0].fields[2].custom_extensions = [knecta({ data_type: 'jsonb' })];
      });
      expect((r.document.datasets as any[])[0].fields[2].datatype).toBe('Opaque');
      expect(codes(r)).toContain('datatype_opaque');
    });

    it('a temporal field without is_time gets is_time: false, so 0.3 does not make it a time dimension', () => {
      const r = exported((def) => {
        def.datasets[0].fields[3].dimension = undefined;
      });
      expect((r.document.datasets as any[])[0].fields[3].dimension).toEqual({ is_time: false });
      expect(r.findings).toContainEqual({ sourcePointer: '/semantic_model/0/datasets/0/fields/3', code: 'is_time_made_explicit', lossy: false });
    });

    it.each([
      ['integer', 'Integer'],
      ['bigint', 'Integer'],
      ['NUMBER(38,0)', 'Integer'],
      ['NUMBER(10,2)', 'Decimal'],
      ['numeric', 'Decimal'],
      ['double precision', 'Float'],
      ['real', 'Float'],
      ['character varying(255)', 'String'],
      ['VARCHAR(MAX)', 'String'],
      ['text', 'String'],
      ['uuid', 'String'],
      ['boolean', 'Boolean'],
      ['date', 'Date'],
      ['time without time zone', 'Time'],
      ['timestamp(6) without time zone', 'DateTime'],
      ['TIMESTAMP_NTZ', 'DateTime'],
      ['datetime2', 'DateTime'],
      ['timestamptz', 'DateTimeTz'],
      ['TIMESTAMP_TZ', 'DateTimeTz'],
      ['jsonb', 'Opaque'],
      ['integer[]', 'Opaque'],
      ['bytea', 'Opaque'],
      ['VARIANT', 'Opaque'],
    ])('%s → %s', (type, expected) => {
      expect(toOssie03Datatype(type)).toBe(expected);
    });

    it.each([undefined, null, '', 'bit', 'mystery'])('%p → omitted', (type) => {
      expect(toOssie03Datatype(type)).toBeUndefined();
    });
  });

  describe('Knecta relationship cardinality → cardinality', () => {
    it.each([
      ['many_to_one', 'ManyToOne'],
      ['one_to_one', 'OneToOne'],
      ['one_to_many', 'OneToMany'],
      ['OneToOne', 'OneToOne'],
    ])('%s → %s', (value, expected) => {
      const r = exported((def) => {
        def.relationships[0].custom_extensions = [knecta({ cardinality: value, source: 'database_constraint' })];
      });
      const rel = (r.document.relationships as any[])[0];
      expect(rel.cardinality).toBe(expected);
      expect(rel.nonportable_extensions[0].data).toEqual({ cardinality: value, source: 'database_constraint' });
      expect(validateOssie03Document(r.document).valid).toBe(true);
    });

    it('no cardinality → omitted (0.3 reads ManyToOne, the Knecta from=many convention)', () => {
      expect((exported().document.relationships as any[])[0]).not.toHaveProperty('cardinality');
    });

    it('many-to-many is not representable: omitted and recorded as lossy', () => {
      const r = exported((def) => {
        def.relationships[0].custom_extensions = [knecta({ cardinality: 'many_to_many' })];
      });
      expect((r.document.relationships as any[])[0]).not.toHaveProperty('cardinality');
      expect(r.findings).toContainEqual({
        sourcePointer: '/semantic_model/0/relationships/0',
        code: 'cardinality_not_representable',
        lossy: true,
        detail: 'many_to_many',
      });
    });
  });

  describe('label → display_name', () => {
    it('a field label becomes display_name, and label is not repeated', () => {
      const id = (exported().document.datasets as any[])[0].fields[0];
      expect(id.display_name).toBe('Order id');
      expect(id).not.toHaveProperty('label');
    });

    it('a dataset label has no 0.3 home: it stays in the Knecta extension and is recorded', () => {
      const r = exported();
      const orders = (r.document.datasets as any[])[0];
      expect(orders).not.toHaveProperty('display_name');
      expect(orders).not.toHaveProperty('label');
      expect(r.findings).toContainEqual({ sourcePointer: '/semantic_model/0/datasets/0', code: 'dataset_label_nonportable', lossy: true });
    });
  });

  describe('metric label → display_name (#765)', () => {
    it.each<[string, Record<string, unknown>, unknown]>([
      ['only the label', { label: 'Total revenue' }, undefined],
      ['other values too', { label: 'Total revenue', unit: 'EUR' }, [{ vendor_name: 'KNECTA', data: { unit: 'EUR' } }]],
    ])('a metric with %s: display_name, and no label in the extension', (_name, values, extensions) => {
      const r = exported((def) => {
        def.metrics[0].custom_extensions = [knecta(values)];
      });
      const metric = (r.document.metrics as any[])[0];
      expect(metric.display_name).toBe('Total revenue');
      expect(metric.nonportable_extensions).toEqual(extensions);
      expect(validateOssie03Document(r.document).problems).toEqual([]);
    });

    it('a metric without a label has no display_name', () => {
      expect((exported().document.metrics as any[])[0]).not.toHaveProperty('display_name');
    });
  });

  describe('Knecta default_aggregation → extended_metadata.default_aggregation', () => {
    it('a known aggregation is carried', () => {
      const r = exported((def) => {
        def.datasets[0].fields[2].custom_extensions = [knecta({ data_type: 'numeric', default_aggregation: 'sum' })];
      });
      expect((r.document.datasets as any[])[0].fields[2].extended_metadata).toEqual({ default_aggregation: 'sum' });
      expect(validateOssie03Document(r.document).valid).toBe(true);
    });

    it('an unknown aggregation is omitted and recorded', () => {
      const r = exported((def) => {
        def.datasets[0].fields[2].custom_extensions = [knecta({ default_aggregation: 'geomean' })];
      });
      expect((r.document.datasets as any[])[0].fields[2]).not.toHaveProperty('extended_metadata');
      expect(codes(r)).toContain('default_aggregation_unrecognised');
    });
  });

  it('a property 0.3 has no place for is dropped and recorded', () => {
    const r = exported((def) => {
      def.datasets[0].colour = 'red';
    });
    expect((r.document.datasets as any[])[0]).not.toHaveProperty('colour');
    expect(r.findings).toContainEqual({ sourcePointer: '/semantic_model/0/datasets/0/colour', code: 'unknown_property_dropped', lossy: true, detail: 'colour' });
  });

  it('an empty primary key is omitted (0.3 needs at least one field) and recorded', () => {
    const r = exported((def) => {
      def.datasets[1].primary_key = [];
    });
    expect((r.document.datasets as any[])[1]).not.toHaveProperty('primary_key');
    expect(codes(r)).toContain('empty_key_dropped');
  });

  it('findings never carry an expression or a literal', () => {
    const r = exported((def) => {
      def.metrics[0].expression = ansi("SUM(CASE WHEN orders.status = 'SECRET_VALUE' THEN orders.amount END)::int");
    });
    expect(JSON.stringify(r.findings)).not.toContain('SECRET_VALUE');
    expect(JSON.stringify(r.findings)).not.toContain('CASE');
  });
});

describe('checkPortableSql (SMQ.17)', () => {
  const scope = new Map([
    ['orders', ['id', 'amount', 'status', 'ordered_at']],
    ['customers', ['id', 'name']],
  ]);
  const metric = { kind: 'model_metric' as const, datasets: scope };

  it.each([
    'SUM(orders.amount)',
    'COUNT(*)',
    'COUNT(DISTINCT orders.id)',
    "SUM(CASE WHEN orders.status <> 'Cancelled' THEN orders.amount ELSE 0 END) / NULLIF(COUNT(DISTINCT orders.id), 0)",
    "SUM(orders.amount) FILTER (WHERE orders.status IN ('a', 'b'))",
    "COUNT(*) FILTER (WHERE orders.ordered_at >= DATE '2024-01-01')",
    'PERCENTILE_CONT(0.5) WITHIN GROUP (ORDER BY orders.amount)',
    "SUM(orders.amount) / COUNT(DISTINCT DATE_TRUNC('month', orders.ordered_at))",
    'MAX(DATEDIFF(day, orders.ordered_at, CURRENT_DATE))',
    'AVG(CAST(orders.amount AS DECIMAL(12, 2)))',
    'COUNT(CASE WHEN orders.status IS NOT NULL AND NOT (orders.amount BETWEEN 1 AND 2) THEN 1 END)',
    "COUNT(CASE WHEN LOWER(customers.name) LIKE '%x%' THEN 1 END)",
    'SUM(EXTRACT(YEAR FROM orders.ordered_at))',
    'MIN("orders"."amount")',
  ])('portable metric: %s', (sql) => {
    expect(checkPortableSql(sql, metric)).toEqual({ portable: true });
  });

  it.each([
    ['', 'empty'],
    ['SUM(orders.amount', 'parse_error'],
    ['SUM(orders.amount) -- comment', 'unsupported_token'],
    ['SUM(`orders`.amount)', 'unsupported_token'],
    ['AGG(orders.revenue)', 'reserved_function'],
    ['ROW_NUMBER()', 'window_function'],
    ['STRING_AGG(customers.name, \',\')', 'unsupported_function'],
    ['AVG(CAST(orders.amount AS MONEY))', 'unsupported_cast_type'],
    ['SUM(orders.amount) WHERE orders.id > 1', 'parse_error'],
  ])('not portable: %p (%s)', (sql, reason) => {
    expect(checkPortableSql(sql, metric)).toMatchObject({ portable: false, reason });
  });

  it('field expressions name source columns with one part', () => {
    expect(checkPortableSql('amount * 100', { kind: 'field' })).toEqual({ portable: true });
    expect(checkPortableSql("COALESCE(status, 'unknown')", { kind: 'field' })).toEqual({ portable: true });
    expect(checkPortableSql('orders.amount', { kind: 'field' })).toMatchObject({ portable: false, reason: 'qualified_reference_in_field' });
  });

  it('accepts every expression of the official 0.3 examples except the window functions, which the export refuses on purpose', () => {
    const dir = join(__dirname, 'fixtures', 'ossie-0.3');
    const refused: string[] = [];
    for (const file of readdirSync(dir)) {
      const doc = load(readFileSync(join(dir, file), 'utf8')) as any;
      const datasets = new Map<string, string[]>(
        (doc.datasets ?? []).map((d: any) => [d.name, [...(d.fields ?? []), ...(d.metrics ?? [])].map((f: any) => f.name)]),
      );
      for (const d of doc.datasets ?? []) {
        for (const f of d.fields ?? []) {
          if (!f.expression?.sql) continue;
          const r = checkPortableSql(f.expression.sql, { kind: 'field' });
          if (!r.portable) refused.push(`${file}:${d.name}.${f.name}:${r.reason}`);
        }
        for (const m of d.metrics ?? []) {
          if (!m.expression?.sql) continue;
          const r = checkPortableSql(m.expression.sql, { kind: 'dataset_metric', fields: (d.fields ?? []).map((f: any) => f.name) });
          if (!r.portable) refused.push(`${file}:${d.name}.${m.name}:${r.reason}`);
        }
      }
      for (const m of doc.metrics ?? []) {
        if (!m.expression?.sql) continue;
        const r = checkPortableSql(m.expression.sql, { kind: 'model_metric', datasets });
        if (!r.portable) refused.push(`${file}:${m.name}:${r.reason}`);
      }
    }
    expect(refused.sort()).toEqual([
      'tpcds_semantic_model.yaml:brand_rank_in_store:window_function',
      'tpcds_semantic_model.yaml:cumulative_sales:window_function',
      'tpcds_semantic_model.yaml:monthly_sales_change:window_function',
    ]);
  });
});
