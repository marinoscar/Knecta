// The data of the semantic context journey (#1351, epic #1334), for
// `long-running.mjs --suite semantic-context`: the hard test schema of #1336
// (no declared keys, mixed-case names, a table of 150 columns) and one table in a
// second schema, in one PostgreSQL database with a tested connection. Invented
// data only, no model call.
import { readFileSync } from 'node:fs';

const fixture = (file) => readFileSync(new URL(`../../apps/api/test/fixtures/semantic-hard/${file}`, import.meta.url), 'utf8');

/** A sentence of a file the spec adds later: the stand-in model says whether it read it. */
export const RULE = 'a credit note is negative';

/** The stand-in model's description of a table says whether the call read the rule. */
export function describe(prompt, answer) {
  const table = /^Table: (\S+)/m.exec(prompt)?.[1].split('.').at(-1) ?? 'table';
  answer.dataset.description = `Rows of ${table}.${prompt.includes(RULE) ? ' Credit notes are negative.' : ''}`;
  return answer;
}

export async function prepare({ api, client, database, connection }) {
  await client.query('CREATE SCHEMA semantic_hard');
  await client.query('SET search_path TO semantic_hard');
  await client.query(fixture('schema.sql'));
  await client.query(fixture('data.sql'));
  await client.query(`CREATE SCHEMA freight_reference;
    CREATE TABLE freight_reference.holiday_calendar (holiday_date date, holiday_name text);
    INSERT INTO freight_reference.holiday_calendar VALUES ('2026-01-01', 'New year');`);

  const { data } = await api('POST', '/connections', {
    name: 'Freight warehouse',
    dbType: 'postgresql',
    host: connection.host,
    port: connection.port,
    databaseName: database,
    username: connection.user,
    password: connection.password,
  });
  const test = await api('POST', `/connections/${data.id}/test`);
  if (test.data?.success === false) throw new Error('the connection failed its test');
  return { E2E_SC_DATABASE: database, E2E_SC_RULE: RULE };
}
