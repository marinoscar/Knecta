/**
 * Component check (SCE.2, #1336): which rows a profile of generation read. The
 * `shipments` table of the hard schema is larger than the sample, its ids grow
 * in the order the rows were written and its first 1,500 rows differ from the
 * rest. Opt-in, see `hard-schema.harness.ts`.
 */
import type { TableProfile } from '../../src/semantic-models/agent/profile/table-profile';
import { PROFILE_SAMPLE_BASELINE } from './baseline';
import { describeIfDb, HardSchema, openHardSchema, profileSettings } from './hard-schema.harness';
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
});
