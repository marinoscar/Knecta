/** SMQ.2 (#310): a run that fails outside the graph still gets a report. */
import { Logger } from '@nestjs/common';
import { INTERNAL_FAILURE } from './runs/run-steps';
import { startedRun } from './runs/__tests__/helpers/run-store';
import { asAdmin } from '../../test/helpers/people';

describe('the report of a run that ends outside the graph', () => {
  beforeEach(() => {
    for (const level of ['log', 'warn', 'error'] as const) jest.spyOn(Logger.prototype, level).mockImplementation(() => undefined);
  });
  afterEach(() => jest.restoreAllMocks());

  it('is a minimal failed report when the run has none', async () => {
    const { row, done } = await startedRun(async () => Promise.reject(new Error('provider unavailable')));
    await done;
    expect(row).toMatchObject({
      status: 'failed',
      errorMessage: INTERNAL_FAILURE,
      report: {
        version: 1,
        outcome: 'failed',
        datasets: { selected: 2, generated: 0, failed: [] },
        validation: { fatal: [INTERNAL_FAILURE] },
        review: { ran: false, skippedReason: 'run_failed' },
      },
    });
  });

  it('is the one the graph already wrote', async () => {
    const report = { version: 1, outcome: 'failed' };
    const { row, done } = await startedRun(async ({ row }) => {
      row.report = report;
      throw new Error('x');
    });
    await done;
    expect(row).toMatchObject({ status: 'failed', report });
  });

  it('is not there while the run works', async () => {
    let finish = () => {};
    const { row, done } = await startedRun(() => new Promise<void>((resolve) => (finish = resolve)));
    await new Promise((resolve) => setImmediate(resolve));
    expect(row).toMatchObject({ status: 'executing', report: null });
    finish();
    await done;
  });

  it('leaves a cancelled run cancelled when the aborted graph reports a failure (SMQ.14)', async () => {
    const { row, done, service } = await startedRun(
      ({ signal }) => new Promise((_resolve, reject) => signal.addEventListener('abort', () => reject(new Error('Aborted')))),
    );
    await service.cancelRun('run-1', asAdmin('u1'));
    await done;
    expect(row).toMatchObject({ status: 'cancelled', report: null });
    expect(row.errorMessage ?? null).toBeNull();
  });
});
