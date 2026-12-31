// The stack of the whole path from a connection to an answer (#1515, epic
// #1503), for `long-running.mjs --suite connection-to-answer`. Invented
// companies. A small purchasing schema of three tables, a semantic model of the
// first two, and an Excel workbook of an ontology whose concepts have data
// links. The workbook is made through the product (a donor ontology that is
// connected, exported and deleted); everything else the spec does itself.
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/** Through nginx with the repository's configuration: the files a person uploads pass its limits. */
export const nginx = true;

const SQL = `
CREATE TABLE vendor_master (vendor_no text PRIMARY KEY, vendor_name text NOT NULL, cntry_cd text NOT NULL, created_on date NOT NULL);
CREATE TABLE contract (contract_no text PRIMARY KEY, vendor_no text NOT NULL REFERENCES vendor_master, start_date date NOT NULL, total_amount numeric(12,2) NOT NULL);
CREATE TABLE delivery_note (note_no text PRIMARY KEY, contract_no text NOT NULL REFERENCES contract, received_on date NOT NULL);
INSERT INTO vendor_master VALUES
  ('V-100', 'Aceros del Valle', 'CO', DATE '2024-02-01'),
  ('V-200', 'Papelera Ortega', 'PE', DATE '2024-05-12'),
  ('V-300', 'Transportes Quiroga', 'EC', DATE '2025-01-20');
INSERT INTO contract VALUES
  ('C-1', 'V-100', DATE '2025-01-10', 120000), ('C-2', 'V-100', DATE '2025-06-01', 80000), ('C-3', 'V-100', DATE '2026-02-15', 45000),
  ('C-4', 'V-200', DATE '2025-03-01', 30000), ('C-5', 'V-200', DATE '2026-01-05', 27500), ('C-6', 'V-300', DATE '2025-09-09', 64000);
INSERT INTO delivery_note VALUES ('N-1', 'C-1', DATE '2025-02-01'), ('N-2', 'C-4', DATE '2025-04-10');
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

/** The concepts of the donor ontology, as the form of a concept saves them. */
const CONCEPTS = [
  {
    displayName: 'Contract',
    description: 'An agreement with a supplier to buy goods or services at agreed terms.',
    synonyms: [],
    attributes: [
      { displayName: 'Contract number', valueKind: 'text', identifier: true },
      { displayName: 'Start date', valueKind: 'date' },
      { displayName: 'Agreed value', valueKind: 'decimal' },
    ],
    relationships: [],
  },
  {
    displayName: 'Supplier',
    description: 'A company approved to sell goods or services to us.',
    synonyms: ['vendor'],
    attributes: [
      { displayName: 'Supplier number', valueKind: 'text', identifier: true },
      { displayName: 'Name', valueKind: 'text' },
      { displayName: 'Country', valueKind: 'text' },
    ],
    relationships: [{ verb: 'holds', concept: 'Contract' }],
  },
  {
    displayName: 'Delivery',
    description: 'Goods that arrived under an agreement.',
    synonyms: ['delivery note'],
    attributes: [
      { displayName: 'Note number', valueKind: 'text', identifier: true },
      { displayName: 'Received on', valueKind: 'date' },
    ],
    relationships: [],
  },
];

let directory = null;

/** What the spec reads from the environment. */
export async function prepare({ api, client, database, connection: pg, until }) {
  await client.query(SQL);
  // Behind the proxy of the stand-ins, so that a test can hold what reaches the warehouse
  const port = Number(process.env.E2E_PROXY_PORT || 4386);
  const { data: source } = await api('POST', '/connections', {
    name: 'Purchasing data',
    dbType: 'postgresql',
    host: pg.host,
    port,
    databaseName: database,
    username: pg.user,
    password: pg.password,
  });
  await api('POST', `/connections/${source.id}/test`);
  await api('POST', '/semantic-models/import', {
    name: 'Procurement',
    document: JSON.stringify(document(database)),
    format: 'json',
    sourceMap: { [database]: { connectionId: source.id, database } },
  });
  const { data: models } = await api('GET', '/semantic-models?pageSize=10');
  const model = models.items.find((m) => m.name === 'Procurement');

  const { data: donor } = await api('POST', '/ontologies', { name: 'Donor' });
  let version = '0';
  for (const concept of CONCEPTS) {
    const { data } = await api('POST', `/ontologies/${donor.id}/business/concepts/compose`, concept, { 'if-match': `"${version}"` });
    version = String(data.layerVersion);
  }
  await api('PUT', `/ontologies/${donor.id}/semantic-model`, { semanticModelId: model.id });
  await until('the donor ontology', async () => {
    const { data } = await api('GET', `/ontologies/${donor.id}`);
    if (data.status === 'failed') throw new Error(`the donor ontology failed: ${JSON.stringify(data.build)}`);
    return data.status === 'ready';
  });
  const { data: page } = await api('POST', `/ontologies/${donor.id}/business/mapping-suggestions`, { concepts: ['Supplier', 'Contract'] });
  const items = page.items.map(({ concept, suggestion }) => {
    if (!suggestion) throw new Error(`no table is suggested for ${concept}`);
    return {
      concept,
      dataset: suggestion.dataset,
      fields: suggestion.attributes.filter((a) => a.field).map(({ attribute, field: f }) => ({ attribute, field: f })),
      relationships: suggestion.relationships.filter((r) => r.semanticRelationship).map(({ name, semanticRelationship }) => ({ name, semanticRelationship })),
    };
  });
  const { data: layer } = await api('GET', `/ontologies/${donor.id}/business`);
  await api('POST', `/ontologies/${donor.id}/business/mappings/apply`, { items }, { 'if-match': `"${layer.version}"` });

  const base = `/ontologies/${donor.id}/business/excel`;
  const { data: job } = await api('POST', `${base}/export`);
  await until('the workbook', async () => {
    const { data } = await api('GET', `${base}/jobs/${job.jobId}`);
    if (data.progress.status === 'failed') throw new Error(`the workbook failed: ${data.progress.errorCode}`);
    return data.progress.status === 'completed';
  });
  // The helper reads JSON only: the file is downloaded with a session of its own
  const apiPort = process.env.E2E_API_PORT || 3183;
  const signIn = await api('POST', '/auth/test/login', { email: process.env.E2E_ADMIN_EMAIL || 'ana.morales@example.com', role: 'admin', displayName: 'Ana Morales' });
  const token = new URLSearchParams(new URL(signIn.headers.get('location'), `http://127.0.0.1:${apiPort}`).hash.slice(1)).get('token');
  const file = await fetch(`http://127.0.0.1:${apiPort}/api${base}/jobs/${job.jobId}/file`, { headers: { authorization: `Bearer ${token}` } });
  if (!file.ok) throw new Error(`the workbook download answered ${file.status}`);
  directory = mkdtempSync(join(tmpdir(), 'knecta-path-'));
  const workbook = join(directory, 'supplier-management.xlsx');
  writeFileSync(workbook, Buffer.from(await file.arrayBuffer()));

  await api('DELETE', `/ontologies/${donor.id}`);
  await until('the donor ontology to be gone', async () => (await api('GET', '/ontologies')).data.items.length === 0);

  return { E2E_SEMANTIC_MODEL_ID: model.id, E2E_SEMANTIC_MODEL_NAME: model.name, E2E_CONNECTION_NAME: source.name, E2E_WORKBOOK: workbook };
}

export async function cleanup() {
  if (directory) rmSync(directory, { recursive: true, force: true });
}
