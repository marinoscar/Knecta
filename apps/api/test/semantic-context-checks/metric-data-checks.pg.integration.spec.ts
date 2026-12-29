/**
 * Component check (#1345): the row counts of the metric checks, `fan_out` and
 * `filter_values`, on the hard schema and PostgreSQL, through the runner of a
 * generation run. Datasets come from profiles, relationships from `gold.json`.
 * Opt-in, see `hard-schema.harness.ts`.
 */
import type { OSIDataset, OSIRelationship } from '../../src/semantic-models/agent/osi/types';
import type { TableProfile } from '../../src/semantic-models/agent/profile/table-profile';
import { buildDataset } from '../../src/semantic-models/agent/describe/describe-output';
import { injectFieldDataTypes } from '../../src/semantic-models/agent/utils/inject-field-data-types';
import { checkMetric, createValidatedMetricDryRunner, MetricDryRunner } from '../../src/semantic-models/agent/metrics/metric-checks';
import { DEFAULT_VALUE_INDEX_DENY_PATTERNS } from '../../src/common/schemas/settings.schema';
import { readGold } from '../fixtures/semantic-hard/load';
import { CONNECTION_ID, database, describeIfDb, HardSchema, openHardSchema } from './hard-schema.harness';
import { printTable } from './print-table';

const gold = readGold();

describeIfDb('Component check: fan-out and filter values of metrics on the hard schema', () => {
  jest.setTimeout(240000);
  let hard: HardSchema;
  let datasets: OSIDataset[];
  let profiles: TableProfile[];
  let run: MetricDryRunner;
  const sent: string[] = [];
  const rows: Array<Array<string | number>> = [];

  /** The gold relationships the metrics below join along, and two over tables of this check. */
  const relationships: OSIRelationship[] = [
    ...gold.relationships
      .filter((r) => !r.role)
      .map((r) => ({ name: `${r.from.table}_${r.to.table}`, from: r.from.table, to: r.to.table, from_columns: r.from.columns, to_columns: r.to.columns })),
    { name: 'parcels_depots', from: 'parcels', to: 'depots', from_columns: ['depot_no'], to_columns: ['depot_no'] },
  ];

  beforeAll(async () => {
    hard = await openHardSchema('semantic_hard_metric_checks');
    // Parcels 1 to 4 have no depot, parcel 5 has a depot listed three times: the
    // inner join drops as many rows as it adds, or more
    await hard.client.query(`
      CREATE TABLE parcels (parcel_no integer, depot_no integer, weight integer);
      INSERT INTO parcels VALUES (1, NULL, 1), (2, NULL, 1), (3, NULL, 1), (4, NULL, 1), (5, 7, 1);
      CREATE TABLE depots (depot_no integer, manager text);
      INSERT INTO depots VALUES (7, 'Lucia Herrera'), (7, 'Mateo Vargas'), (7, 'Sofia Ramos');
      ANALYZE parcels, depots;
    `);
    profiles = [];
    for (const table of [...hard.tables, 'depots', 'parcels']) profiles.push(await hard.profile(table));
    datasets = profiles.map((profile) => {
      const { dataset } = buildDataset(profile, database!);
      injectFieldDataTypes(dataset, profile.columns.map((c) => ({ ...c, nativeType: c.dataType, comment: c.comment ?? undefined })));
      return dataset;
    });
    const real = createValidatedMetricDryRunner(hard.discovery, CONNECTION_ID, database!);
    run = async (sql, _datasets, onRow) => {
      sent.push(sql);
      return createValidatedMetricDryRunner(hard.discovery, CONNECTION_ID, database!, onRow)(sql) as ReturnType<typeof real>;
    };
  });
  afterAll(async () => {
    printTable('Metric checks that count rows', ['metric', 'status', 'reason', 'measured rows', 'joined rows'], rows);
    await hard?.close();
  });

  async function check(name: string, expression: string) {
    const outcome = await checkMetric(
      { name, expression, description: '', question: 'q?', datasets: [], synonyms: [] },
      { datasets, relationships, profiles },
      { dryRunEnabled: true, dryRun: run, denyPatterns: DEFAULT_VALUE_INDEX_DENY_PATTERNS, plainAggregate: 'warn' },
    );
    rows.push([name, outcome.checkStatus, outcome.reasonCode ?? '', outcome.evidence.fanOut?.measuredRows ?? '-', outcome.evidence.fanOut?.joinedRows ?? '-']);
    return outcome;
  }
  const count = async (sql: string): Promise<number> => (await hard.client.query(`SELECT count(*)::int AS n FROM ${sql}`)).rows[0].n;

  it('fails a metric whose one-to-many join repeats the rows it adds up', async () => {
    const outcome = await check(
      'freight_by_line',
      'SUM(CASE WHEN shipment_lines.quantity > 0 THEN shipments.freight_amount END)',
    );
    expect(outcome).toMatchObject({ kept: false, checkStatus: 'failed', reasonCode: 'fan_out' });
    expect(outcome.evidence.fanOut).toMatchObject({
      dataset: 'shipments',
      measuredRows: await count('shipments'),
      joinedRows: await count('shipments s LEFT JOIN shipment_lines l ON l.shipment_id = s.shipment_id'),
    });
  });

  it('passes a metric over many-to-one joins', async () => {
    const outcome = await check('shipped_weight_kg', 'SUM(shipment_lines.quantity * product_history.unit_weight_kg)');
    expect(outcome).toMatchObject({ kept: true, checkStatus: 'passed' });
    expect(outcome.evidence.fanOut!.joinedRows).toBe(await count('shipment_lines'));
  });

  it('fails a join that drops as many rows as it repeats', async () => {
    // Totals alone cannot tell: 3 rows come out of the join of 5 parcels
    expect(await count('parcels p JOIN depots d ON d.depot_no = p.depot_no')).toBeLessThan(await count('parcels'));
    const outcome = await check('managed_weight', "SUM(CASE WHEN depots.manager <> '' THEN parcels.weight END)");
    expect(outcome).toMatchObject({ kept: false, reasonCode: 'fan_out' });
    expect(outcome.evidence.fanOut).toMatchObject({ dataset: 'parcels', measuredRows: 5, joinedRows: 7 });
  });

  it('passes a filter on a value the column holds, also through LOWER', async () => {
    for (const expression of [
      "COUNT(CASE WHEN shipments.booking_channel = 'web' THEN shipments.shipment_id END)",
      "COUNT(CASE WHEN LOWER(shipments.booking_channel) = 'web' THEN shipments.shipment_id END)",
    ]) {
      const outcome = await check('web_bookings', expression);
      expect(outcome).toMatchObject({ kept: true, checkStatus: 'passed' });
      expect(outcome.evidence.filterValues).toMatchObject({ outcome: 'passed', checked: 1, unknown: 0 });
    }
  });

  it('tells a filter value the column does not have, without recording it', async () => {
    const wrong = gold.metrics.find((m) => m.wrongFilterValue)!.wrongFilterValue!;
    const filter = `${wrong.table}.${wrong.column} = '${wrong.value}'`;
    const kept = await check('online_bookings', `COUNT(CASE WHEN ${filter} THEN shipments.shipment_id END)`);
    expect(kept).toMatchObject({ kept: true, checkStatus: 'inconclusive', reasonCode: 'filter_value_unknown' });
    expect(kept.evidence.filterValues).toMatchObject({ unknown: 1, fields: [`${wrong.table}.${wrong.column}`] });
    const empty = await check('online_freight', `SUM(CASE WHEN ${filter} THEN shipments.freight_amount END)`);
    expect(empty).toMatchObject({ kept: false, reasonCode: 'filter_value_unknown' });
    expect(JSON.stringify([kept.evidence, empty.evidence])).not.toContain(wrong.value);
  });

  it('looks up no value of a column a deny pattern names', async () => {
    sent.length = 0;
    const outcome = await check('by_email', "COUNT(DISTINCT CASE WHEN employees.email = 'nobody@example.com' THEN employees.badge END)");
    expect(outcome.evidence.filterValues).toMatchObject({ outcome: 'not_run', notChecked: 1 });
    expect(sent.filter((sql) => sql.includes('value_1'))).toEqual([]);
  });
});
