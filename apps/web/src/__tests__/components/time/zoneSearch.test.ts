// The zone search behind TimeZonePicker (#1153). The country names are cached
// in the module, so every test imports it afresh.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const ZONES = ['America/Mexico_City', 'America/New_York', 'America/Tijuana', 'Europe/Madrid'];

const RealLocale = Intl.Locale;
const intl = Intl as unknown as { Locale: unknown };

/** A browser that lists the zones of a country, as a method or as a getter. */
function localeWithZones(how: 'getTimeZones' | 'timeZones') {
  return class {
    region: string;
    constructor(_tag: string, options: { region: string }) {
      this.region = options.region;
      const zones = options.region === 'MX' ? ['America/Mexico_City', 'America/Tijuana'] : [];
      Object.assign(this, how === 'getTimeZones' ? { getTimeZones: () => zones } : { timeZones: zones });
    }
  };
}

const load = async () => (await import('../../../components/time/zoneSearch')).searchZones;

beforeEach(() => vi.resetModules());
afterEach(() => {
  intl.Locale = RealLocale;
});

describe('searchZones by id', () => {
  it('returns every zone for an empty or blank search', async () => {
    const searchZones = await load();
    expect(searchZones(ZONES, '')).toEqual(ZONES);
    expect(searchZones(ZONES, ' _ ')).toEqual(ZONES);
  });

  it.each(['new york', 'NEW_YORK', 'NewYork', 'new_york'])('finds America/New_York with "%s"', async (query) => {
    const searchZones = await load();
    expect(searchZones(ZONES, query)).toEqual(['America/New_York']);
  });
});

describe('searchZones by country name', () => {
  it.each(['getTimeZones', 'timeZones'] as const)('matches the English country name with Intl.Locale %s', async (how) => {
    intl.Locale = localeWithZones(how);
    const searchZones = await load();
    expect(searchZones(ZONES, 'mexico')).toEqual(['America/Mexico_City', 'America/Tijuana']);
    expect(searchZones(ZONES, 'MEX')).toEqual(['America/Mexico_City', 'America/Tijuana']);
  });

  it('puts the zones matched by id before those matched by country', async () => {
    intl.Locale = localeWithZones('getTimeZones');
    const searchZones = await load();
    expect(searchZones(['America/Tijuana', 'America/Mexico_City'], 'mex')).toEqual(['America/Mexico_City', 'America/Tijuana']);
  });

  it('matches ids only when Intl.Locale cannot list zones', async () => {
    intl.Locale = class {};
    const searchZones = await load();
    expect(searchZones(ZONES, 'mex')).toEqual(['America/Mexico_City']);
  });

  it('matches ids only, without throwing, when there is no Intl.Locale', async () => {
    intl.Locale = undefined;
    const searchZones = await load();
    expect(searchZones(ZONES, 'mex')).toEqual(['America/Mexico_City']);
    expect(searchZones(ZONES, 'spain')).toEqual([]);
  });
});
