import { Prisma } from '@prisma/client';
import { JOB_COLUMNS, withoutJobColumns } from '../../src/common/jobs/job-columns';

/**
 * #874 (epic #812) invariant: the columns a job keeps for itself never reach a
 * client. `withoutJobColumns` takes them out, and only those it knows: a new
 * one must be listed. That each service uses it is proven on real responses
 * (`test/openapi/openapi-real-responses.spec.ts`).
 */
const LOOKS_LIKE_ONE = /^(claimToken|heartbeat|(cancel|stop|answerNow)Request)/;

describe('job columns', () => {
  it('lists every one of the schema', () => {
    const columns = Prisma.dmmf.datamodel.models.flatMap((m) => m.fields.map((f) => f.name)).filter((name) => LOOKS_LIKE_ONE.test(name));
    expect(columns).toEqual(expect.arrayContaining(['claimToken', 'heartbeatAt']));
    expect(columns.filter((name) => !(JOB_COLUMNS as readonly string[]).includes(name))).toEqual([]);
  });

  it('takes them out and leaves the rest, and the row itself, as they were', () => {
    const row = { id: '1', status: 'running', claimToken: 't', heartbeatAt: new Date(), stopRequestedAt: null, answerNowRequestedAt: null, cancelRequestedAt: null };
    expect(withoutJobColumns(row)).toEqual({ id: '1', status: 'running' });
    expect(row.claimToken).toBe('t');
  });
});
