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
import { numberCandidates, sanitiseSelection, ProposedRelationship } from '../../src/semantic-models/agent/relationships/relationship-proposals';
import type { RelationshipOutcome } from '../../src/semantic-models/agent/relationships/relationship-outcome';
import { GoldKey, readGold } from '../fixtures/semantic-hard/load';
import { RELATIONSHIP_BASELINE } from './baseline';
import { CONNECTION_ID, database, describeIfDb, HardSchema, openHardSchema } from './hard-schema.harness';
import { printTable } from './print-table';

const gold = readGold();
const endpoints = (from: GoldKey, to: GoldKey) => `${from.table}.${from.columns.join('+')} -> ${to.table}.${to.columns.join('+')}`;
const endpointsOf = (r: ProposedRelationship) => endpoints({ table: r.from, columns: r.fromColumns }, { table: r.to, columns: r.toColumns });
const percent = (part: number, whole: number) => (whole === 0 ? 'n/a' : `${Math.round((part / whole) * 100)}%`);

describeIfDb('Component check: relationship candidates and proofs on the hard schema', () => {
  jest.setTimeout(240000);
  let hard: HardSchema;
  let proposals: ProposedRelationship[];
  const outcomes = new Map<string, RelationshipOutcome>();

  beforeAll(async () => {
    hard = await openHardSchema('semantic_hard_relationships');
    const sources = [{ key: 'hard', connectionId: CONNECTION_ID, databaseName: database!, dbType: 'postgresql' }];
    const profiles = [];
    for (const table of hard.tables) profiles.push(await hard.profile(table));
    const datasets = profiles.map((profile) => {
      const { dataset } = buildDataset(profile, database!);
      injectFieldDataTypes(dataset, profile.columns.map((c) => ({ ...c, nativeType: c.dataType, comment: c.comment ?? undefined })));
      return dataset;
    });
    const state: any = {
      sources,
      datasets,
      foreignKeys: [],
      tableProfiles: profiles,
      selectedTables: hard.tables.map((t) => `${hard.schema}.${t}`),
      failedTables: [],
      tokensUsed: { prompt: 0, completion: 0, total: 0 },
    };

    const discovered = await createDiscoverRelationshipsNode(hard.discovery, () => undefined, { proveRelationships: true })(state);
    const numbered = numberCandidates(discovered.relationshipCandidates, datasets);
    // Where the model would choose: every candidate is kept
    proposals = sanitiseSelection(
      { selected_candidate_ids: numbered.map((n) => n.id), proposed_relationships: [] },
      numbered,
      datasets,
    ).relationships;

    const progress = { counted: () => undefined } as any;
    const prove = createProveRelationshipsNode(hard.discovery, progress, 'check', () => undefined, { enabled: true });
    const proved = await prove({ ...state, relationshipProposals: proposals });
    proved.relationshipOutcomes.forEach((o, i) => outcomes.set(endpointsOf(proposals[i]), o));
  });
  afterAll(async () => {
    await hard?.close();
  });

  const goldNames = new Set(gold.relationships.map((r) => endpoints(r.from, r.to)));
  const archive = new Set(gold.archiveTables.map((a) => a.table));
  const result = (name: string) => {
    const o = outcomes.get(name);
    return o ? `${o.checkStatus}${o.reasonCode ? ` (${o.reasonCode})` : ''}` : '-';
  };

  it('prints expected against found and holds the baseline', () => {
    const found = proposals.map(endpointsOf);
    printTable(
      'Gold relationships: expected against found',
      ['relationship', 'role', 'candidate', 'proof'],
      gold.relationships.map((r) => {
        const name = endpoints(r.from, r.to);
        return [name, r.role ?? (r.discoverableBy ? r.discoverableBy : ''), found.includes(name) ? 'yes' : 'no', result(name)];
      }),
    );
    const others = found.filter((name) => !goldNames.has(name));
    printTable('Candidates that are in no gold relationship', ['candidate', 'proof'], others.map((name) => [name, result(name)]));

    const kept = found.filter((name) => outcomes.get(name)!.inModel);
    const passed = found.filter((name) => outcomes.get(name)!.checkStatus === 'passed');
    const inGold = (names: string[]) => names.filter((name) => goldNames.has(name)).length;
    const summary = (stage: string, names: string[]) => [
      stage, names.length, inGold(names), percent(inGold(names), gold.relationships.length), percent(inGold(names), names.length),
    ];
    printTable(
      `Summary (${gold.relationships.length} gold relationships, ${hard.tables.length} tables)`,
      ['stage', 'relationships', 'in gold', 'recall', 'precision'],
      [summary('candidates', found), summary('kept after the proof', kept), summary('passed the proof', passed)],
    );

    expect({
      candidates: found.length,
      goldAmongCandidates: inGold(found),
      keptAfterProof: kept.length,
      goldKept: inGold(kept),
      passed: passed.length,
      goldPassed: inGold(passed),
      archiveCandidates: proposals.filter((r) => archive.has(r.from) || archive.has(r.to)).length,
    }).toEqual(RELATIONSHIP_BASELINE);
  });
});
