// The search behind `TimeZonePicker`: a zone is found by its id and, where the
// browser can list the zones of a country, by the English country name.

/** Case, `_` and spaces do not count: "new york" finds "America/New_York". */
const fold = (text: string) => text.toLowerCase().replace(/[\s_]+/g, '');

type RegionLocale = Intl.Locale & { getTimeZones?: () => string[] | undefined; timeZones?: string[] };

const LETTERS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';

let countries: Map<string, string[]> | undefined;

/** Zone id to the folded names of its countries; empty where the browser cannot tell. */
function countriesByZone(): Map<string, string[]> {
  if (countries) return countries;
  const found = new Map<string, string[]>();
  try {
    const names = new (
      Intl as typeof Intl & {
        DisplayNames: new (locales: string[], options: { type: 'region' }) => { of(code: string): string | undefined };
      }
    ).DisplayNames(['en'], { type: 'region' });
    for (const first of LETTERS) {
      for (const second of LETTERS) {
        const region = first + second;
        const name = names.of(region);
        if (!name || name === region) continue;
        const locale = new Intl.Locale('und', { region }) as RegionLocale;
        const zones = locale.getTimeZones?.() ?? locale.timeZones;
        for (const zone of zones ?? []) found.set(zone, [...(found.get(zone) ?? []), fold(name)]);
      }
    }
  } catch {
    // No `Intl.DisplayNames` or `Intl.Locale`: ids only.
  }
  countries = found;
  return found;
}

/** The zones that match: those matched by their id first, then by a country. */
export function searchZones(zones: readonly string[], query: string): string[] {
  const needle = fold(query);
  if (!needle) return [...zones];
  const byId = zones.filter((zone) => fold(zone).includes(needle));
  const byCountry = zones.filter(
    (zone) => !byId.includes(zone) && countriesByZone().get(zone)?.some((name) => name.includes(needle)),
  );
  return [...byId, ...byCountry];
}
