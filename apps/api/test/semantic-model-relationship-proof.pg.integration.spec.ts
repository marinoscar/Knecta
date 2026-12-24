/**
 * SMQ.7 (#315) against a real PostgreSQL, with no model call: build the
 * relationship candidates of the built-in fixture suite (`knecta-fixture`,
 * schema knecta_bench) in code, prove every one through the real discovery
 * service and PostgreSQL driver, and score the result against the gold model.
 *
 * The deterministic path picks every candidate (as if the model had picked
 * them all) and adds one planted false join (orders.store_id →
 * employees.employee_id, the mistake of the BM.19 fake model). Expected:
 * every gold relationship is `passed`; the planted join is `failed`.
 *
 * Opt-in: runs only when SMQ_PROVE_IT_DATABASE names a throwaway database on
 * the server given by POSTGRES_HOST / POSTGRES_PORT / POSTGRES_USER /
 * POSTGRES_PASSWORD. The test drops and recreates the schema knecta_bench.
 *   SMQ_PROVE_IT_DATABASE=smq_315 POSTGRES_HOST=127.0.0.1 POSTGRES_PASSWORD=postgres \
 *     npx jest --config ./test/jest.config.js semantic-model-relationship-proof.pg
 * Set SMQ_PROVE_IT_OUT to a file path to write the proof table (names,
 * outcomes, counts and ratios; never a value) and the precision, recall and F1.
 */
import * as fs from 'fs';
import * as path from 'path';
import { Client } from 'pg';
import { DiscoveryService } from '../src/discovery/discovery.service';
import { encrypt, getEncryptionKey } from '../src/common/utils/encryption.util';
import { buildFixtureData, insertStatements, TABLE_ORDER, FIXTURE_SCHEMA } from '../src/benchmarks/packs/knecta-fixture/data';
import { buildOsiModel } from '../src/benchmarks/packs/knecta-fixture/osi-model';
import { scoreRelationships } from '../src/benchmarks/generated/semantic-model-score';
import { DEFAULT_VALUE_INDEX_DENY_PATTERNS } from '../src/common/schemas/settings.schema';
import { profileTable, TableProfile } from '../src/semantic-models/agent/profile/table-profile';
import { createDiscoverRelationshipsNode } from '../src/semantic-models/agent/nodes/discover-relationships';
import { numberCandidates, sanitiseSelection, ProposedRelationship } from '../src/semantic-models/agent/relationships/relationship-proposals';
import { proveRelationship, RelationshipProof } from '../src/semantic-models/agent/relationships/prove-relationship';
import { outcomeOf } from '../src/semantic-models/agent/relationships/relationship-outcome';

const database = process.env.SMQ_PROVE_IT_DATABASE;
const describeIfDb = database ? describe : describe.skip;

const pg = {
  host: process.env.POSTGRES_HOST || '127.0.0.1',
  port: parseInt(process.env.POSTGRES_PORT || '5432', 10),
  user: process.env.POSTGRES_USER || 'postgres',
  password: process.env.POSTGRES_PASSWORD || 'postgres',
};

const endpoints = (r: { from: string; fromColumns: string[]; to: string; toColumns: string[] }) =>
  r.fromColumns.map((c, i) => [`${r.from}.${c}`, `${r.to}.${r.toColumns[i]}`].sort().join(' = ')).join(' & ');

describeIfDb('Relationship proof on the fixture database (PostgreSQL integration, no model call)', () => {
  jest.setTimeout(180000);
  let discovery: DiscoveryService;
  let datasets: any[];
  let proposals: ProposedRelationship[];
  const proofs = new Map<string, RelationshipProof>();
  const gold = buildOsiModel();
  const goldKeys = new Set(
    gold.semantic_model[0].relationships!.map((r) => endpoints({ from: r.from, fromColumns: r.from_columns, to: r.to, toColumns: r.to_columns })),
  );

  beforeAll(async () => {
    if (!process.env.ENCRYPTION_KEY) process.env.ENCRYPTION_KEY = 'smq-315-prove-it-key-32-bytes!!!';
    const client = new Client({ ...pg, database });
    await client.connect();
    try {
      const schemaSql = fs.readFileSync(path.join(__dirname, '../src/benchmarks/packs/knecta-fixture/schema.sql'), 'utf8');
      await client.query(schemaSql);
      const data = buildFixtureData();
      for (const name of TABLE_ORDER) {
        for (const statement of insertStatements(data[name])) await client.query(statement);
      }
      await client.query('ANALYZE');
    } finally {
      await client.end();
    }

    const key = getEncryptionKey();
    const connection = {
      id: 'conn-it', dbType: 'postgresql', host: pg.host, port: pg.port, databaseName: database,
      username: pg.user, encryptedCredential: encrypt(pg.password, key), useSsl: false, options: null,
    };
    discovery = new DiscoveryService({ dataConnection: { findUnique: async () => connection } } as any);

    const settings = { sampleRows: 1000, maxSampleValues: 0, denyPatterns: DEFAULT_VALUE_INDEX_DENY_PATTERNS };
    const foreignKeys = (await discovery.getForeignKeys('conn-it', database!, FIXTURE_SCHEMA)).data;
    const profiles: TableProfile[] = [];
    for (const t of TABLE_ORDER) {
      profiles.push(
        await profileTable(discovery, {
          connectionId: 'conn-it', databaseName: database!, tableFQN: `${FIXTURE_SCHEMA}.${t}`, foreignKeys, rowCountEstimate: null, settings,
        }),
      );
    }
    // Datasets as describe_datasets writes them: names, sources, keys and data types (no model needed here)
    datasets = profiles.map((p) => ({
      name: p.name,
      source: `${database}.${FIXTURE_SCHEMA}.${p.name}`,
      primary_key: p.columns.filter((c) => c.isPrimaryKey).map((c) => c.name),
      fields: p.columns.map((c) => ({
        name: c.name,
        expression: { dialects: [{ dialect: 'ANSI_SQL', expression: c.name }] },
        custom_extensions: [{ vendor_name: 'COMMON', data: JSON.stringify({ knecta: { data_type: c.dataType, is_primary_key: c.isPrimaryKey } }) }],
      })),
    }));

    const state: any = {
      sources: [{ key: 'fixture', connectionId: 'conn-it', databaseName: database!, dbType: 'postgresql' }],
      datasets, foreignKeys, tableProfiles: profiles, selectedTables: TABLE_ORDER.map((t) => `${FIXTURE_SCHEMA}.${t}`),
      failedTables: [], tokensUsed: { prompt: 0, completion: 0, total: 0 }, tableMetrics: [],
    };
    const discover = createDiscoverRelationshipsNode(
      discovery, { updateRunProgress: async () => undefined } as any, 'run-it', () => undefined, { proveRelationships: true },
    );
    const discovered: any = await discover(state);
    const numbered = numberCandidates(discovered.relationshipCandidates, datasets);
    // Every candidate picked, plus one planted false join proposed by "the model"
    const selection = sanitiseSelection(
      {
        selected_candidate_ids: numbered.map((n) => n.id),
        proposed_relationships: [{ from: 'orders', from_columns: ['store_id'], to: 'employees', to_columns: ['employee_id'] }],
      },
      numbered,
      datasets,
    );
    expect(selection.droppedNames).toBe(0);
    proposals = selection.relationships;
    const ctx = { connectionId: 'conn-it', database: database!, datasets, profiles };
    for (const r of proposals) proofs.set(r.name, await proveRelationship(r, ctx, discovery));

    if (process.env.SMQ_PROVE_IT_OUT) {
      const doc = (keep: (p: RelationshipProof) => boolean) => ({
        semantic_model: [{
          name: 'generated',
          datasets,
          relationships: proposals.filter((r) => keep(proofs.get(r.name)!)).map((r) => outcomeOf(r, proofs.get(r.name)!).fragment),
        }],
      });
      const table = proposals.map((r) => {
        const p = proofs.get(r.name)!;
        return {
          relationship: endpoints(r),
          origin: r.origin,
          gold: goldKeys.has(endpoints(r)),
          check: p.checkStatus,
          reason: p.reasonCode ?? '',
          containment: p.evidence.containment?.ratio ?? null,
          orphans: p.evidence.orphanRows,
          decoys: p.evidence.decoys.status,
          decoyMargin: p.evidence.decoys.margin ?? null,
          dense: p.evidence.denseIntegers.status,
          cast: p.evidence.castUsed,
          cardinality: p.cardinality ?? null,
          queries: p.evidence.warehouseQueries,
        };
      });
      fs.writeFileSync(
        process.env.SMQ_PROVE_IT_OUT,
        JSON.stringify(
          {
            proofs: table,
            score: {
              inModel: scoreRelationships(gold, doc((p) => p.checkStatus !== 'failed')),
              passedOnly: scoreRelationships(gold, doc((p) => p.checkStatus === 'passed')),
              allCandidatesUnproven: scoreRelationships(gold, doc(() => true)),
            },
          },
          null,
          2,
        ),
      );
    }
  });

  const proofOf = (from: string, col: string, to: string) => {
    const r = proposals.find((x) => x.from === from && x.fromColumns.join() === col && x.to === to);
    expect(r).toBeDefined();
    return proofs.get(r!.name)!;
  };

  it('every gold relationship is a candidate and is passed', () => {
    for (const g of gold.semantic_model[0].relationships!) {
      const p = proofOf(g.from, g.from_columns.join(), g.to);
      expect({ rel: g.name, check: p.checkStatus, reason: p.reasonCode }).toEqual({ rel: g.name, check: 'passed', reason: undefined });
    }
  });

  it('the planted false join is failed (no better than chance) and would be a rejected proposal', () => {
    const p = proofOf('orders', 'store_id', 'employees');
    expect(p).toMatchObject({ checkStatus: 'failed', reasonCode: 'no_better_than_chance' });
    const planted = proposals.find((r) => r.origin === 'model_suggested')!;
    expect(outcomeOf(planted, p)).toMatchObject({ inModel: false, reviewStatus: 'rejected' });
  });

  it('declared keys that fully match are accepted; the nullable ship date has no orphans', () => {
    const ship = proofOf('orders', 'ship_date', 'dim_date');
    expect(ship.fullyMatching).toBe(true);
    expect(ship.cardinality).toBe('many_to_one');
    const declared = proposals.find((r) => r.from === 'orders' && r.fromColumns[0] === 'customer_id')!;
    expect(outcomeOf(declared, proofs.get(declared.name)!).reviewStatus).toBe('accepted');
  });

  it('the stores.manager_id join (no foreign key, no name match) is proven by the data', () => {
    const p = proofOf('stores', 'manager_id', 'employees');
    expect(p.checkStatus).toBe('passed');
    expect(p.evidence.decoys.status).toBe('passed');
  });

  it('type-only candidates of stores.manager_id: the data rejects most, the rest need the selection call', () => {
    // The data alone cannot tell manager_id → employees from manager_id → products
    // (both targets are unique integer keys covering the manager ids); the
    // relationship selection call is what leaves the second out. Recorded, not hidden.
    const outcome = (to: string) => proofOf('stores', 'manager_id', to);
    expect(outcome('orders')).toMatchObject({ checkStatus: 'failed', reasonCode: 'no_better_than_chance' });
    expect(outcome('regions')).toMatchObject({ checkStatus: 'failed', reasonCode: 'low_containment' });
    expect(outcome('customers')).toMatchObject({ checkStatus: 'inconclusive', reasonCode: 'no_decoy_columns' });
    expect(outcome('products').checkStatus).toBe('passed');
    const others = proposals.filter((r) => r.from === 'stores' && r.fromColumns[0] === 'manager_id' && r.to !== 'employees');
    expect(others.filter((r) => proofs.get(r.name)!.checkStatus === 'passed').map((r) => r.to)).toEqual(['products']);
  });

  it('a statement cut off by the time limit is inconclusive', async () => {
    const r = proposals.find((x) => x.from === 'order_items' && x.to === 'orders')!;
    const p = await proveRelationship(r, { connectionId: 'conn-it', database: database!, datasets, profiles: [], timeoutMs: 1 }, discovery);
    expect(p).toMatchObject({ checkStatus: 'inconclusive', reasonCode: 'timeout' });
  });

  it('evidence holds no warehouse value', () => {
    const text = JSON.stringify([...proofs.values()]);
    for (const v of ['Cancelled', 'holiday24', '02108', 'California']) expect(text).not.toContain(v);
  });
});
