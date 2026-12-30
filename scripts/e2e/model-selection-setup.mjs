// What the model selection journey (#1395, epic #1373) starts from, for
// `long-running.mjs --suite model-selection`: two model servers of the suite's
// own, the first one registered with the platform's default model, two people,
// a group, and an ontology of business terms that everyone may ask. The second
// server, its models and their sharing are the spec's to add.
import { startModelServer } from './model-selection-stubs.mjs';

const PRIMARY_PORT = Number(process.env.E2E_PRIMARY_MODEL_PORT || 4388);
const PRIVATE_PORT = Number(process.env.E2E_PRIVATE_MODEL_PORT || 4389);
/** Invented names at the provider; the spec reads them from the environment. */
const PRIMARY_MODEL = 'atlas-primary';
const PRIVATE_MODELS = ['cedar-private', 'birch-private'];

/** The runner stores no provider of its own, and gives the API no provider of its environment. */
export const ownProviders = true;
/** The journey reads and writes no graph that it looks at: `stub-neo4j.cjs` stands in. */
export const neo4jStub = true;
/** Every address the API may open a connection to, beside the database; each must be used. */
export const modelServers = [`127.0.0.1:${PRIMARY_PORT}`, `127.0.0.1:${PRIVATE_PORT}`];

const servers = [];

export async function prepare({ api }) {
  const primary = await startModelServer({ port: PRIMARY_PORT, label: 'the primary server', models: [PRIMARY_MODEL] });
  const other = await startModelServer({ port: PRIVATE_PORT, label: 'the private server', models: PRIVATE_MODELS });
  servers.push(primary, other);

  const { data: provider } = await api('POST', '/llm/providers', {
    type: 'openai_compatible',
    name: 'Primary models',
    enabled: true,
    config: { baseUrl: `${primary.url}/v1` },
    firstModel: { model: PRIMARY_MODEL, name: 'Atlas' },
  });
  const { data: stored } = await api('GET', `/llm/providers/${provider.id}/models`);
  if (!stored.models[0]?.isDefault || !stored.models[0].enabled) throw new Error('the first model is not on and the default');

  // A person exists once they signed in
  const people = [
    { email: 'ana.torres@example.com', role: 'contributor', displayName: 'Ana Torres' },
    { email: 'diego.ruiz@example.com', role: 'contributor', displayName: 'Diego Ruiz' },
  ];
  for (const person of people) await api('POST', '/auth/test/login', person);
  const { data: users } = await api('GET', '/users?pageSize=100');
  const ana = users.items.find((u) => u.email === people[0].email);
  const { data: group } = await api('POST', '/groups', { name: 'Finance', memberIds: [ana.id] });

  const { data: ontology } = await api('POST', '/ontologies', { name: 'Sales glossary' });
  const { data: business } = await api('GET', `/ontologies/${ontology.id}/business`);
  await api(
    'POST',
    `/ontologies/${ontology.id}/business/concepts/compose`,
    {
      displayName: 'Customer',
      description: 'A person or company that buys from us.',
      synonyms: ['Client'],
      attributes: [{ displayName: 'Customer number', valueKind: 'text', identifier: true }],
      relationships: [],
    },
    { 'if-match': String(business.layerVersion ?? 0) },
  );
  await api('PUT', `/ontologies/${ontology.id}/access`, { subject: { kind: 'everyone' }, level: 'use' });

  return {
    E2E_ONTOLOGY_ID: ontology.id,
    E2E_ONTOLOGY_NAME: 'Sales glossary',
    E2E_GROUP_NAME: group.name,
    E2E_PRIMARY_URL: primary.url,
    E2E_PRIVATE_URL: other.url,
    E2E_PRIMARY_MODEL: PRIMARY_MODEL,
    E2E_PRIVATE_MODELS: PRIVATE_MODELS.join(','),
  };
}

export async function cleanup() {
  for (const server of servers.splice(0)) server.close();
}
