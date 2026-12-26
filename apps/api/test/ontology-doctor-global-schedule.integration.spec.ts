/** TZ.8 (#1158): `GET /api/ontology-doctor/schedule` and its preview. */
import request from 'supertest';
import { DoctorScheduleService } from '../src/ontologies/doctor/doctor-schedule.service';
import { DEFAULT_SYSTEM_SETTINGS } from '../src/common/types/settings.types';
import { setupBaseMocks } from './fixtures/mock-setup.helper';
import {
  authHeader,
  createMockAdminUser,
  createMockContributorUser,
  createMockViewerUser,
} from './helpers/auth-mock.helper';
import { prismaRow } from './helpers/prisma-row.helper';
import { closeTestApp, createTestApp, type TestContext } from './helpers/test-app.helper';
import { resetPrismaMock } from './mocks/prisma.mock';

const PATH = '/api/ontology-doctor/schedule';
const WHO = '123e4567-e89b-42d3-a456-426614174000';
// A Saturday
const NOW = new Date('2026-12-26T12:00:00.000Z');

describe('Ontology Doctor schedule routes', () => {
  let context: TestContext;
  let db: any;

  beforeAll(async () => {
    context = await createTestApp({ useMockDatabase: true });
    (context.module.get(DoctorScheduleService, { strict: false }) as any).clock = () => NOW;
  }, 60000);

  afterAll(() => closeTestApp(context));

  beforeEach(() => {
    resetPrismaMock();
    setupBaseMocks();
    db = context.prismaMock;
    db.user.findMany.mockResolvedValue([]);
  });

  const store = (schedule: object) =>
    db.systemSettings.findUnique.mockResolvedValue(
      prismaRow('SystemSettings', { value: { ...DEFAULT_SYSTEM_SETTINGS, ontologyDoctor: { schedule } } }),
    );
  const get = async (url: string) => {
    const admin = await createMockAdminUser(context);
    return request(context.app.getHttpServer()).get(url).set(authHeader(admin.accessToken));
  };

  describe.each([PATH, `${PATH}/preview?time=06:00&timeZone=UTC`])('%s', (url) => {
    it('401 without a credential', async () => {
      await request(context.app.getHttpServer()).get(url).expect(401);
    });

    it.each([
      ['Contributor', createMockContributorUser],
      ['Viewer', createMockViewerUser],
    ])('403 for a %s (no system_settings:read)', async (_role, create) => {
      const user = await create(context);
      await request(context.app.getHttpServer()).get(url).set(authHeader(user.accessToken)).expect(403);
    });
  });

  it('the defaults: source default, nobody, next slots', async () => {
    store({});
    const { body } = await get(PATH);
    expect(body.data).toEqual({
      enabled: true,
      quick: {
        time: '06:00',
        timeZone: 'UTC',
        source: 'default',
        changedBy: null,
        changedAt: null,
        nextRunAt: '2026-12-27T06:00:00.000Z',
        utcTime: '06:00',
      },
      full: {
        time: '02:00',
        timeZone: 'UTC',
        source: 'default',
        changedBy: null,
        changedAt: null,
        nextRunAt: '2026-12-27T02:00:00.000Z',
        utcTime: '02:00',
        weekday: 0,
        utcWeekday: 0,
      },
    });
  });

  it('set schedules: who changed them, without an email address, and the UTC weekday', async () => {
    store({
      fullTimeZone: 'Asia/Tokyo',
      fullChangedByUserId: WHO,
      fullChangedAt: '2026-12-03T10:00:00.000Z',
      quickTimeUtc: '07:00',
    });
    db.user.findMany.mockResolvedValue([
      { id: WHO, displayName: null, providerDisplayName: 'Lucía Herrera', email: 'lucia@example.com' },
    ]);
    const response = await get(PATH);
    expect(response.body.data.full).toMatchObject({
      source: 'set',
      changedBy: { id: WHO, displayName: 'Lucía Herrera' },
      changedAt: '2026-12-03T10:00:00.000Z',
      weekday: 0,
      utcWeekday: 6,
      utcTime: '17:00',
      nextRunAt: '2026-12-26T17:00:00.000Z',
    });
    // Set before time zones existed: no name or date
    expect(response.body.data.quick).toMatchObject({ source: 'set', changedBy: null, changedAt: null, time: '07:00' });
    expect(JSON.stringify(response.body)).not.toContain('@');
    expect(db.user.findMany).toHaveBeenCalledWith({
      where: { id: { in: [WHO] } },
      select: { id: true, displayName: true, providerDisplayName: true },
    });
  });

  it('a changer whose account is gone is null', async () => {
    store({ quickTime: '07:00', quickChangedByUserId: WHO, quickChangedAt: '2026-12-03T10:00:00.000Z' });
    const { body } = await get(PATH);
    expect(body.data.quick).toMatchObject({ source: 'set', changedBy: null, changedAt: '2026-12-03T10:00:00.000Z' });
  });

  it.each([
    ['daily, none', 'time=06:00&timeZone=America/Mexico_City', '2026-12-27T12:00:00.000Z', '12:00', 0, 'none'],
    ['weekly, another UTC day', 'time=02:00&timeZone=Asia/Tokyo&weekday=0', '2026-12-26T17:00:00.000Z', '17:00', 6, 'none'],
    ['skipped', 'time=02:30&timeZone=Europe/Madrid&weekday=0', '2026-12-27T01:30:00.000Z', '01:30', 0, 'none'],
  ])('preview %s', async (_name, query, nextRunAt, utcTime, utcWeekday, adjusted) => {
    const { status, body } = await get(`${PATH}/preview?${query}`);
    expect(status).toBe(200);
    expect(body.data).toEqual({ nextRunAt, utcTime, utcWeekday, adjusted });
  });

  it.each([
    ['skipped', '2027-03-27T12:00:00.000Z', '2027-03-28T01:30:00.000Z'],
    ['repeated', '2026-10-24T12:00:00.000Z', '2026-10-25T00:30:00.000Z'],
  ])('preview says when the next run is %s by a clock change', async (adjusted, now, nextRunAt) => {
    const service = context.module.get(DoctorScheduleService, { strict: false }) as any;
    service.clock = () => new Date(now);
    try {
      const { body } = await get(`${PATH}/preview?time=02:30&timeZone=Europe/Madrid`);
      expect(body.data).toMatchObject({ adjusted, nextRunAt });
    } finally {
      service.clock = () => NOW;
    }
  });

  it.each([
    '',
    'time=06:00',
    'timeZone=UTC',
    'time=6:00&timeZone=UTC',
    'time=24:00&timeZone=UTC',
    'time=06:00&timeZone=CST',
    'time=06:00&timeZone=%2B02:00',
    'time=06:00&timeZone=',
    'time=06:00&timeZone=UTC&weekday=7',
    'time=06:00&timeZone=UTC&weekday=-1',
    'time=06:00&timeZone=UTC&weekday=',
    'time=06:00&timeZone=UTC&weekday=1.5',
  ])('preview 400 for "%s"', async (query) => {
    expect((await get(`${PATH}/preview?${query}`)).status).toBe(400);
  });
});
