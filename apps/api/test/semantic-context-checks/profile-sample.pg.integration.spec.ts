/**
 * Component check (SCE.2, #1336): which rows a profile of generation read. The
 * `shipments` table of the hard schema is larger than the sample, its ids grow
 * in the order the rows were written and its first 1,500 rows differ from the
 * rest. Opt-in, see `hard-schema.harness.ts`.
 */
import { profileTable, type TableProfile } from '../../src/semantic-models/agent/profile/table-profile';
import { PROFILE_SAMPLE_BASELINE } from './baseline';
import { CONNECTION_ID, database, describeIfDb, HardSchema, openHardSchema, profileSettings } from './hard-schema.harness';
import { printTable } from './print-table';

describeIfDb('Component check: the rows a profile read', () => {
  jest.setTimeout(120000);
  let hard: HardSchema;
  let profile: TableProfile;

  beforeAll(async () => {
    hard = await openHardSchema('semantic_hard_profile');
    profile = await hard.profile('shipments');
  });
  afterAll(async () => {
    await hard?.close();
  });

  it('prints what the sample saw against the whole table and holds the baseline', async () => {
    const column = (name: string) => profile.columns.find((c) => c.name === name)!;
    const whole = (
      await hard.client.query(
        `SELECT count(*)::int AS rows, min(shipment_id) AS low, max(shipment_id) AS high,
                array_agg(DISTINCT booking_channel ORDER BY booking_channel) AS channels,
                count(DISTINCT status_code)::int AS statuses FROM shipments`,
      )
    ).rows[0];
    const id = column('shipment_id');
    const channels = [...column('booking_channel').sampleValues].sort();
    printTable(
      `Profile of shipments (sample limit ${profileSettings().sampleRows})`,
      ['evidence', 'whole table', 'profile'],
      [
        ['rows read', whole.rows, profile.sampledRows ?? '-'],
        ['shipment_id range', `${whole.low}..${whole.high}`, `${id.min}..${id.max}`],
        ['booking_channel values', whole.channels.join(', '), channels.join(', ')],
        ['status_code distinct', whole.statuses, column('status_code').distinctCount ?? '-'],
      ],
    );

    expect({
      sampledRows: profile.sampledRows,
      lowestShipmentId: Number(id.min),
      highestShipmentId: Number(id.max),
      channelsSeen: channels,
      statusCodesSeen: column('status_code').distinctCount,
    }).toEqual(PROFILE_SAMPLE_BASELINE);
  });

  /** #1345: where no random sample can be taken, or it misses, the first rows are read and said to be. */
  it('reads the first rows of a view, and of a table whose row estimate is far from the truth', async () => {
    await hard.client.query('CREATE VIEW shipments_view AS SELECT * FROM shipments');
    const profileOf = (tableFQN: string, rowCountEstimate: number | null) =>
      profileTable(hard.discovery, {
        connectionId: CONNECTION_ID, databaseName: database!, tableFQN, foreignKeys: [], rowCountEstimate, settings: profileSettings(),
      });
    const listed = (await hard.discovery.listTables(CONNECTION_ID, database!, hard.schema)).data;
    const view = await profileOf(`${hard.schema}.shipments_view`, listed.find((t) => t.name === 'shipments_view')!.rowCountEstimate ?? null);
    // A billion rows stated for 6,000: the share asked for gives almost no row
    const stale = await profileOf(`${hard.schema}.shipments`, 1_000_000_000);
    for (const p of [view, stale]) {
      expect(p).toMatchObject({ sampleKind: 'first_rows', sampledRows: 1000, status: 'profiled' });
      expect(p.columns.find((c) => c.name === 'shipment_id')).toMatchObject({ min: '1', max: '1000' });
    }
    // An engine that refuses the sampling clause: a view takes none, so ask for one as for a table
    const refused = await profileOf(`${hard.schema}.shipments_view`, 6000);
    expect(refused).toMatchObject({ sampleKind: 'first_rows', sampledRows: 1000, status: 'profiled' });
  });
});

