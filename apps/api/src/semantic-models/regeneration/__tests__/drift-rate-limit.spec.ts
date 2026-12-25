/**
 * S8 (security review of epic #666): `GET /api/semantic-models/:id/drift`
 * reads the live catalog of every source and runs each dataset query with zero
 * rows. It is limited per user, like the other routes that read a warehouse.
 */
import { HttpException } from '@nestjs/common';
import { SemanticModelRegenerationController } from '../regeneration.controller';
import { DRIFT_RATE_LIMIT, SemanticModelRegenerationService } from '../regeneration.service';

const ID = '8f5c2d0e-0000-4000-8000-000000000001';

function setup() {
  const service = new SemanticModelRegenerationService({} as never, {} as never, {} as never, {} as never, {} as never);
  const drift = jest.spyOn(service, 'drift').mockResolvedValue({ ok: true } as never);
  const controller = new SemanticModelRegenerationController(service);
  const call = (userId: string) => controller.drift(ID, { id: userId } as never);
  return { call, drift };
}

describe('drift is limited per user', () => {
  afterEach(() => jest.useRealTimers());

  it(`answers ${DRIFT_RATE_LIMIT} requests of a user in a minute, then 429 without reading anything`, async () => {
    expect(DRIFT_RATE_LIMIT).toBe(20);
    const t = setup();
    for (let i = 0; i < DRIFT_RATE_LIMIT; i += 1) await t.call('u-1');
    expect(t.drift).toHaveBeenCalledTimes(DRIFT_RATE_LIMIT);

    const error = await t.call('u-1').then(
      () => null,
      (e: unknown) => e,
    );
    expect(error).toBeInstanceOf(HttpException);
    expect((error as HttpException).getStatus()).toBe(429);
    expect((error as HttpException).getResponse()).toMatchObject({ code: 'TOO_MANY_REQUESTS', details: { retryAfterSeconds: expect.any(Number) } });
    expect(t.drift).toHaveBeenCalledTimes(DRIFT_RATE_LIMIT);
  });

  it('counts each user on their own, and opens again after the minute', async () => {
    jest.useFakeTimers({ now: new Date('2026-12-24T10:00:00.000Z') });
    const t = setup();
    for (let i = 0; i < DRIFT_RATE_LIMIT; i += 1) await t.call('u-1');
    await expect(t.call('u-1')).rejects.toBeInstanceOf(HttpException);
    await expect(t.call('u-2')).resolves.toEqual({ ok: true });
    jest.setSystemTime(new Date('2026-12-24T10:01:01.000Z'));
    await expect(t.call('u-1')).resolves.toEqual({ ok: true });
  });
});
