/** OD.4 (#572): every finding of the source warehouse layer, on the fixture ontology. */
import { createHash } from 'crypto';
import { computeSchemaDrift } from '../../../semantic-models/regeneration/schema-drift';
import { runModelChecks } from '../checks/model-checks';
import { runWarehouseChecks } from '../checks/warehouse-checks';
import type { DependencyInput } from '../dependency-index';
import type { RawFinding } from '../doctor.types';
import { computedField, dataset, datasetIn, doctorFixture, plainField, VERIFIED_QUERY_IDS } from './doctor-fixture';
import { column, columnsOfTable, dropColumn, indexOf, readCatalog, setType, Warehouse, warehouseOf, oneSourceCatalog } from './fake-warehouse';

const hash = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');

async function check(
  vary?: (w: Warehouse) => void,
  { input = doctorFixture(), renameSuggestion = true }: { input?: DependencyInput; renameSuggestion?: boolean } = {},
) {
  const catalog = await readCatalog(input, warehouseOf(input, vary));
  return runWarehouseChecks({ model: input.model, catalog, index: indexOf(input), renameSuggestion });
}

/** `code severity subject-key` per finding. */
const lines = (findings: RawFinding[]) => findings.map((f) => `${f.code} ${f.severity} ${f.subject.key}`);
const keys = (refs: { key: string }[]) => refs.map((r) => r.key);

describe('runWarehouseChecks', () => {
  it('is ok with no finding when nothing drifted', async () => {
    const result = await check();
    expect(result.findings).toEqual([]);
    expect(result.layer).toEqual({ layer: 'warehouse', status: 'ok', checked: 5 });
  });

  it('raises one inconclusive finding for an unsupported engine', async () => {
    const result = await check((w) => (w.supported = false));
    expect(lines(result.findings)).toEqual(['catalog_unsupported_engine inconclusive ontology']);
    expect(result.layer).toMatchObject({ status: 'inconclusive', checked: 0 });
  });

  it('raises one inconclusive finding with a reason code for a connection that does not open', async () => {
    const result = await check((w) => {
      w.probe = { available: false, reasonCode: 'authentication_failed' };
      for (const s of ['crm', 'sales', 'ops', 'finance']) w.schemaErrors.set(s, new Error('password authentication failed'));
    });
    expect(lines(result.findings)).toEqual(['connection_unavailable inconclusive ontology']);
    expect(result.findings[0].evidence).toEqual({ reason: 'authentication_failed' });
    expect(result.layer).toMatchObject({ status: 'inconclusive', checked: 0 });
  });

  it('raises table_removed with what depends on the dataset', async () => {
    const result = await check((w) => w.tables.delete('crm.customers'));
    expect(lines(result.findings)).toEqual(['table_removed breaking warehouse.crm.customers']);
    const [finding] = result.findings;
    expect(finding.subject).toMatchObject({ kind: 'table', dataset: 'customers' });
    expect(finding.evidence).toEqual({ datasets: ['customers'], existenceConfirmed: false });
    expect(finding.concepts).toEqual(['Customer']);
    expect(keys(finding.affects.verifiedQueries)).toEqual(Object.values(VERIFIED_QUERY_IDS));
    expect(result.layer.status).toBe('issues');
  });

  it('says so when the existence of a removed table was confirmed', async () => {
    const result = await check((w) => {
      w.tables.delete('finance.invoices');
      w.access = [];
    });
    expect(result.findings[0].evidence).toEqual({ datasets: ['invoices'], existenceConfirmed: true });
    expect(result.layer.checked).toBe(5);
  });

  it('raises one table finding for two datasets on one table', async () => {
    const input = doctorFixture((i) => {
      i.model.semantic_model[0].datasets.push({ ...dataset('buyers', 'crm', [plainField('customer_id', 'customer_id', 'integer')]), source: 'warehouse.crm.customers' });
    });
    const result = await check((w) => w.tables.delete('crm.customers'), { input });
    expect(lines(result.findings)).toEqual(['table_removed breaking warehouse.crm.customers']);
    expect(result.findings[0].evidence.datasets).toEqual(['buyers', 'customers']);
  });

  it('raises table_unreadable for one refused table and still checks the others', async () => {
    const result = await check((w) => {
      w.columnErrors.set('crm.customers', new Error('permission denied for table customers'));
      dropColumn(w, 'sales.orders', 'amount');
    });
    expect(lines(result.findings)).toEqual([
      'column_removed breaking orders.amount',
      'table_unreadable inconclusive warehouse.crm.customers',
    ]);
    expect(result.findings[1].evidence).toEqual({ reason: 'permission_denied', datasets: ['customers'] });
    expect(result.layer).toMatchObject({ status: 'issues', checked: 4 });
  });

  it('is inconclusive, not ok, when the only finding is an unreadable table', async () => {
    const result = await check((w) => w.columnErrors.set('crm.customers', new Error('timeout')));
    expect(result.findings[0].evidence.reason).toBe('discovery_failed');
    expect(result.layer.status).toBe('inconclusive');
  });

  it('raises a partial table_unreadable for hidden columns the model reads, and no column_removed', async () => {
    const result = await check((w) => {
      dropColumn(w, 'crm.customers', 'region_code');
      w.access = [{ schema: 'crm', table: 'customers', readable: true, unreadableColumns: ['region_code', 'ssn'] }];
    });
    expect(lines(result.findings)).toEqual(['table_unreadable inconclusive warehouse.crm.customers']);
    expect(result.findings[0].evidence).toEqual({
      reason: 'permission_denied',
      partial: true,
      count: 1,
      hiddenColumns: ['region_code'],
      datasets: ['customers'],
    });
    expect(keys(result.findings[0].affects.relationships)).toEqual(['customers_to_sales_regions']);
  });

  it('raises nothing for a hidden column the model does not read', async () => {
    const result = await check((w) => {
      w.access = [{ schema: 'crm', table: 'customers', readable: true, unreadableColumns: ['ssn'] }];
    });
    expect(result.findings).toEqual([]);
  });

  it('matches a hidden column without letter case and reports the name as the warehouse writes it', async () => {
    const result = await check((w) => {
      dropColumn(w, 'crm.customers', 'region_code');
      w.access = [{ schema: 'crm', table: 'customers', readable: true, unreadableColumns: ['Region_Code'] }];
    });
    expect(lines(result.findings)).toEqual(['table_unreadable inconclusive warehouse.crm.customers']);
    expect(result.findings[0].evidence.hiddenColumns).toEqual(['Region_Code']);
  });

  it('raises no column_removed for a hidden column only a computed field reads', async () => {
    const input = doctorFixture((i) => datasetIn(i, 'orders').fields!.push(computedField('net', 'amount - discount')));
    const result = await check((w) => {
      w.access = [{ schema: 'sales', table: 'orders', readable: true, unreadableColumns: ['discount'] }];
    }, { input });
    expect(lines(result.findings)).toEqual(['table_unreadable inconclusive warehouse.sales.orders']);
  });

  it('raises column_removed with the whole impact of the column', async () => {
    const result = await check((w) => dropColumn(w, 'crm.customers', 'region_code'));
    expect(lines(result.findings)).toEqual(['column_removed breaking customers.region_code']);
    const [finding] = result.findings;
    expect(finding.subject).toEqual({ kind: 'column', key: 'customers.region_code', dataset: 'customers', field: 'region_code', source: 'warehouse.crm.customers' });
    expect(finding.evidence).toEqual({ fields: ['customers.region_code'], storedType: 'text', renameCandidates: [] });
    expect(finding.concepts).toEqual(['Customer']);
    expect(finding.affects.fields).toHaveLength(1);
    expect(finding.affects.relationships).toHaveLength(1);
    expect(finding.affects.metrics).toHaveLength(2);
    expect(finding.affects.concepts).toHaveLength(1);
    expect(finding.affects.verifiedQueries).toHaveLength(2);
  });

  it('raises column_removed for a column only a computed field reads, once per column', async () => {
    const input = doctorFixture((i) => {
      datasetIn(i, 'orders').fields!.push(computedField('net', 'amount - discount'), computedField('gross', 'amount + discount'));
    });
    const result = await check(undefined, { input });
    expect(lines(result.findings)).toEqual(['column_removed breaking orders.discount']);
    expect(result.findings[0].evidence.fields).toEqual(['orders.gross', 'orders.net']);
  });

  it('raises one column_removed for a column a plain and a computed field read', async () => {
    const input = doctorFixture((i) => datasetIn(i, 'orders').fields!.push(computedField('vat', 'amount * 2')));
    const result = await check((w) => dropColumn(w, 'sales.orders', 'amount'), { input });
    expect(lines(result.findings)).toEqual(['column_removed breaking orders.amount']);
    expect(result.findings[0].evidence.fields).toEqual(['orders.amount', 'orders.vat']);
  });

  describe('rename candidates', () => {
    const rename = (...names: string[]) => (w: Warehouse) => {
      dropColumn(w, 'crm.customers', 'region_code');
      columnsOfTable(w, 'crm.customers').push(...names.map((n) => column(n)));
    };

    it('lists one candidate and does not raise it as a new column', async () => {
      const result = await check(rename('region_cd'));
      expect(lines(result.findings)).toEqual(['column_removed breaking customers.region_code']);
      expect(result.findings[0].evidence.renameCandidates).toEqual(['region_cd']);
    });

    it('lists several candidates, closest name first', async () => {
      const result = await check(rename('zone', 'region_cd'));
      expect(lines(result.findings)).toEqual(['column_removed breaking customers.region_code']);
      expect(result.findings[0].evidence.renameCandidates).toEqual(['region_cd', 'zone']);
    });

    it('leaves out a column of another type, which stays a new column', async () => {
      const result = await check((w) => {
        rename('region_cd')(w);
        columnsOfTable(w, 'crm.customers').push(column('region_no', 'integer'));
      });
      expect(result.findings[0].evidence.renameCandidates).toEqual(['region_cd']);
      expect(result.findings[1]).toMatchObject({ code: 'new_column', evidence: { count: 1, columns: ['region_no'] } });
    });

    it('suggests nothing and raises the new column when the setting is off', async () => {
      const result = await check(rename('region_cd'), { renameSuggestion: false });
      expect(lines(result.findings)).toEqual(['column_removed breaking customers.region_code', 'new_column info customers']);
      expect(result.findings[0].evidence).not.toHaveProperty('renameCandidates');
    });
  });

  describe('column_type_changed', () => {
    const cases = [
      ['integer -> bigint', 'sales.orders', 'order_id', 'bigint', 'info', 'compatible', 'ok'],
      ['numeric -> text', 'sales.orders', 'amount', 'text', 'breaking', 'breaking', 'issues'],
      ['date -> an unknown pair', 'sales.orders', 'order_date', 'money', 'degraded', 'unknown', 'issues'],
    ] as const;

    it.each(cases)('%s', async (_name, table, name, type, severity, change, status) => {
      const result = await check((w) => setType(w, table, name, type));
      expect(lines(result.findings)).toEqual([`column_type_changed ${severity} orders.${name}`]);
      expect(result.findings[0].evidence).toMatchObject({ change, liveType: type, fields: [`orders.${name}`] });
      expect(result.layer.status).toBe(status);
    });

    it('says nothing for the same type under another name', async () => {
      const input = doctorFixture((i) => (datasetIn(i, 'customers').fields![1] = plainField('name', 'name', 'varchar(20)')));
      const result = await check((w) => setType(w, 'crm.customers', 'name', 'character varying', { maxLength: 20 }), { input });
      expect(result.findings).toEqual([]);
    });

    // An imported model may write `varchar`, without a length: the same type, not a change
    it('says nothing for a stored varchar on a character varying(20) column', async () => {
      const input = doctorFixture((i) => (datasetIn(i, 'customers').fields![1] = plainField('name', 'name', 'varchar')));
      const result = await check((w) => setType(w, 'crm.customers', 'name', 'character varying', { maxLength: 20 }), { input });
      expect(result.findings).toEqual([]);
    });

    describe('a field with no stored type', () => {
      const untypedName = () => doctorFixture((i) => delete datasetIn(i, 'customers').fields![1].custom_extensions);

      it('makes the layer inconclusive, never healthy', async () => {
        const result = await check((w) => setType(w, 'crm.customers', 'name', 'integer'), { input: untypedName() });
        expect(result.findings).toEqual([]);
        expect(result.layer.notes).toEqual(['types_not_compared:1']);
        expect(result.layer.status).toBe('inconclusive');
      });

      it('leaves the layer at issues when a finding is worse', async () => {
        const result = await check((w) => setType(w, 'sales.orders', 'amount', 'text'), { input: untypedName() });
        expect(result.layer.notes).toEqual(['types_not_compared:1']);
        expect(result.layer.status).toBe('issues');
      });

      it('does not count a column that is gone', async () => {
        const result = await check((w) => dropColumn(w, 'crm.customers', 'name'), { input: untypedName() });
        expect(result.layer.notes).toBeUndefined();
      });

      it('does not count a computed field', async () => {
        const input = doctorFixture((i) => {
          const field = computedField('vat', 'amount * 2');
          delete field.custom_extensions;
          datasetIn(i, 'orders').fields!.push(field);
        });
        const result = await check(undefined, { input });
        expect(result.layer.notes).toBeUndefined();
        expect(result.layer.status).toBe('ok');
      });
    });
  });

  it('raises one new_table per schema and one new_column per dataset, as information', async () => {
    const result = await check((w) => {
      w.tables.set('sales.returns', [column('id')]);
      w.tables.set('sales.refunds', [column('id')]);
      columnsOfTable(w, 'crm.customers').push(column('segment'), column('birthday', 'date'));
    });
    expect(lines(result.findings)).toEqual(['new_column info customers', 'new_table info sales.*']);
    expect(result.findings[0].evidence).toEqual({ count: 2, columns: ['birthday', 'segment'] });
    expect(result.findings[1].evidence).toEqual({ count: 2, tables: ['sales.refunds', 'sales.returns'] });
    expect(result.layer.status).toBe('ok');
  });

  it('is inconclusive for a schema it cannot list, and raises no new or removed table there', async () => {
    const result = await check((w) => w.schemaErrors.set('finance', new Error('boom')));
    expect(result.findings).toEqual([]);
    expect(result.layer.status).toBe('inconclusive');
    expect(result.layer.notes).toEqual(['schemas_not_listed:1']);
  });

  it('is inconclusive for a dataset whose source is not a table', async () => {
    const input = doctorFixture((i) => (datasetIn(i, 'invoices').source = 'invoices'));
    const result = await check(undefined, { input });
    expect(result.layer.status).toBe('inconclusive');
    expect(result.layer.notes).toEqual(['dataset_without_table:1']);
    expect(result.layer.checked).toBe(4);
  });

  it('leaves the stored model unchanged and carries no expression or SQL', async () => {
    const input = doctorFixture((i) => {
      datasetIn(i, 'customers').description = 'Clientes como María Fernández';
      datasetIn(i, 'customers').fields!.push(computedField('who', "concat(name, ' Lucía Hernández ', vanished)"));
    });
    const before = hash(input.model);
    const result = await check((w) => {
      dropColumn(w, 'crm.customers', 'region_code');
      setType(w, 'sales.orders', 'amount', 'text');
      w.tables.delete('ops.shipments_legacy');
      w.columnErrors.set('finance.invoices', new Error('permission denied: row of Lucía Hernández'));
    }, { input });
    expect(hash(input.model)).toBe(before);
    expect(result.findings.length).toBeGreaterThan(3);
    expect(JSON.stringify(result)).not.toMatch(/Lucía|María|concat|SELECT/);
  });
});

describe('column names that need quoting in SQL (#614)', () => {
  /** As the warehouse writes them; the generator stores each one as it is. */
  const NAMES = ['Customer Name', 'unit-price', '2024_total'];
  const FORMS: [string, (column: string) => string][] = [
    ['as they are', (c) => c],
    ['in double quotes', (c) => `"${c}"`],
    ['in backticks', (c) => `\`${c}\``],
    ['in brackets', (c) => `[${c}]`],
  ];
  const withColumns = (write: (column: string) => string) =>
    doctorFixture((i) => datasetIn(i, 'customers').fields!.push(...NAMES.map((n) => plainField(n, write(n)))));

  /** Both layers and the drift. The warehouse columns are written here, never derived from the model. */
  async function examine(input: DependencyInput, live: string[], type: (name: string) => string = () => 'text') {
    const catalog = await readCatalog(
      input,
      warehouseOf(input, (w) =>
        w.tables.set('crm.customers', [
          column('customer_id', 'integer'),
          ...['name', 'email', 'region_code'].map((n) => column(n)),
          ...live.map((n) => column(n, type(n))),
        ]),
      ),
    );
    const index = indexOf(input);
    return {
      warehouse: runWarehouseChecks({ model: input.model, catalog, index, renameSuggestion: true }),
      model: runModelChecks({ model: input.model, catalog: oneSourceCatalog(input, catalog), index, elements: [] }),
      drift: computeSchemaDrift(input.model, catalog.drift),
    };
  }

  it.each(FORMS)('raises nothing on an unchanged catalog, the names written %s', async (_form, write) => {
    const { warehouse, model, drift } = await examine(withColumns(write), NAMES);
    expect(warehouse.findings).toEqual([]);
    expect(warehouse.layer).toEqual({ layer: 'warehouse', status: 'ok', checked: 5 });
    expect(model.findings).toEqual([]);
    expect(model.layer.status).toBe('ok');
    expect(drift).toMatchObject({ removedColumns: [], newColumns: [], changedTypes: [], uncheckedFields: 0 });
  });

  it.each(FORMS)('finds a removal and a type change, the names written %s', async (_form, write) => {
    const { warehouse, drift } = await examine(withColumns(write), ['unit-price', '2024_total'], (n) => (n === '2024_total' ? 'integer' : 'text'));
    expect(lines(warehouse.findings)).toEqual([
      'column_removed breaking customers.customer name',
      'column_type_changed breaking customers.2024_total',
    ]);
    expect(drift.removedColumns).toEqual([expect.objectContaining({ field: 'customers.Customer Name', column: 'customer name' })]);
    expect(drift.newColumns).toEqual([]);
  });

  it('suggests a new name for such a column and never one the model already reads', async () => {
    const { warehouse } = await examine(withColumns((c) => `"${c}"`), ['Customer Nm', 'unit-price', '2024_total']);
    expect(lines(warehouse.findings)).toEqual(['column_removed breaking customers.customer name']);
    expect(warehouse.findings[0].evidence.renameCandidates).toEqual(['Customer Nm']);
  });

  it.each([
    ['double quotes', '"Customer Name"'],
    ['backticks', '`Customer Name`'],
  ])('still compares the type of a field remapped to such a column, written in %s', async (_form, expression) => {
    const input = doctorFixture((i) => datasetIn(i, 'customers').fields!.push(plainField('customer_name', expression)));
    const same = await examine(input, ['Customer Name']);
    expect([same.warehouse.findings, same.model.findings]).toEqual([[], []]);

    const changed = await examine(input, ['Customer Name'], () => 'integer');
    expect(lines(changed.warehouse.findings)).toEqual(['column_type_changed breaking customers.customer name']);
    expect(changed.warehouse.findings[0].evidence).toMatchObject({ fields: ['customers.customer_name'], storedType: 'text', liveType: 'integer' });
  });
});
