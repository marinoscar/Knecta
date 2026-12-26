import { describe, expect, it, jest, beforeAll, beforeEach, afterEach } from '@jest/globals';

/** The CLI's one date formatter and where its zone comes from (TZ.11, #1161). */

const mockApiRequest = jest.fn<any>();

jest.unstable_mockModule('../../src/lib/api-client.js', () => ({
  apiRequest: mockApiRequest,
}));

/** The zone the machine is said to be in, so no test depends on the real one. */
const MACHINE = 'Asia/Kolkata';
const AT = '2026-12-26T15:14:00.000Z';

const me = (data: unknown, status = 200) => async () => new Response(JSON.stringify({ data }), { status });

describe('utils/time', () => {
  let time: typeof import('../../src/utils/time.js');

  beforeAll(async () => {
    time = await import('../../src/utils/time.js');
  });

  beforeEach(() => {
    const real = Intl.DateTimeFormat.prototype.resolvedOptions;
    jest.spyOn(Intl.DateTimeFormat.prototype, 'resolvedOptions').mockImplementation(function (this: Intl.DateTimeFormat) {
      return { ...real.call(this), timeZone: MACHINE };
    });
    time.resetCliTime();
  });

  afterEach(() => time.resetCliTime());

  describe('formatCliTime', () => {
    it.each([null, undefined, ''])('prints - for %p', (value) => {
      expect(time.formatCliTime(value, { utc: true })).toBe('-');
    });

    it('prints a text it cannot read as it is', () => {
      expect(time.formatCliTime('soon', { zone: 'UTC' })).toBe('soon');
    });

    it.each([
      ['west of UTC, on the day before', '2026-01-01T03:00:00Z', 'America/Los_Angeles', '2025-12-31 19:00'],
      ['winter time', '2026-01-15T12:00:00Z', 'America/New_York', '2026-01-15 07:00'],
      ['summer time', '2026-07-15T12:00:00Z', 'America/New_York', '2026-07-15 08:00'],
      ['a half-hour zone', '2026-12-26T15:14:00Z', 'Asia/Kolkata', '2026-12-26 20:44'],
      ['midnight as 00:00', '2026-12-26T00:00:00Z', 'UTC', '2026-12-26 00:00'],
      ['midnight of a zone as 00:00', '2026-12-26T06:00:00Z', 'America/Mexico_City', '2026-12-26 00:00'],
    ])('prints %s and names the zone', (_name, iso, zone, text) => {
      expect(time.formatCliTime(iso, { zone })).toBe(`${text} ${zone}`);
    });

    it('takes a number of milliseconds, and leaves the zone to a column header', () => {
      expect(time.formatCliTime(Date.parse(AT), { zone: 'America/Mexico_City', label: false })).toBe('2026-12-26 09:14');
    });

    it('prints UTC when utc is set, whatever the zone', () => {
      expect(time.formatCliTime(AT, { utc: true, zone: 'Asia/Tokyo' })).toBe('2026-12-26 15:14 UTC');
    });

    it.each([['Mars/Olympus_Mons'], [null], [undefined]])('uses and names the machine zone for the zone %p', (zone) => {
      expect(time.formatCliTime(AT, { zone })).toBe(`2026-12-26 20:44 ${MACHINE}`);
    });
  });

  describe('cliTimeOptions', () => {
    it('takes the zone of the profile and reads it once per process', async () => {
      mockApiRequest.mockImplementation(me({ timeZone: 'America/Mexico_City' }));
      const [first, second] = await Promise.all([time.cliTimeOptions(), time.cliTimeOptions()]);
      const third = await time.cliTimeOptions();

      for (const options of [first, second, third]) {
        expect(options).toEqual({ utc: false, zone: 'America/Mexico_City' });
      }
      expect(mockApiRequest).toHaveBeenCalledTimes(1);
      expect(mockApiRequest.mock.calls[0][0]).toBe('/auth/me');
    });

    it.each([
      ['the call fails', async () => Promise.reject(new Error('Not authenticated'))],
      ['the API refuses it', me({ timeZone: 'America/Mexico_City' }, 500)],
      ['no zone is saved', me({ timeZone: null })],
      ['the saved zone is unknown here', me({ timeZone: 'Mars/Olympus_Mons' })],
    ])('takes the machine zone when %s', async (_name, reply) => {
      mockApiRequest.mockImplementation(reply);
      await expect(time.cliTimeOptions()).resolves.toEqual({ utc: false, zone: MACHINE });
    });

    it('makes no call with --utc', async () => {
      time.setUtc(true);
      await expect(time.cliTimeOptions()).resolves.toEqual({ utc: true, zone: 'UTC' });
      expect(time.localTimeOptions()).toEqual({ utc: true, zone: 'UTC' });
      expect(mockApiRequest).not.toHaveBeenCalled();
    });

    it('localTimeOptions takes the machine zone without a call', () => {
      expect(time.localTimeOptions()).toEqual({ utc: false, zone: MACHINE });
      expect(mockApiRequest).not.toHaveBeenCalled();
    });

    it('resetCliTime forgets the flag and the zone read before', async () => {
      mockApiRequest.mockImplementation(me({ timeZone: 'America/Mexico_City' }));
      await time.cliTimeOptions();
      time.setUtc(true);
      time.resetCliTime();
      mockApiRequest.mockImplementation(me({ timeZone: 'Asia/Tokyo' }));

      await expect(time.cliTimeOptions()).resolves.toEqual({ utc: false, zone: 'Asia/Tokyo' });
      expect(mockApiRequest).toHaveBeenCalledTimes(2);
    });
  });
});
