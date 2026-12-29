import { DOMAINS } from './tables.mjs';

const OPTIONS = {
  load: ['database', 'as-of', 'scale', 'domains', 'seed', 'reader'],
  refresh: ['database', 'as-of'],
  check: ['database', 'max-age-hours'],
  status: ['database'],
  keep: ['database', 'at', 'scale', 'domains', 'seed', 'reader'],
  sql: ['out', 'as-of', 'scale', 'domains', 'seed', 'reader'],
};

export function parseArgs(argv) {
  const [command, ...rest] = argv;
  if (command === '--help' || command === 'help') return { command: 'help' };
  if (!Object.hasOwn(OPTIONS, command ?? '')) throw new Error(command ? `Unknown command ${command}` : 'A command is missing');
  const given = {};
  for (let i = 0; i < rest.length; i += 2) {
    const name = rest[i].replace(/^--/, '');
    if (!rest[i].startsWith('--') || !OPTIONS[command].includes(name)) throw new Error(`${command} has no option ${rest[i]}`);
    if (rest[i + 1] === undefined || rest[i + 1].startsWith('--')) throw new Error(`--${name} needs a value`);
    given[name] = rest[i + 1];
  }
  if (command === 'sql' && !given.out) throw new Error('--out is missing');

  const scale = Number(given.scale ?? 1);
  if (!(scale >= 0.1 && scale <= 10) || !/^\d*\.?\d{1,2}$/.test(given.scale ?? '1')) throw new Error('--scale must be from 0.1 to 10, with at most two decimals');
  const wanted = given.domains?.split(',').map((d) => d.trim()) ?? DOMAINS;
  const unknown = wanted.filter((d) => !DOMAINS.includes(d));
  if (unknown.length) throw new Error(`Unknown domain ${unknown.join(', ')}. The domains are ${DOMAINS.join(', ')}`);
  const maxAgeHours = Number(given['max-age-hours'] ?? 30);
  if (!(maxAgeHours > 0)) throw new Error('--max-age-hours must be a number above 0');
  const at = given.at ?? '02:15';
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(at)) throw new Error('--at must be a time of day in UTC, HH:MM');
  return {
    command,
    at,
    reader: given.reader ?? '',
    database: given.database ?? '',
    out: given.out ?? '',
    asOf: given['as-of'] ?? '',
    seed: given.seed ?? 'alameda',
    scale,
    domains: DOMAINS.filter((d) => wanted.includes(d)), // one order, whatever was typed
    maxAgeHours,
  };
}
