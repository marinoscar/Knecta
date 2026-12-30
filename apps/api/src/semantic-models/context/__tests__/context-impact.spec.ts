import { runToEnd } from '../../../common/utils/yield-to-event-loop';
import { differingSections, partChanges, TouchableModel, type ComparedPart } from '../context-impact';
import { sectionMatcher } from '../sections/match-sections';
import { modelVocabulary } from '../sections/section-vocabulary';

const note = (text: string, id: string | null = null, title = ''): ComparedPart => ({ id, kind: 'text', title, text, pageStarts: null });
const file = (title: string, text: string, id: string | null = null): ComparedPart => ({ id, kind: 'file', title, text, pageStarts: null });
const kinds = (before: ComparedPart[], after: ComparedPart[]) => partChanges(before, after).map((c) => c.kind);

describe('what a person did to the parts (SCE.7, #1341)', () => {
  it('says nothing for the same parts, also in another order', () => {
    const parts = [note('A year starts in July.', 'n1'), file('dictionary.md', '# Orders', 'f1'), file('rules.md', '# Rules', 'f2')];
    expect(kinds(parts, [...parts])).toEqual([]);
    expect(kinds(parts, [parts[2], parts[0], parts[1]])).toEqual([]);
  });

  it('knows a note or file that was sent again without its id', () => {
    const before = [note('Net of refunds.', 'n1'), file('Dictionary.md', 'x', 'f1')];
    expect(kinds(before, [note('Net of refunds.'), file('Dictionary.md', 'x')])).toEqual([]);
  });

  it('tells an added, changed and removed note', () => {
    const before = [note('one', 'n1'), note('two', 'n2')];
    expect(kinds(before, [note('one!', 'n1'), note('three')])).toEqual(['note_changed', 'note_added', 'note_removed']);
  });

  it('takes a file with the name of a removed one, without case, as its replacement', () => {
    const [change, ...rest] = partChanges([file('Dictionary.MD', 'old', 'f1')], [file('  dictionary.md ', 'new')]);
    expect(rest).toEqual([]);
    expect(change).toMatchObject({ kind: 'file_replaced', before: { id: 'f1' }, after: { text: 'new' } });
  });

  it('tells an added and a removed file apart when the names differ', () => {
    expect(kinds([file('a.md', 'x', 'f1')], [file('b.md', 'x')])).toEqual(['file_added', 'file_removed']);
  });

  it('pairs the file it is before another one of the same name', () => {
    const before = [file('a.md', 'first', 'f1'), file('a.md', 'second', 'f2')];
    expect(kinds(before, [file('a.md', 'second')])).toEqual(['file_removed']);
    expect(partChanges(before, [file('a.md', 'second')])[0].before).toMatchObject({ id: 'f1' });
  });

  it('never takes a note for a file, also not under the same id', () => {
    expect(kinds([note('x', 'p1', 'a.md')], [file('a.md', 'x', 'p1')])).toEqual(['file_added', 'note_removed']);
  });
});

const dataset = (name: string, table: string) => ({ name, source: `db.shop.${table}`, fields: [{ name: 'id' }] });
const metric = (name: string, expression: string) => ({ name, expression: { dialects: [{ dialect: 'ANSI_SQL', expression }] } });
const SOURCES = [{ key: 'main', connectionId: 'c1', databaseName: 'db' }];
const model = (names: Record<string, string> = { orders: 'fact_orders', customers: 'dim_customers' }) => ({
  semantic_model: [
    {
      name: 'shop',
      datasets: Object.entries(names).map(([name, table]) => dataset(name, table)),
      metrics: [
        metric('revenue', `SUM(${Object.keys(names)[0]}.amount)`),
        metric('buyers', 'COUNT(customers.id)'),
      ],
    },
  ],
});

/** As the service does: match the sections that differ and ask the model what they touch. */
function touched(before: ComparedPart | null, after: ComparedPart | null, document: unknown = model()) {
  const [change] = partChanges(before ? [before] : [], after ? [after] : []);
  if (!change) return null;
  const match = sectionMatcher(modelVocabulary(document, SOURCES));
  return new TouchableModel(document, SOURCES).touchedBy(runToEnd(differingSections(change)).map((s) => match(s)));
}

const dictionary = (orders: string, customers = 'One row for each buyer.') =>
  `## Table fact_orders\n\n${orders}\n\n## Table dim_customers\n\n${customers}\n`;
const everything = { everything: true, datasets: ['orders', 'customers'], metrics: ['revenue', 'buyers'] };

describe('the sections that differ and what they touch (SCE.7, #1341)', () => {
  const stored = file('dictionary.md', dictionary('Amounts are in US dollars.'), 'f1');
  const changedTo = (text: string) => file('dictionary.md', text, 'f1');

  it('names only the datasets of the changed section, and the metrics that use one', () => {
    expect(touched(stored, changedTo(dictionary('Amounts are in cents.')))).toEqual({ everything: false, datasets: ['orders'], metrics: ['revenue'] });
    expect(touched(stored, changedTo(dictionary('Amounts are in US dollars.', 'One row for each account.')))).toEqual({
      everything: false,
      datasets: ['customers'],
      metrics: ['buyers'],
    });
  });

  it('counts the sections of the old text too: what a section no longer says about a table', () => {
    const next = `## Table dim_customers\n\nOne row for each buyer.\n`;
    expect(touched(stored, changedTo(next))).toMatchObject({ datasets: ['orders'] });
  });

  it('touches nothing for white space, a blank line or a page break', () => {
    const next = `\n\n${dictionary('Amounts are  in US dollars.').replace('\n\n## Table dim', '\n\n\f\n## Table dim')}`;
    expect(touched(stored, changedTo(next))).toEqual({ everything: false, datasets: [], metrics: [] });
  });

  it('takes every section of an added and of a removed file', () => {
    const both = { everything: false, datasets: ['orders', 'customers'], metrics: ['revenue', 'buyers'] };
    expect(touched(null, stored)).toEqual(both);
    expect(touched(stored, null)).toEqual(both);
  });

  it('says everything for a note, whatever it names', () => {
    expect(touched(note('fact_orders is old.', 'n1'), note('fact_orders is new.', 'n1'))).toEqual(everything);
    expect(touched(null, note('Never mind.'))).toEqual(everything);
  });

  it('says everything for a section about no table in particular', () => {
    expect(touched(null, file('rules.md', '## Year\n\nIt starts in October.\n'))).toEqual(everything);
  });

  it('touches nothing for a section about a table that the model does not have', () => {
    const match = sectionMatcher([
      ...modelVocabulary(model(), SOURCES),
      { sourceKey: null, database: 'db', schema: 'shop', table: 'fact_shipments', columns: [], notInRun: true },
    ]);
    const [change] = partChanges([], [file('shipments.md', '## Table fact_shipments\n\nOne row for each parcel.\n')]);
    const matches = runToEnd(differingSections(change)).map((s) => match(s));
    expect(matches).toEqual([expect.objectContaining({ notInRun: true })]);
    expect(new TouchableModel(model(), SOURCES).touchedBy(matches)).toEqual({ everything: false, datasets: [], metrics: [] });
  });

  it('finds a renamed dataset by its table and names it as it is now', () => {
    const renamed = model({ pedidos: 'fact_orders', customers: 'dim_customers' });
    expect(touched(stored, changedTo(dictionary('Amounts are in cents.')), renamed)).toEqual({ everything: false, datasets: ['pedidos'], metrics: ['revenue'] });
  });

  it('names both datasets on one table, and a query dataset by its own name', () => {
    const two = model({ orders: 'fact_orders', orders_copy: 'fact_orders', customers: 'dim_customers' });
    expect(touched(stored, changedTo(dictionary('Amounts are in cents.')), two)).toMatchObject({ datasets: ['orders', 'orders_copy'] });
    const query = {
      semantic_model: [{ name: 'shop', datasets: [dataset('customers', 'dim_customers'), { name: 'big_orders', source: 'SELECT 1 AS id', fields: [] }] }],
    };
    expect(touched(null, file('a.md', '## big_orders\n\nOnly the large ones of big_orders.\n'), query)).toMatchObject({ datasets: ['big_orders'] });
  });

  it('puts the changes together in the order of the model, everything winning', () => {
    const touchable = new TouchableModel(model(), SOURCES);
    const of = (datasets: string[], all = false) => ({ everything: all, datasets, metrics: [] });
    expect(touchable.all([of(['customers']), of(['orders', 'customers'])])).toEqual({ everything: false, datasets: ['orders', 'customers'], metrics: ['revenue', 'buyers'] });
    expect(touchable.all([of(['customers']), of([], true)])).toEqual(everything);
    expect(touchable.all([])).toEqual({ everything: false, datasets: [], metrics: [] });
  });
});
