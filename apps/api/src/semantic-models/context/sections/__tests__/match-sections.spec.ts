/**
 * SCE.4 (#1338): which tables a section names. The matcher is imported alone:
 * no database, no model.
 */
import { matchSections, type MatchableSection, type SectionVocabulary, type VocabularyTable } from '../match-sections';
import { modelVocabulary, selectionVocabulary } from '../section-vocabulary';

const table = (name: string, extra: Partial<VocabularyTable> = {}): VocabularyTable => ({
  sourceKey: 'ventas',
  database: 'tienda',
  schema: 'sales',
  table: name,
  columns: [{ name: 'status' }, { name: 'total_amount' }],
  ...extra,
});

/** Ten tables, so that naming a few is below the general share. */
const filler = Array.from({ length: 8 }, (_, i) => table(`relleno_${i}`));
const vocabulary: SectionVocabulary = [table('order_lines'), table('order'), ...filler];

const match = (text: string, tables: SectionVocabulary = vocabulary, extra: Partial<MatchableSection> = {}) =>
  matchSections([{ heading: null, text, ...extra }], tables)[0];
const named = (text: string, tables: SectionVocabulary = vocabulary) => match(text, tables).targets.map((t) => (t.column ? `${t.table}.${t.column}` : t.table));

describe('matchSections', () => {
  it.each([
    ['its name', 'Each ORDER_LINES row is one product.'],
    ['its name in any case', 'each Order_Lines row'],
    ['schema.table', 'from sales.order_lines;'],
    ['database.schema.table', 'from tienda.sales.order_lines;'],
    ['quoted parts', 'from "tienda"."sales"."order_lines"'],
    ['brackets and backticks', 'from [sales].[order_lines] and `sales`.`order_lines`'],
    ['an escaped underscore', 'the sales.order\\_lines table'],
  ])('finds a table by %s', (_how, text) => {
    expect(named(text)).toEqual(['order_lines']);
  });

  it.each([
    ['a longer word', 'the order_lines_old copy and preorder_lines'],
    ['a common word alone', 'we ship every order in a week'],
    ['a column alone', 'the status and the total_amount of it'],
  ])('finds nothing in %s', (_how, text) => {
    expect(match(text)).toEqual({ scope: 'general', targets: [] });
  });

  it('takes a common word with a schema or one of its columns', () => {
    expect(named('see sales.order')).toEqual(['order']);
    expect(named('ORDER.STATUS is a code')).toEqual(['order.status']);
  });

  it('takes a short name only with a schema or a column', () => {
    const tables = [table('po'), ...filler];
    expect(named('the po was sent', tables)).toEqual([]);
    expect(named('sales.po', tables)).toEqual(['po']);
    expect(named('po.total_amount', tables)).toEqual(['po.total_amount']);
  });

  it('counts how often each table and column is named, a table before its columns', () => {
    expect(match('order_lines, order_lines.status and order_lines.status. order_lines').targets).toEqual([
      { sourceKey: 'ventas', schema: 'sales', table: 'order_lines', matches: 2 },
      { sourceKey: 'ventas', schema: 'sales', table: 'order_lines', column: 'status', matches: 2 },
    ]);
  });

  it('adds the tables of the heading that the text does not name', () => {
    expect(match('one row per product', vocabulary, { heading: 'Manual > order_lines' }).targets).toEqual([expect.objectContaining({ table: 'order_lines', matches: 1 })]);
  });

  it('a section that names more than 40% of the tables is general, one that names one table never is', () => {
    const five = ['aaaa_1', 'bbbb_2', 'cccc_3', 'dddd_4', 'eeee_5'].map((n) => table(n));
    expect(match('aaaa_1 bbbb_2', five).scope).toBe('targeted');
    expect(match('aaaa_1 bbbb_2 cccc_3', five)).toEqual({ scope: 'general', targets: [] });
    expect(match('aaaa_1', [five[0]]).scope).toBe('targeted');
    expect(match('aaaa_1', five.slice(0, 2)).scope).toBe('targeted');
    expect(match('aaaa_1 bbbb_2', five.slice(0, 2)).scope).toBe('general');
  });

  it('a typed note is general, and so is everything without tables', () => {
    expect(match('order_lines', vocabulary, { kind: 'text' })).toEqual({ scope: 'general', targets: [] });
    expect(match('order_lines', [])).toEqual({ scope: 'general', targets: [] });
  });

  it('targets the same table name in both sources, and the one that the database or schema names', () => {
    const two = [table('pedidos'), table('pedidos', { sourceKey: 'soporte', database: 'mesa' }), table('pedidos', { sourceKey: 'archivo', schema: 'archive' }), ...filler];
    const sources = (text: string) => match(text, two).targets.map((t) => `${t.sourceKey}.${t.schema}`);
    expect(sources('pedidos')).toEqual(['ventas.sales', 'soporte.sales', 'archivo.archive']);
    expect(sources('sales.pedidos')).toEqual(['ventas.sales', 'soporte.sales']);
    expect(sources('mesa.sales.pedidos')).toEqual(['soporte.sales']);
    expect(sources('archive.pedidos')).toEqual(['archivo.archive']);
  });

  it('reads characters of a regular expression in a name as themselves', () => {
    const odd = [table('cost$(usd)+'), table('a.b*c[1]'), table('año ventas'), ...filler];
    expect(named('the cost$(usd)+ sheet', odd)).toEqual(['cost$(usd)+']);
    expect(named('costXusd and cost$usd', odd)).toEqual([]);
    expect(named('see a.b*c[1] here', odd)).toEqual(['a.b*c[1]']);
    expect(named('aXbbbc1', odd)).toEqual([]);
    // Any white space stands for a space of a name
    expect(named('el AÑO\n  VENTAS', odd)).toEqual(['año ventas']);
  });

  it('takes the longest name that stands there', () => {
    const tables = [table('returns'), table('returns desk'), ...filler];
    expect(named('ask the returns desk', tables)).toEqual(['returns desk']);
    expect(named('two returns today', tables)).toEqual(['returns']);
  });

  describe('a table of the schema that is not in the run (SCE.5)', () => {
    const tables: SectionVocabulary = [...vocabulary, table('salaries', { notInRun: true, columns: [] }), table('customers', { notInRun: true, columns: [] })];
    const general = { scope: 'general', targets: [] };

    it.each([
      ['written as an identifier', 'The amounts of SALARIES are monthly.'],
      ['with its schema', 'see sales.salaries for the rest'],
      ['in quotes', 'the `salaries` of a person'],
      ['as a heading', '## salaries\n\nOne row per person.'],
      ['as a cell', '| salaries | amount | monthly |'],
      ['called a table', 'the table salaries is closed'],
    ])('a section that names only it, %s, is not for this run', (_how, text) => {
      expect(match(text, tables)).toEqual({ ...general, notInRun: true });
    });

    it('a word of a sentence that happens to be its name leaves the section general', () => {
      expect(match('We never discuss salaries with customers.', tables)).toEqual(general);
    });

    it('a section that also names a table of the run is about that one only', () => {
      const both = match('ORDER_LINES and SALARIES', tables);
      expect(both.notInRun).toBeUndefined();
      expect(both).toMatchObject({ scope: 'targeted', targets: [{ table: 'order_lines' }] });
      expect(both.targets).toHaveLength(1);
    });
  });

  it('5,000 sections against 2,000 tables are matched in little time', () => {
    const many = Array.from({ length: 2_000 }, (_, i) => table(`tabla_${i}`));
    const sections = Array.from({ length: 5_000 }, (_, i) => ({ heading: null, text: `${'relleno de texto '.repeat(60)}tabla_${i % 2_000}.status` }));
    const started = performance.now();
    const matches = matchSections(sections, many);
    // Well under a second on a developer machine; the limit is for a slow runner
    expect(performance.now() - started).toBeLessThan(10_000);
    expect(matches.every((m) => m.scope === 'targeted' && m.targets.length === 1)).toBe(true);
  }, 30_000);
});

describe('the vocabulary', () => {
  it('of a selection: the tables and their columns', () => {
    const [only] = selectionVocabulary([{ sourceKey: 'ventas', database: 'tienda', schema: 'sales', table: 'pedidos', columns: ['id'] }]);
    expect(only).toEqual({ sourceKey: 'ventas', database: 'tienda', schema: 'sales', table: 'pedidos', columns: [{ name: 'id' }] });
  });

  const source = { key: 'ventas', database: 'tienda' };
  const model = {
    version: '0.1.1',
    semantic_model: [
      {
        name: 'm',
        datasets: [
          { name: 'compras_del_cliente', source: 'tienda.sales.pedidos', fields: [{ name: 'importe_total', expression: { dialects: [{ dialect: 'ANSI_SQL', expression: 'total_amount' }] } }] },
          { name: 'ventas_netas', source: 'select 1 from sales.pedidos', fields: [] },
          ...filler.map((f) => ({ name: f.table, source: `tienda.sales.${f.table}` })),
        ],
      },
    ],
  };

  it('of a model: datasets and fields by their names and columns, a query dataset under (query)', () => {
    const words = modelVocabulary(model, [source] as any);
    const tables = (text: string) => match(text, words).targets.map((t) => [t.schema, t.table, t.column]);
    expect(tables('Las compras_del_cliente.importe_total')).toEqual([['sales', 'pedidos', 'total_amount']]);
    expect(tables('pedidos.total_amount')).toEqual([['sales', 'pedidos', 'total_amount']]);
    expect(tables('ventas_netas')).toEqual([['(query)', 'ventas_netas', undefined]]);
  });

  it('of a model with no readable document: empty', () => {
    expect(modelVocabulary(null, [source] as any)).toEqual([]);
  });
});
