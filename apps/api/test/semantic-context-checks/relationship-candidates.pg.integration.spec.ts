/**
 * Component check (SCE.2, #1336): the relationship candidates and proofs of
 * generation on the hard schema, against `gold.json`. The code is that of a
 * run (profile, dataset, discovery, proof); the two model steps are replaced:
 * a dataset is built from its profile alone, and the selection keeps every
 * candidate and proposes none. So the figures say what the code can find and
 * prove by itself. Opt-in, see `hard-schema.harness.ts`.
 */
import { createDiscoverRelationshipsNode } from '../../src/semantic-models/agent/nodes/discover-relationships';
import { createProveRelationshipsNode } from '../../src/semantic-models/agent/nodes/prove-relationships';
import { buildDataset } from '../../src/semantic-models/agent/describe/describe-output';
import { injectFieldDataTypes } from '../../src/semantic-models/agent/utils/inject-field-data-types';
import { collectRunEvidence } from '../../src/semantic-models/evidence/collect-run-evidence';
import type { EvidenceClaim } from '../../src/semantic-models/evidence/claims';
import { observedUsage, ObservedUsage } from '../../src/semantic-models/evidence/observed-usage';
import { profiledTables } from '../../src/semantic-models/evidence/run-tables';
import { DEFAULT_VALUE_INDEX_DENY_PATTERNS } from '../../src/common/schemas/settings.schema';
import { numberCandidates, sanitiseSelection, ProposedRelationship } from '../../src/semantic-models/agent/relationships/relationship-proposals';
import type { RelationshipOutcome } from '../../src/semantic-models/agent/relationships/relationship-outcome';
import { GoldKey, readGold } from '../fixtures/semantic-hard/load';
import { RELATIONSHIP_BASELINE, RELATIONSHIP_WITH_SQL_BASELINE } from './baseline';
import { CONNECTION_ID, database, describeIfDb, HardSchema, openHardSchema } from './hard-schema.harness';
import { printTable } from './print-table';

const gold = readGold();
const endpoints = (from: GoldKey, to: GoldKey) => `${from.table}.${from.columns.join('+')} -> ${to.table}.${to.columns.join('+')}`;
const endpointsOf = (r: ProposedRelationship) => endpoints({ table: r.from, columns: r.fromColumns }, { table: r.to, columns: r.toColumns });
const percent = (part: number, whole: number) => (whole === 0 ? 'n/a' : `${Math.round((part / whole) * 100)}%`);

/** The joins of the gold set that only SQL shows (`discoverableBy: sql`), as somebody would have written them. */
const RIGHT_SQL = `
  SELECT c."AccountName", count(*) FROM shipments s JOIN "CustomerAccounts" c ON c."AccountNo" = s.bill_to GROUP BY c."AccountName";
  SELECT e.full_name, count(*) FROM shipments s JOIN employees e ON e.badge = s.booked_by GROUP BY e.full_name;
`;

/** Wrong joins, each a different kind of wrong: what the proof says of it, and whether it stays in the model. */
const WRONG_JOINS = [
  // No value of the one is a value of the other: left out
  { sql: 'shipments s JOIN locations l ON l.location_code = s.booked_by', endpoints: 'shipments.booked_by -> locations.location_code', result: 'failed (join_empty)' },
  { sql: 'shipments s JOIN employees e ON e.full_name = s.booked_by', endpoints: 'employees.full_name -> shipments.booked_by', result: 'failed (join_empty)' },
  { sql: 'shipments s JOIN regions r ON r.code = s.bill_to', endpoints: 'shipments.bill_to -> regions.code', result: 'failed (join_empty)' },
  // Small numbers are contained in any key of small numbers: not proven, so left for a person to review
  { sql: 'shipments s JOIN locations l ON l.location_id = s.status_code', endpoints: 'shipments.status_code -> locations.location_id', result: 'inconclusive (dense_integer_keys)' },
];

describeIfDb('Component check: relationship candidates and proofs on the hard schema', () => {
  jest.setTimeout(240000);
  let hard: HardSchema;
  let sources: any[];
  let profiles: any[];
  let datasets: any[];
  let tables: any[];

  interface Run {
    proposals: ProposedRelationship[];
    outcomes: Map<string, RelationshipOutcome>;
    usage: ObservedUsage[];
  }

  /** What SQL files in the context claim, read by the code of a run. */
  async function usageOf(sql: string): Promise<ObservedUsage[]> {
    const claims: EvidenceClaim[] = [];
    await collectRunEvidence(
      {
        runId: 'check',
        sources,
        tables: profiledTables({ tableProfiles: profiles, tables }),
        otherTables: [],
        parts: [{ id: 'joins', kind: 'sql', title: 'joins.sql', text: sql }],
        readViews: false,
        denyPatterns: DEFAULT_VALUE_INDEX_DENY_PATTERNS,
        maxValuesPerField: 1000,
      },
      {
        discovery: hard.discovery,
        store: { replaceClaims: async (_of: unknown, _which: unknown, found: EvidenceClaim[]) => void claims.push(...found), recordRead: async () => undefined } as never,
      },
    );
    return observedUsage(claims);
  }

  async function generate(sql?: string): Promise<Run> {
    const usage = sql ? await usageOf(sql) : [];
    const state: any = {
      sources,
      datasets,
      foreignKeys: [],
      tableProfiles: profiles,
      tables,
      usage,
      selectedTables: hard.tables.map((t) => `${hard.schema}.${t}`),
      failedTables: [],
      tokensUsed: { prompt: 0, completion: 0, total: 0 },
    };

    const discovered = await createDiscoverRelationshipsNode(hard.discovery, () => undefined, { proveRelationships: true })(state);
    const numbered = numberCandidates(discovered.relationshipCandidates, datasets);
    // Where the model would choose: every candidate is kept
    const { relationships: proposals } = sanitiseSelection(
      { selected_candidate_ids: numbered.map((n) => n.id), proposed_relationships: [] },
      numbered,
      datasets,
    );

    const progress = { counted: () => undefined } as any;
    const prove = createProveRelationshipsNode(hard.discovery, progress, 'check', () => undefined, { enabled: true });
    const proved = await prove({ ...state, relationshipProposals: proposals });
    const outcomes = new Map<string, RelationshipOutcome>(proved.relationshipOutcomes.map((o, i) => [endpointsOf(proposals[i]), o]));
    return { proposals, outcomes, usage };
  }

  let without: Run;
  let withSql: Run;

  beforeAll(async () => {
    hard = await openHardSchema('semantic_hard_relationships');
    sources = [{ key: 'hard', connectionId: CONNECTION_ID, databaseName: database!, dbType: 'postgresql' }];
    tables = hard.tables.map((table) => ({ sourceKey: 'hard', connectionId: CONNECTION_ID, database: database!, schema: hard.schema, table }));
    profiles = [];
    for (const table of hard.tables) profiles.push(await hard.profile(table));
    datasets = profiles.map((profile) => {
      const { dataset } = buildDataset(profile, database!);
      injectFieldDataTypes(dataset, profile.columns.map((c: any) => ({ ...c, nativeType: c.dataType, comment: c.comment ?? undefined })));
      return dataset;
    });
    without = await generate();
    withSql = await generate(RIGHT_SQL);
  });
  afterAll(async () => {
    await hard?.close();
  });

  const goldNames = new Set(gold.relationships.map((r) => endpoints(r.from, r.to)));
  const archive = new Set(gold.archiveTables.map((a) => a.table));
  const result = (run: Run, name: string) => {
    const o = run.outcomes.get(name);
    return o ? `${o.checkStatus}${o.reasonCode ? ` (${o.reasonCode})` : ''}` : '-';
  };
  const found = (run: Run) => run.proposals.map(endpointsOf);

  /** Prints expected against found and gives the figures. */
  function figures(run: Run, title: string) {
    const names = found(run);
    printTable(
      `Gold relationships, ${title}: expected against found`,
      ['relationship', 'role', 'candidate', 'proof'],
      gold.relationships.map((r) => {
        const name = endpoints(r.from, r.to);
        return [name, r.role ?? (r.discoverableBy ? r.discoverableBy : ''), names.includes(name) ? 'yes' : 'no', result(run, name)];
      }),
    );
    const others = names.filter((name) => !goldNames.has(name));
    printTable(`Candidates that are in no gold relationship, ${title}`, ['candidate', 'proof'], others.map((name) => [name, result(run, name)]));

    const kept = names.filter((name) => run.outcomes.get(name)!.inModel);
    const passed = names.filter((name) => run.outcomes.get(name)!.checkStatus === 'passed');
    const inGold = (list: string[]) => list.filter((name) => goldNames.has(name)).length;
    const summary = (stage: string, list: string[]) => [
      stage, list.length, inGold(list), percent(inGold(list), gold.relationships.length), percent(inGold(list), list.length),
    ];
    printTable(
      `Summary, ${title} (${gold.relationships.length} gold relationships, ${hard.tables.length} tables)`,
      ['stage', 'relationships', 'in gold', 'recall', 'precision'],
      [summary('candidates', names), summary('kept after the proof', kept), summary('passed the proof', passed)],
    );

    return {
      candidates: names.length,
      goldAmongCandidates: inGold(names),
      keptAfterProof: kept.length,
      goldKept: inGold(kept),
      passed: passed.length,
      goldPassed: inGold(passed),
      archiveCandidates: run.proposals.filter((r) => archive.has(r.from) || archive.has(r.to)).length,
    };
  }

  it('prints expected against found and holds the baseline', () => {
    expect(figures(without, 'without SQL')).toEqual(RELATIONSHIP_BASELINE);
  });

  it('finds with a SQL file the joins that only SQL shows, and holds that baseline (#1348)', () => {
    const sqlOnly = gold.relationships.filter((r) => r.discoverableBy === 'sql').map((r) => endpoints(r.from, r.to));
    expect(sqlOnly).toHaveLength(2);

    expect(figures(withSql, 'with a SQL file')).toEqual(RELATIONSHIP_WITH_SQL_BASELINE);
    for (const name of sqlOnly) {
      expect(found(without)).not.toContain(name);
      // A candidate like any other: it is in the model because the data proves it
      expect(result(withSql, name)).toBe('passed');
    }
    // Nothing that was found without SQL is lost or checked differently
    for (const name of found(without)) expect(result(withSql, name)).toBe(result(without, name));
  });

  it('proves a wrong join seen in SQL like any other, and keeps the right ones beside it (#1348)', async () => {
    const run = await generate(`${RIGHT_SQL}${WRONG_JOINS.map((w) => `SELECT 1 FROM ${w.sql};`).join('\n')}`);

    expect(run.usage.filter((u) => u.kind === 'join')).toHaveLength(2 + WRONG_JOINS.length);
    for (const { endpoints: name, result: expected } of WRONG_JOINS) {
      expect([name, result(run, name)]).toEqual([name, expected]);
      const outcome = run.outcomes.get(name)!;
      // Never accepted by itself: left out, or waiting for a person
      expect(outcome.inModel).toBe(!expected.startsWith('failed'));
      expect(outcome.reviewStatus).toBe(outcome.inModel ? 'needs_review' : 'rejected');
    }
    for (const name of found(withSql)) expect([name, result(run, name)]).toEqual([name, result(withSql, name)]);
    expect(found(run)).toHaveLength(found(withSql).length + WRONG_JOINS.length);
  });

  it('takes two conditions of one ON as one join of two columns, so a right pair written with a wrong one is lost with it (a known limit, #1348)', async () => {
    const run = await generate('SELECT 1 FROM shipments s JOIN employees e ON e.badge = s.booked_by AND e.region_code = s.carrier_code;');

    expect(found(run)).toContain('shipments.booked_by+carrier_code -> employees.badge+region_code');
    expect(found(run)).not.toContain('shipments.booked_by -> employees.badge');
    expect(run.outcomes.get('shipments.booked_by+carrier_code -> employees.badge+region_code')!.inModel).toBe(false);
  });
});
