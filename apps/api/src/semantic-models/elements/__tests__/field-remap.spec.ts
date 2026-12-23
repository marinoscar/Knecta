/**
 * OD.16 (#584): the plan of a remap. Formulas are rewritten in every dialect or
 * not at all, and what cannot be told safely is reported, never guessed.
 */
import type { ColumnInfo } from '../../../connections/drivers/driver.interface';
import { knectaValue, setKnectaValues } from '../../agent/osi/knecta-extensions';
import { columnSql, fieldsOnColumn, mentions, planFieldRemap } from '../field-remap';

type Obj = Record<string, any>;

const column = (name: string, dataType = 'numeric', extra: Partial<ColumnInfo> = {}): ColumnInfo => ({
  name,
  dataType,
  nativeType: dataType,
  isNullable: true,
  isPrimaryKey: false,
  ...extra,
});

const field = (name: string, expression = name, dataType = 'numeric', extra: Obj = {}) => {
  const out: Obj = { name, expression: { dialects: [{ dialect: 'ANSI_SQL', expression }] }, ...extra };
  setKnectaValues(out, { data_type: dataType, is_primary_key: false, sample_data: ['s1'] });
  return out;
};

const metric = (name: string, expression: string, more: Obj[] = []) => ({
  name,
  expression: { dialects: [{ dialect: 'ANSI_SQL', expression }, ...more] },
});

function doc(metrics: Obj[], ordersFields: Obj[] = [], datasetExtra: Obj = {}, moreDatasets: Obj[] = []) {
  return {
    semantic_model: [
      {
        name: 'm',
        datasets: [
          {
            name: 'orders',
            source: 'db.public.order_lines',
            fields: [field('amount'), field('order_id', 'order_id', 'integer'), ...ordersFields],
            ...datasetExtra,
          },
          { name: 'regions', source: 'db.public.regions', fields: [field('amount'), field('region_code', 'region_code', 'text')] },
          ...moreDatasets,
        ],
        relationships: [],
        metrics,
      },
    ],
  };
}

const LIVE = [column('amount_total'), column('order_id', 'integer'), column('Sales Region', 'text')];

function plan(
  document: unknown,
  to: ColumnInfo = column('amount_total'),
  options: { key?: string; live?: ColumnInfo[]; databaseType?: string | null } = {},
) {
  return planFieldRemap(document, {
    key: options.key ?? 'orders.amount',
    column: to,
    liveColumns: options.live ?? LIVE,
    databaseType: options.databaseType === undefined ? 'postgresql' : options.databaseType,
  });
}

const model = (d: Obj) => d.semantic_model[0];
const fieldOf = (d: Obj, dataset: string, name: string) =>
  model(d)
    .datasets.find((x: Obj) => x.name === dataset)
    .fields.find((f: Obj) => f.name === name);
const formulas = (d: Obj, name: string) => model(d).metrics.find((m: Obj) => m.name === name).expression.dialects.map((x: Obj) => x.expression);

describe('columnSql', () => {
  it('writes a name bare when the engine reads it as written', () => {
    expect(columnSql('amount_total', 'postgresql')).toBe('amount_total');
    expect(columnSql('AMOUNT', 'snowflake')).toBe('AMOUNT');
    expect(columnSql('Month_1', 'databricks')).toBe('Month_1');
    expect(columnSql('Mixed', null)).toBe('Mixed');
  });

  it('quotes a name the engine would read as another: folded case, space, reserved word, quote', () => {
    expect(columnSql('Month', 'postgresql')).toBe('"Month"');
    expect(columnSql('amount', 'snowflake')).toBe('"amount"');
    expect(columnSql('Sales Region', 'postgresql')).toBe('"Sales Region"');
    expect(columnSql('order', 'postgresql')).toBe('"order"');
    expect(columnSql('a"b', 'postgresql')).toBe('"a""b"');
  });

  it('uses backticks for Databricks, by engine or by dialect', () => {
    expect(columnSql('Sales Region', 'databricks')).toBe('`Sales Region`');
    expect(columnSql('Sales Region', 'postgresql', 'DATABRICKS')).toBe('`Sales Region`');
    expect(columnSql('a`b', 'databricks')).toBe('`a``b`');
  });
});

describe('mentions and fieldsOnColumn', () => {
  it('finds a whole name, quoted or not, without letter case', () => {
    expect(mentions('SUM(orders."Amount")', 'amount')).toBe(true);
    expect(mentions('SUM([orders].[amount])', 'orders')).toBe(true);
    expect(mentions('SUM(amount_total)', 'amount')).toBe(false);
    expect(mentions(undefined, 'amount')).toBe(false);
  });

  it('lists the other fields that read a column', () => {
    const own = field('a', 'shared');
    const ds = { fields: [own, field('b', '"SHARED"'), field('c', 'other'), field('d', 'shared + 1')] };
    expect(fieldsOnColumn(ds, 'shared', own)).toEqual(['b']);
  });
});

describe('planFieldRemap: the field', () => {
  it('changes the column and type, keeps the name, label, description and synonyms, and does not touch the input', () => {
    const extra = { label: 'Amount', description: 'Line amount', ai_context: { synonyms: ['value'] } };
    const input = doc([], [], {}, []);
    Object.assign(model(input).datasets[0].fields[0], extra);
    const before = JSON.stringify(input);

    const out = plan(input, column('amount_total', 'double precision', { isPrimaryKey: true }));

    const f = fieldOf(out.document, 'orders', 'amount');
    expect(f).toMatchObject({ name: 'amount', label: 'Amount', description: 'Line amount', ai_context: { synonyms: ['value'] } });
    expect(f.expression.dialects[0].expression).toBe('amount_total');
    expect(knectaValue(f, 'data_type')).toBe('double precision');
    expect(knectaValue(f, 'is_primary_key')).toBe(true);
    expect(out.fieldToEdit).toBe(false);
    expect(JSON.stringify(input)).toBe(before);
    // The other dataset's field of the same name is not touched
    expect(fieldOf(out.document, 'regions', 'amount').expression.dialects[0].expression).toBe('amount');
  });

  it('rewrites every plain dialect of the field, each in its own quoting', () => {
    const input = doc([]);
    model(input).datasets[0].fields[0].expression.dialects.push({ dialect: 'DATABRICKS', expression: '`amount`' });

    const out = plan(input, column('Amount Total'));

    expect(fieldOf(out.document, 'orders', 'amount').expression.dialects.map((d: Obj) => d.expression)).toEqual([
      '"Amount Total"',
      '`Amount Total`',
    ]);
  });

  it('reports a dialect that computes something from the old column, and leaves it as it is', () => {
    const input = doc([]);
    model(input).datasets[0].fields[0].expression.dialects.push({ dialect: 'SNOWFLAKE', expression: 'ROUND(amount, 2)' });

    const out = plan(input);

    expect(out.fieldToEdit).toBe(true);
    expect(fieldOf(out.document, 'orders', 'amount').expression.dialects[1].expression).toBe('ROUND(amount, 2)');
  });

  it('gives a field without an expression one on the new column', () => {
    const input = doc([]);
    delete model(input).datasets[0].fields[0].expression;

    const out = plan(input);

    expect(fieldOf(out.document, 'orders', 'amount').expression).toEqual({
      dialects: [{ dialect: 'ANSI_SQL', expression: 'amount_total' }],
    });
  });

  it('drops the samples only when the old column is still there (they are then another column)', () => {
    const renamed = plan(doc([]));
    expect(knectaValue(fieldOf(renamed.document, 'orders', 'amount'), 'sample_data')).toEqual(['s1']);

    const other = plan(doc([]), column('amount_total'), { live: [...LIVE, column('amount')] });
    expect(knectaValue(fieldOf(other.document, 'orders', 'amount'), 'sample_data')).toBeUndefined();
  });

  it('removes a pre-extension value from ai_context, which would otherwise win', () => {
    const input = doc([]);
    Object.assign(model(input).datasets[0].fields[0], { ai_context: { synonyms: ['x'], data_type: 'integer' } });

    const out = plan(input, column('amount_total', 'numeric'));

    const f = fieldOf(out.document, 'orders', 'amount');
    expect(f.ai_context).toEqual({ synonyms: ['x'] });
    expect(knectaValue(f, 'data_type')).toBe('numeric');
  });

  it('updates column_types of relationships that join on the field, only when the type changes', () => {
    const input = doc([]);
    const rel: Obj = { name: 'r', from: 'orders', to: 'regions', from_columns: ['order_id'], to_columns: ['region_code'] };
    setKnectaValues(rel, {
      column_types: { from_columns: { order_id: { data_type: 'integer' } }, to_columns: { region_code: { data_type: 'text' } } },
    });
    model(input).relationships.push(rel);

    const out = plan(input, column('order_no', 'bigint'), { key: 'orders.order_id', live: [column('order_no', 'bigint')] });

    expect(knectaValue(model(out.document).relationships[0], 'column_types')).toEqual({
      from_columns: { order_id: { data_type: 'bigint' } },
      to_columns: { region_code: { data_type: 'text' } },
    });
    expect(model(out.document).relationships[0].from_columns).toEqual(['order_id']);
  });

  it('sets the time flag when the new column is a date', () => {
    const out = plan(doc([]), column('placed_at', 'date'), { live: [column('placed_at', 'date')] });
    expect(fieldOf(out.document, 'orders', 'amount').dimension).toEqual({ is_time: true });
  });

  it('throws for a field that is not a plain column of the document', () => {
    expect(() => plan(doc([], [field('net', 'amount * 2')]), column('amount_total'), { key: 'orders.net' })).toThrow();
    expect(() => plan(doc([]), column('amount_total'), { key: 'orders.nothing' })).toThrow();
  });
});

describe('planFieldRemap: safe metric rewrites, in every dialect', () => {
  it('rewrites a qualified reference in all dialects and keeps the rest of the text', () => {
    const input = doc([
      metric('total', 'SUM(orders.amount) / NULLIF(SUM(regions.amount), 0)', [
        { dialect: 'SNOWFLAKE', expression: 'SUM(orders."amount") / NULLIF(SUM(regions."amount"), 0)' },
      ]),
    ]);

    const out = plan(input);

    expect(out.rewrittenMetrics).toEqual(['total']);
    expect(out.metricsToEdit).toEqual([]);
    expect(formulas(out.document, 'total')).toEqual([
      'SUM(orders.amount_total) / NULLIF(SUM(regions.amount), 0)',
      'SUM(orders.amount_total) / NULLIF(SUM(regions."amount"), 0)',
    ]);
  });

  it('reads the table name of the source as well as the dataset name, with or without schema', () => {
    const out = plan(doc([metric('a', 'SUM(order_lines.amount)'), metric('b', 'SUM(public.order_lines.amount)')]));
    expect(out.rewrittenMetrics).toEqual(['a', 'b']);
    expect(formulas(out.document, 'a')).toEqual(['SUM(order_lines.amount_total)']);
    expect(formulas(out.document, 'b')).toEqual(['SUM(public.order_lines.amount_total)']);
  });

  it('rewrites a bare column of a metric declared on the dataset, and leaves a metric of another dataset alone', () => {
    const input = doc([], [], { metrics: [metric('own', 'SUM(amount)')] });
    model(input).datasets[1].metrics = [metric('theirs', 'SUM(amount)')];

    const out = plan(input);

    expect(out.rewrittenMetrics).toEqual(['orders::own']);
    expect(model(out.document).datasets[0].metrics[0].expression.dialects[0].expression).toBe('SUM(amount_total)');
    expect(model(out.document).datasets[1].metrics[0].expression.dialects[0].expression).toBe('SUM(amount)');
    expect(out.metricsToEdit).toEqual([]);
  });

  it('never touches a string literal or a function of the same name', () => {
    const out = plan(doc([metric('t', "SUM(CASE WHEN orders.order_id = 1 AND 'orders.amount' <> '' THEN orders.amount END)")]));
    expect(formulas(out.document, 't')).toEqual([
      "SUM(CASE WHEN orders.order_id = 1 AND 'orders.amount' <> '' THEN orders.amount_total END)",
    ]);
  });

  it('quotes the new column where the engine needs it, in a form the metric parser reads back', () => {
    const out = plan(doc([metric('t', 'COUNT(orders.amount)')]), column('Sales Region', 'numeric'));
    expect(formulas(out.document, 't')).toEqual(['COUNT(orders."Sales Region")']);
  });

  it('rewrites a reference by field name once the column differs from it', () => {
    const input = doc([metric('t', 'SUM(orders.amount)')]);
    model(input).datasets[0].fields[0].expression.dialects[0].expression = 'amt';

    const out = plan(input, column('amount_total'), { live: [column('amount_total')] });

    expect(formulas(out.document, 't')).toEqual(['SUM(orders.amount_total)']);
  });

  it('leaves a formula that does not name the field out of both lists', () => {
    const out = plan(doc([metric('n', 'COUNT(orders.order_id)')]));
    expect(out).toMatchObject({ rewrittenMetrics: [], metricsToEdit: [] });
  });
});

describe('planFieldRemap: what cannot be told is reported and left as it is (needsEdit)', () => {
  const expectToEdit = (input: Obj, key: string, options: Parameters<typeof plan>[2] = {}, to = column('amount_total')) => {
    const before = formulas(input, key);
    const out = plan(input, to, options);
    expect(out.metricsToEdit).toEqual([key]);
    expect(out.rewrittenMetrics).toEqual([]);
    expect(formulas(out.document, key)).toEqual(before);
  };

  it('an unparsable formula that names the dataset and the column', () => {
    expectToEdit(doc([metric('odd', 'SUM(orders.amount) OVER (PARTITION BY orders.order_id)')]), 'odd');
  });

  it('an unparsable formula that names the column bare, in a model-level metric', () => {
    expectToEdit(doc([metric('median', 'PERCENTILE_CONT(0.5) WITHIN GROUP (ORDER BY amount)')]), 'median');
  });

  it('an unparsable formula without the old column name as a word is in neither list', () => {
    const out = plan(doc([metric('median', 'PERCENTILE_CONT(0.5) WITHIN GROUP (ORDER BY amount_net)')]));
    expect(out).toMatchObject({ rewrittenMetrics: [], metricsToEdit: [] });
  });

  it('one unreadable dialect keeps every dialect as it was (all or none)', () => {
    expectToEdit(
      doc([metric('mix', 'SUM(orders.amount)', [{ dialect: 'DATABRICKS', expression: 'SUM(`orders`.`amount`)' }])]),
      'mix',
    );
  });

  it('a bare column in a model-level metric: the dataset would be a guess', () => {
    expectToEdit(doc([metric('bare', 'SUM(amount)')]), 'bare');
  });

  it('two fields on the old column, named by the column: the formula does not say which field it means', () => {
    const input = doc([metric('two', 'SUM(orders.amount)')], [field('amount_again', 'amount')]);
    Object.assign(model(input).datasets[0].fields[0], { name: 'net_amount' });

    expectToEdit(input, 'two', { key: 'orders.net_amount' });
  });

  it('two fields on the old column, also when the remapped field is named like the column', () => {
    expectToEdit(doc([metric('two', 'SUM(orders.amount)')], [field('amount_again', 'amount')]), 'two');
  });

  it('a table shared by several datasets, referenced by the table name', () => {
    const shared = { name: 'refunds', source: 'db.public.order_lines', fields: [field('amount')] };
    expectToEdit(doc([metric('shared', 'SUM(order_lines.amount)')], [], {}, [shared]), 'shared');
  });

  it('by dataset name the shared table is not ambiguous', () => {
    const shared = { name: 'refunds', source: 'db.public.order_lines', fields: [field('amount')] };
    const out = plan(doc([metric('mine', 'SUM(orders.amount)'), metric('theirs', 'SUM(refunds.amount)')], [], {}, [shared]));
    expect(out.rewrittenMetrics).toEqual(['mine']);
    expect(formulas(out.document, 'theirs')).toEqual(['SUM(refunds.amount)']);
  });

  it('a bare date word that is also the column name', () => {
    const input = doc([], [field('month', 'month', 'integer')], { metrics: [metric('by', 'COUNT(DATE_TRUNC(month, orders.order_id))')] });

    const out = plan(input, column('month_no', 'integer'), { key: 'orders.month', live: [column('month_no', 'integer')] });

    expect(out.metricsToEdit).toEqual(['orders::by']);
    expect(model(out.document).datasets[0].metrics[0].expression.dialects[0].expression).toBe('COUNT(DATE_TRUNC(month, orders.order_id))');
  });

  it('a name that the warehouse may read as a column of its own', () => {
    const input = doc([metric('t', 'SUM(orders.amount)')]);
    model(input).datasets[0].fields[0].expression.dialects[0].expression = 'amt';

    // A live column is called like the field: `orders.amount` reads that column, not the field
    expectToEdit(input, 't', { live: [column('amount'), column('amount_total')] });
  });

  it('a new name the metric parser cannot read back (Databricks backticks)', () => {
    expectToEdit(doc([metric('t', 'SUM(orders.amount)')]), 't', { databaseType: 'databricks' }, column('Sales Region'));
  });
});
