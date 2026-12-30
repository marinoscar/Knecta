/** ACC.5 (#1379): a run is its model's; one without a model is its starter's and an administrator's. */
import { HttpException } from '@nestjs/common';
import { OpenAccessService } from '../../../../test/helpers/open-access';
import { assertRunAccess, runWhere, type RunOwner } from '../run-access';

const MARIA = { id: 'maria', roles: ['contributor'] };
const ADMIN = { id: 'admin', roles: ['admin'] };
const run = (over: Partial<RunOwner> = {}): RunOwner => ({ id: 'run-1', semanticModelId: 'model-1', createdByUserId: 'pedro', ...over });

function access(level: 'use' | 'edit' | 'owner' | null) {
  const service = new OpenAccessService({} as never);
  service.levelFor = () => level;
  return service;
}
const outcome = (work: Promise<unknown>) => work.then(() => 200, (e: HttpException) => e.getStatus());

describe('assertRunAccess', () => {
  it('takes the level of the model of the run', async () => {
    expect(await outcome(assertRunAccess(access('edit'), MARIA, 'run-1', run(), 'edit'))).toBe(200);
    expect(await outcome(assertRunAccess(access('use'), MARIA, 'run-1', run(), 'use'))).toBe(200);
    expect(await outcome(assertRunAccess(access('use'), MARIA, 'run-1', run(), 'edit'))).toBe(403);
  });

  it('having started a run gives no access to it once it has a model', async () => {
    expect(await outcome(assertRunAccess(access(null), MARIA, 'run-1', run({ createdByUserId: MARIA.id }), 'use'))).toBe(404);
  });

  it('a run without a model is its starter\'s and an administrator\'s', async () => {
    const own = run({ semanticModelId: null, createdByUserId: MARIA.id });
    expect(await outcome(assertRunAccess(access(null), MARIA, 'run-1', own, 'edit'))).toBe(200);
    expect(await outcome(assertRunAccess(access(null), ADMIN, 'run-1', own, 'edit'))).toBe(200);
    expect(await outcome(assertRunAccess(access(null), MARIA, 'run-1', run({ semanticModelId: null }), 'use'))).toBe(404);
    expect(await outcome(assertRunAccess(access(null), MARIA, 'run-1', run({ semanticModelId: null, createdByUserId: null }), 'use'))).toBe(404);
  });

  it('answers an unknown run and one without access with the same words', async () => {
    const answer = (found: RunOwner | null) => assertRunAccess(access(null), MARIA, 'run-1', found, 'use').catch((e: HttpException) => e.getResponse());
    expect(await answer(run())).toEqual(await answer(null));
    expect(JSON.stringify(await answer(run()))).not.toContain('model-1');
  });
});

describe('runWhere', () => {
  it('an administrator sees every run; anyone else those of their models and their own without one', () => {
    expect(runWhere(access(null), ADMIN)).toEqual({});
    expect(runWhere(access('use'), MARIA)).toEqual({
      OR: [{ semanticModel: { is: expect.anything() } }, { semanticModelId: null, createdByUserId: 'maria' }],
    });
  });
});
