// The data that "arrives" in the business-first journey (#1237): a small
// purchasing schema and its semantic model, for
// `long-running.mjs --suite business-first`. Invented companies. The ontology is
// not made here: the spec makes it, before any of this is connected to it.
const SQL = `
CREATE TABLE vendor_master (vendor_no text PRIMARY KEY, vendor_name text NOT NULL, cntry_cd text NOT NULL, created_on date NOT NULL);
CREATE TABLE contract (contract_no text PRIMARY KEY, vendor_no text NOT NULL REFERENCES vendor_master, start_date date NOT NULL, total_amount numeric(12,2) NOT NULL);
INSERT INTO vendor_master VALUES
  ('V-100', 'Aceros del Valle', 'CO', DATE '2024-02-01'),
  ('V-200', 'Papelera Ortega', 'PE', DATE '2024-05-12'),
  ('V-300', 'Transportes Quiroga', 'EC', DATE '2025-01-20');
INSERT INTO contract VALUES
  ('C-1', 'V-100', DATE '2025-01-10', 120000), ('C-2', 'V-100', DATE '2025-06-01', 80000), ('C-3', 'V-100', DATE '2026-02-15', 45000),
  ('C-4', 'V-200', DATE '2025-03-01', 30000), ('C-5', 'V-200', DATE '2026-01-05', 27500), ('C-6', 'V-300', DATE '2025-09-09', 64000);
`;

const field = (name, description, extra = {}) => ({ name, description, expression: { dialects: [{ dialect: 'ANSI_SQL', expression: name }] }, ...extra });
const date = { dimension: { is_time: true } };

const document = (database) => ({
  version: '0.1.1',
  semantic_model: [
    {
      name: 'Procurement',
      description: 'Vendors and their contracts',
      datasets: [
        {
          name: 'vendor_master',
          source: `${database}.public.vendor_master`,
          primary_key: ['vendor_no'],
          description: 'Approved vendors',
          ai_context: { synonyms: ['vendor'] },
          fields: [field('vendor_no', 'Vendor number'), field('vendor_name', 'Name of the vendor'), field('cntry_cd', 'Country code of the vendor'), field('created_on', 'Creation date', date)],
        },
        {
          name: 'contract',
          source: `${database}.public.contract`,
          primary_key: ['contract_no'],
          description: 'Contracts with vendors',
          fields: [field('contract_no', 'Contract number'), field('vendor_no', 'Vendor number'), field('start_date', 'Start date', date), field('total_amount', 'Agreed value')],
        },
      ],
      relationships: [{ name: 'contract_to_vendor', from: 'contract', to: 'vendor_master', from_columns: ['vendor_no'], to_columns: ['vendor_no'] }],
    },
  ],
});

/** What the spec reads from the environment. */
export async function prepare({ api, client, database, connection }) {
  await client.query(SQL);
  const { data: source } = await api('POST', '/connections', {
    name: 'Purchasing data',
    dbType: 'postgresql',
    host: connection.host,
    port: connection.port,
    databaseName: database,
    username: connection.user,
    password: connection.password,
  });
  await api('POST', `/connections/${source.id}/test`);
  await api('POST', '/semantic-models/import', {
    name: 'Procurement',
    document: JSON.stringify(document(database)),
    format: 'json',
    sourceMap: { [database]: { connectionId: source.id, database } },
  });
  const { data: models } = await api('GET', '/semantic-models?pageSize=10');
  return { E2E_SEMANTIC_MODEL_ID: models.items.find((m) => m.name === 'Procurement').id, E2E_SEMANTIC_MODEL_NAME: 'Procurement' };
}
