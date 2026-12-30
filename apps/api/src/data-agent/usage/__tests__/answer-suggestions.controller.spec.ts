import { AccessGuard } from '../../../access/access.guard';
import { HttpException } from '@nestjs/common';
import { GUARDS_METADATA } from '@nestjs/common/constants';
import { ZodValidationException } from 'nestjs-zod';
import { PERMISSIONS } from '../../../common/constants/roles.constants';
import { PERMISSIONS_KEY } from '../../../auth/decorators/permissions.decorator';
import { DiagnosticsEnabledGuard } from '../../diagnostics/diagnostics-enabled.guard';
import { AnswerSuggestionsController, SUGGESTIONS_RATE_LIMIT } from '../answer-suggestions.controller';
import { dismissedQuerySchema, PatternKeyPipe, suggestionsQuerySchema } from '../dto/suggestions.dto';
import { UsageEnabledGuard } from '../usage-enabled.guard';

const READS = ['list', 'dismissed'] as const;
const WRITES = ['dismiss', 'restore'] as const;
const ROUTES = [...READS, ...WRITES];

describe('AnswerSuggestionsController', () => {
  it.each(ROUTES)('%s needs its permissions and both switches', (route) => {
    const handler = AnswerSuggestionsController.prototype[route];
    const write = (WRITES as readonly string[]).includes(route);
    expect(Reflect.getMetadata(PERMISSIONS_KEY, handler)).toEqual([PERMISSIONS.DATA_AGENT_DIAGNOSTICS, ...(write ? [PERMISSIONS.ONTOLOGIES_WRITE] : [])]);
    const guards = Reflect.getMetadata(GUARDS_METADATA, handler);
    expect(guards.slice(-3)).toEqual([DiagnosticsEnabledGuard, UsageEnabledGuard, AccessGuard]);
    expect(guards.length).toBeGreaterThan(3);
  });

  it.each(ROUTES)('%s has its own limit per user', async (route) => {
    const controller = new AnswerSuggestionsController({ list: jest.fn(), dismissed: jest.fn(), dismiss: jest.fn(), restore: jest.fn() } as never);
    const call = (name: (typeof ROUTES)[number], user: string, res = { header: jest.fn() }) => (controller[name] as any)('o', {}, user, res);
    for (let i = 0; i < SUGGESTIONS_RATE_LIMIT; i++) await call(route, 'ana');
    const res = { header: jest.fn() };
    const refused = await call(route, 'ana', res).catch((e: unknown) => e);
    expect(refused).toBeInstanceOf(HttpException);
    expect([refused.getStatus(), refused.getResponse().code]).toEqual([429, 'TOO_MANY_REQUESTS']);
    expect(res.header).toHaveBeenCalledWith('Retry-After', expect.any(String));
    await call(route, 'luis');
    for (const other of ROUTES.filter((r) => r !== route)) await call(other, 'ana');
  });

  it('a pattern key is 64 lower-case hex characters', () => {
    const pipe = new PatternKeyPipe();
    expect(pipe.transform('0f'.repeat(32))).toBe('0f'.repeat(32));
    for (const bad of ['', 'dismissed', '0f'.repeat(31), '0F'.repeat(32), `${'0f'.repeat(32)}\n`]) {
      expect(() => pipe.transform(bad)).toThrow(ZodValidationException);
    }
  });

  it('pages of 20, at most 50, and an ordered period', () => {
    expect(suggestionsQuerySchema.parse({})).toEqual({ page: 1, pageSize: 20 });
    expect(suggestionsQuerySchema.parse({ pageSize: '50' }).pageSize).toBe(50);
    expect(dismissedQuerySchema.parse({ page: '2' })).toEqual({ page: 2, pageSize: 20 });
    const period = { from: '2026-12-02T00:00:00Z', to: '2026-12-01T00:00:00Z' };
    for (const bad of [{ pageSize: '51' }, { page: '0' }, { from: '2026-12-01' }, period]) expect(suggestionsQuerySchema.safeParse(bad).success).toBe(false);
  });
});
