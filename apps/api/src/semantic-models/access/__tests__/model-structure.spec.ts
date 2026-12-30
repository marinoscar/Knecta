/**
 * ACC.5 (#1379): what of a model a person may change without its connection.
 * Texts and names; everything else, an unknown key too, is structure.
 */
import { setKnectaValues } from '../../agent/osi/knecta-extensions';
import type { ElementProposal } from '../../elements/element-document';
import { planElementReplace } from '../../elements/element-replace';
import type { RunSource } from '../../sources/run-sources';
import { AI_CONTEXT_TEXT_KEYS, TEXT_KEYS, sourcesOfChange, structureChanges } from '../model-structure';

type Obj = Record<string, any>;

const SOURCES: RunSource[] = [
  { key: 'sales', connectionId: 'c-1', databaseName: 'db', dbType: 'postgresql' },
  { key: 'support', connectionId: 'c-2', databaseName: 'help', dbType: 'postgresql' },
];
const ONE = SOURCES.slice(0, 1);

const expr = (expression: string) => ({ dialects: [{ dialect: 'ANSI_SQL', expression }] });
const field = (name: string, column = name): Obj => ({ name, expression: expr(column), label: name, description: `About ${name}` });

function model(): Obj {
  const orders: Obj = { name: 'orders', source: 'db.public.orders', primary_key: ['id'], description: 'Orders', fields: [field('id'), field('customer_id'), field('amount', 'amt')], metrics: [{ name: 'biggest', expression: expr('MAX(amt)') }] };
  const customers: Obj = { name: 'customers', source: 'db.public.customers', primary_key: ['id'], fields: [field('id'), field('city')] };
  const tickets: Obj = { name: 'tickets', source: 'help.public.tickets', primary_key: ['id'], fields: [field('id'), field('customer_id')] };
  setKnectaValues(orders, { source_key: 'sales', label: 'Orders', domain: 'Sales' });
  setKnectaValues(customers, { source_key: 'sales' });
  setKnectaValues(tickets, { source_key: 'support' });
  setKnectaValues(orders.fields[2], { data_type: 'numeric' });
  return {
    version: '0.1.1',
    semantic_model: [
      {
        name: 'shop',
        description: 'A shop',
        ai_context: { instructions: 'Net of tax' },
        datasets: [orders, customers, tickets],
        relationships: [
          { name: 'orders_customers', from: 'orders', to: 'customers', from_columns: ['customer_id'], to_columns: ['id'] },
          { name: 'tickets_customers', from: 'tickets', to: 'customers', from_columns: ['customer_id'], to_columns: ['id'] },
        ],
        metrics: [{ name: 'revenue', expression: expr('SUM(orders.amt)'), description: 'Money in' }],
      },
    ],
  };
}

const defOf = (doc: Obj) => doc.semantic_model[0];
const edited = (change: (def: Obj, doc: Obj) => void, from: Obj = model()): Obj => {
  const doc = structuredClone(from);
  change(defOf(doc), doc);
  return doc;
};
const changes = (after: unknown, before: unknown = model(), sources = SOURCES) => structureChanges({ document: before, rejected: [] }, { document: after, rejected: [] }, sources);
const about = (after: unknown, before: unknown = model()) => {
  const sides = [before, after].map((document) => ({ document, rejected: [] }));
  return [...new Set(changes(after, before).flatMap((c) => sourcesOfChange(c, sides, SOURCES)))].sort();
};

describe('texts', () => {
  it('the list of text keys is the one of the design', () => {
    expect(TEXT_KEYS).toEqual({
      model: { own: ['name', 'description'], knecta: ['domains'] },
      dataset: { own: ['description', 'label'], knecta: ['label', 'domain', 'domain_reason'] },
      field: { own: ['label', 'description'], knecta: ['number_format'] },
      relationship: { own: ['description'], knecta: [] },
      metric: { own: ['description'], knecta: ['label', 'number_format'] },
    });
    expect(AI_CONTEXT_TEXT_KEYS).toEqual(['instructions', 'synonyms', 'examples']);
  });

  it.each<[string, (def: Obj) => void]>([
    ['nothing', () => undefined],
    ['the name and description of the model', (d) => Object.assign(d, { name: 'store', description: 'x' })],
    ['the instructions of the model, as a text', (d) => (d.ai_context = 'Read carefully')],
    ['the domains', (d) => setKnectaValues(d, { domains: [{ name: 'Sales' }] })],
    ['the label, domain and description of a dataset', (d) => (setKnectaValues(d.datasets[0], { label: 'Purchases', domain: undefined, domain_reason: 'r' }), delete d.datasets[0].description)],
    ['the label, description and synonyms of a field', (d) => Object.assign(d.datasets[0].fields[2], { label: 'Net', description: 'n', ai_context: { synonyms: ['total'], examples: ['1'] } })],
    ['the first text of a dataset without an extension', (d) => (d.datasets[1].ai_context = { instructions: 'i' })],
    ['the texts of a relationship and of a metric', (d) => (Object.assign(d.relationships[0], { description: 'd', ai_context: { instructions: 'i' } }), Object.assign(d.metrics[0], { description: 'd', ai_context: 'i' }))],
    ['the order of the lists', (d) => (d.datasets.reverse(), d.datasets[2].fields.reverse())],
  ])('may change: %s', (_name, change) => {
    expect(changes(edited(change))).toEqual([]);
  });

  it('a first text of an element whose extension holds texts only is no structure either', () => {
    const before = edited((d) => delete d.datasets[1].custom_extensions);
    expect(changes(edited((d) => setKnectaValues(d.datasets[1], { label: 'Clients' }), before), before)).toEqual([]);
  });

  it('values that an older document has in another place are the same values', () => {
    const before = edited((d) => {
      d.datasets[0].fields[2].custom_extensions = undefined;
      d.datasets[0].fields[2].ai_context = { data_type: 'numeric', synonyms: ['a'] };
    });
    expect(changes(model(), before)).toEqual([]);
  });
});

describe('structure', () => {
  it.each<[string, (def: Obj, doc: Obj) => void, string[]]>([
    ['a new dataset', (d) => d.datasets.push({ name: 'refunds', source: 'db.public.refunds', custom_extensions: d.datasets[0].custom_extensions, fields: [] }), ['sales']],
    ['a new field', (d) => d.datasets[0].fields.push(field('secret')), ['sales']],
    ['a new field of the other source', (d) => d.datasets[2].fields.push(field('subject')), ['support']],
    ['a removed field', (d) => d.datasets[0].fields.pop(), ['sales']],
    ['a new relationship between the sources', (d) => d.relationships.push({ name: 'r', from: 'orders', to: 'tickets', from_columns: ['id'], to_columns: ['id'] }), ['sales', 'support']],
    ['a new metric', (d) => d.metrics.push({ name: 'm', expression: expr('COUNT(tickets.id)') }), ['support']],
    ['a metric whose datasets cannot be told', (d) => d.metrics.push({ name: 'm', expression: expr('SUM(amt)') }), ['sales', 'support']],
    ['a metric that reads something else in a dialect', (d) => d.metrics[0].expression.dialects.push({ dialect: 'SNOWFLAKE', expression: 'SUM(orders.secret)' }), ['sales']],
    ['a metric with a query in it', (d) => (d.metrics[0].expression = expr('SUM(orders.amt) + (SELECT 1)')), ['sales', 'support']],
    ['another source', (d) => (d.datasets[0].source = 'db.public.payroll'), ['sales']],
    ['another source key', (d) => setKnectaValues(d.datasets[0], { source_key: 'support' }), ['sales', 'support']],
    ['a query in place of a table', (d) => (setKnectaValues(d.datasets[0], { source_kind: 'query', source_keys: ['sales'] }), (d.datasets[0].source = 'SELECT 1')), ['sales']],
    ['another expression', (d) => (d.datasets[0].fields[2].expression = expr('secret')), ['sales']],
    ['an expression of another dialect', (d) => d.datasets[0].fields[2].expression.dialects.push({ dialect: 'SNOWFLAKE', expression: 'secret' }), ['sales']],
    ['no expression, so that the name is the column', (d) => delete d.datasets[0].fields[2].expression, ['sales']],
    ['another primary key', (d) => (d.datasets[1].primary_key = ['city']), ['sales']],
    ['unique keys', (d) => (d.datasets[1].unique_keys = [['city']]), ['sales']],
    ['the columns of a join', (d) => (d.relationships[1].from_columns = ['id']), ['sales', 'support']],
    ['an unknown key of a field', (d) => (d.datasets[0].fields[0].hint = 'x'), ['sales']],
    ['an unknown key of ai_context', (d) => (d.datasets[0].fields[0].ai_context = { lookup: 'x' }), ['sales']],
    ['an unknown Knecta value', (d) => setKnectaValues(d.datasets[0].fields[0], { read_as: 'x' }), ['sales']],
    ['the type of a field', (d) => setKnectaValues(d.datasets[0].fields[2], { data_type: 'text' }), ['sales']],
    ['the extension of another vendor', (d) => (d.datasets[0].custom_extensions = [...d.datasets[0].custom_extensions, { vendor_name: 'DBT', data: '{}' }]), ['sales']],
    ['an unknown key of the model', (d) => (d.settings = 1), ['sales', 'support']],
    ['an unknown key of the document', (_d, doc) => (doc.imports = []), ['sales', 'support']],
    ['a second model', (_d, doc) => doc.semantic_model.push({ name: 'x', datasets: [] }), ['sales', 'support']],
    ['a field without a name', (d) => d.datasets[0].fields.push({ expression: expr('secret') }), ['sales', 'support']],
    ['a second field with the same name', (d) => d.datasets[0].fields.push(field('id', 'secret')), ['sales', 'support']],
    ['fields that are no list', (d) => (d.datasets[1].fields = { city: 'x' }), ['sales']],
  ])('may not change: %s', (_name, change, sources) => {
    expect(changes(edited(change))).not.toEqual([]);
    expect(about(edited(change))).toEqual(sources);
  });

  it('a document that goes, or was not there', () => {
    expect(about(null)).toEqual(['sales', 'support']);
    expect(about(model(), null)).not.toEqual([]);
  });

  it('a dataset that does not say its source concerns every source', () => {
    const change = (d: Obj) => d.datasets.push({ name: 'x', source: 'elsewhere.a.b', fields: [] });
    expect(about(edited(change))).toEqual(['sales', 'support']);
  });
});

describe('a new name', () => {
  const renamed = (kind: 'dataset' | 'field', key: string, name: string, from = model()) => {
    const parts = key.split('.');
    const dataset = defOf(from).datasets.find((d: Obj) => d.name === parts[0]);
    const fragment = kind === 'dataset' ? dataset : dataset.fields.find((f: Obj) => f.name === parts[1]);
    return planElementReplace(from, kind, key, { ...fragment, name }, 'postgresql').document as Obj;
  };

  it('of a dataset, with every reference to it and texts changed at the same time', () => {
    const after = edited((d) => (d.datasets[0].description = 'new'), renamed('dataset', 'orders', 'purchases'));
    expect(defOf(after).metrics[0].expression.dialects[0].expression).toBe('SUM(purchases.amt)');
    expect(changes(after)).toEqual([]);
  });

  it('of a field, of two at once, and of a field of a renamed dataset', () => {
    const one = renamed('field', 'orders.customer_id', 'buyer');
    expect(defOf(one).relationships[0].from_columns).toEqual(['buyer']);
    expect(changes(one)).toEqual([]);
    expect(changes(renamed('field', 'orders.id', 'order_no', one))).toEqual([]);
    expect(changes(renamed('dataset', 'orders', 'purchases', one))).toEqual([]);
  });

  it('of a relationship and of a metric', () => {
    expect(changes(edited((d) => ((d.relationships[0].name = 'buys'), (d.metrics[0].name = 'income'), (d.datasets[0].metrics[0].name = 'top'))))).toEqual([]);
  });

  it('of a field whose name was its column needs the old column', () => {
    const before = edited((d) => delete d.datasets[1].fields[1].expression);
    expect(changes(edited((d) => (d.datasets[1].fields[1].name = 'town'), before), before)).not.toEqual([]);
    expect(changes(edited((d) => (d.datasets[1].fields[1] = field('town', 'city')), before), before)).toEqual([]);
  });

  it('is structure when a reference is not followed', () => {
    expect(changes(edited((d) => (d.datasets[0].name = 'purchases')))).not.toEqual([]);
  });

  it('is structure when something in the model reads that name already', () => {
    const before = edited((d) => d.metrics.push({ name: 'old', expression: expr('SUM(payroll.salary)') }));
    expect(changes(renamed('dataset', 'orders', 'payroll', before), before)).toEqual([{ kind: 'dataset', key: 'payroll', change: 'renamed', datasets: null }]);
    expect(changes(renamed('dataset', 'orders', 'purchases', before), before)).toEqual([]);
  });

  it('is structure when an element the model keeps has that name', () => {
    const rejected: ElementProposal[] = [{ kind: 'field', key: 'payroll.salary', dataset: 'payroll', index: 0, fragment: field('salary') }];
    const after = renamed('dataset', 'orders', 'payroll');
    expect(structureChanges({ document: model(), rejected }, { document: after, rejected: [] }, SOURCES)).not.toEqual([]);
    const relationship: ElementProposal = { kind: 'relationship', key: 'r', index: 0, fragment: { name: 'r', from: 'orders', to: 'customers', from_columns: ['code'], to_columns: ['id'] } };
    const code = renamed('field', 'orders.amount', 'code');
    expect(structureChanges({ document: model(), rejected: [relationship] }, { document: code, rejected: [] }, SOURCES)).not.toEqual([]);
  });

  describe('of a field, to a name that a formula has', () => {
    const metric = (expression: string, dataset?: string): ElementProposal => ({ kind: 'metric', key: dataset ? `${dataset}.m` : 'm', dataset, index: 0, fragment: { name: 'm', expression: expr(expression) } });
    const computed = (expression: string, dataset = 'orders'): ElementProposal => ({ kind: 'field', key: `${dataset}.calc`, dataset, index: 0, fragment: { name: 'calc', expression: expr(expression) } });
    const inside = (fragment: Obj): ElementProposal => ({ kind: 'dataset', key: 'old', index: 0, fragment: { name: 'old', source: 'db.public.old', fields: [], ...fragment } });
    /** `orders.amount` becomes `total`, with the element in the model and with the model keeping it. */
    const renamedBeside = (e: ElementProposal) => {
      const before = edited((d) => {
        const parent = e.dataset ? d.datasets.find((x: Obj) => x.name === e.dataset) : d;
        const at = `${e.kind}s`;
        parent[at] = [...(parent[at] ?? []), e.fragment];
      });
      const beside = (document: Obj, rejected: ElementProposal[]) =>
        structureChanges({ document, rejected }, { document: renamed('field', 'orders.amount', 'total', document), rejected }, SOURCES);
      return [beside(before, []), beside(model(), [e])];
    };
    const change = { kind: 'field', key: 'orders.total', change: 'renamed', datasets: null };

    it.each<[string, ElementProposal]>([
      ['a metric', metric('SUM(orders.total)')],
      ['a quoted name in other letters', metric('SUM("Orders"."TOTAL")')],
      ['a metric without the dataset', metric('SUM(total)')],
      ['a metric of a dataset', metric('MAX(total)', 'orders')],
      ['a qualifier that is no dataset', metric('SUM(sales_orders.total)')],
      ['a condition', metric('COUNT(orders.id) FILTER (WHERE orders.total > 0)')],
      ['a name of three parts', metric('SUM(public.orders.total)')],
      ['a metric that cannot be read and has the name', metric('SUM(orders.id) + (SELECT MAX(total) FROM x)')],
      ['the same in backticks', metric('SUM(`orders`.`Total`)')],
      ['a computed field', computed('total * 2')],
      ['a computed field that names the dataset', computed('COALESCE(orders."total", 0)')],
      ['a computed field that cannot be read and has the name', computed('SUM(total) OVER ()')],
      ['a rejected dataset with a metric', inside({ metrics: [{ name: 'm', expression: expr('SUM(orders.total)') }] })],
    ])('is structure: %s', (_name, element) => {
      for (const found of renamedBeside(element)) expect(found).toEqual([change]);
    });

    it.each<[string, ElementProposal]>([
      ['the column of another dataset', metric('SUM(customers.total)')],
      ['a longer name', metric('SUM(orders.total_net) + SUM(orders.subtotal)')],
      ['a text', metric("COUNT(CASE WHEN orders.id = 'total' THEN 1 END)")],
      ['a computed field of another dataset', computed('total * 2', 'customers')],
      ['a metric that cannot be read, without the name', metric('SUM(orders.id) + (SELECT MAX(total_net) FROM x)')],
      ['a computed field that cannot be read, without the name', computed('EXTRACT(YEAR FROM id)')],
      ['a window function, without the name', computed('SUM(id) OVER ()')],
      ['a computed field that reads something else', computed('total_net * 2')],
    ])('is a name only: %s', (_name, element) => {
      for (const found of renamedBeside(element)) expect(found).toEqual([]);
    });

    it('is structure also when the name is that of its own column', () => {
      expect(changes(renamed('field', 'orders.amount', 'amt'))).toEqual([{ ...change, key: 'orders.amt' }]);
    });

    it('a name with a quote in it is not looked for in a formula that cannot be read', () => {
      const before = edited((d) => d.metrics.push(metric('SUM(orders.id) + (SELECT 1)').fragment));
      const after = edited((d) => Object.assign(d.datasets[0].fields[2], { name: 'a"b' }), before);
      expect(changes(after, before)).toContainEqual({ ...change, key: 'orders.a"b' });
    });
  });

  it('two datasets that trade their names are not two names', () => {
    const after = edited((d) => ([d.datasets[0].name, d.datasets[1].name] = ['customers', 'orders']));
    expect(changes(after)).not.toEqual([]);
  });
});

describe('what the model keeps of a rejected element', () => {
  const kept = (fragment: Obj, over: Partial<ElementProposal> = {}): ElementProposal => ({ kind: 'field', key: 'orders.note', dataset: 'orders', index: 3, fragment, ...over });
  const rejected = (before: ElementProposal[], after: ElementProposal[], document: Obj = model()) => structureChanges({ document: model(), rejected: before }, { document, rejected: after }, SOURCES);

  it('may go, get other texts, and move with its dataset', () => {
    const note = kept(field('note'));
    expect(rejected([note], [])).toEqual([]);
    expect(rejected([note], [kept({ ...field('note'), description: 'x' }, { index: 0 })])).toEqual([]);
    const moved = planElementReplace(model(), 'dataset', 'orders', { ...defOf(model()).datasets[0], name: 'purchases' }, 'postgresql').document;
    expect(rejected([note], [kept(field('note'), { key: 'purchases.note', dataset: 'purchases' })], moved)).toEqual([]);
  });

  it('may not be another element, or one that was not there', () => {
    expect(rejected([kept(field('note'))], [kept(field('note', 'secret'))])).toHaveLength(1);
    expect(rejected([], [kept(field('note'))])).toHaveLength(1);
    expect(rejected([kept(field('note'))], [kept(field('note'), { key: 'customers.note', dataset: 'customers' })])).toHaveLength(1);
    const dataset = (fields: Obj[]) => kept({ name: 'x', source: 'db.public.x', fields }, { kind: 'dataset', key: 'x', dataset: undefined });
    expect(rejected([dataset([field('a')])], [dataset([field('a'), field('b')])])).toHaveLength(1);
  });
});

it('a model with one source has every change on it', () => {
  const after = edited((d) => (d.datasets[2].source = 'x'));
  const [change] = changes(after, model(), ONE);
  expect(sourcesOfChange(change, [{ document: after, rejected: [] }], ONE)).toEqual(['sales']);
});
