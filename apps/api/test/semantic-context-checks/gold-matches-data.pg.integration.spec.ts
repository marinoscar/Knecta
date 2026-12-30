/**
 * The gold file of the hard schema says what its data holds (SCE.2, #1336):
 * a check that measures against a wrong gold measures nothing. Opt-in, see
 * `hard-schema.harness.ts`.
 */
import { GoldKey, readGold } from '../fixtures/semantic-hard/load';
import { describeIfDb, HardSchema, openHardSchema, profileSettings } from './hard-schema.harness';

const gold = readGold();
const q = (name: string) => `"${name}"`;
const cols = (alias: string, key: GoldKey) => key.columns.map((c) => `${alias}.${q(c)}`);
const label = (key: GoldKey) => `${key.table}.${key.columns.join('+')}`;

describeIfDb('Hard schema: gold.json matches the data (PostgreSQL integration)', () => {
  jest.setTimeout(120000);
  let hard: HardSchema;

  beforeAll(async () => {
    hard = await openHardSchema('semantic_hard_gold');
  });
  afterAll(async () => {
    await hard?.close();
  });

  const one = async (sql: string, values: unknown[] = []) => Object.values((await hard.client.query(sql, values)).rows[0])[0];
  const count = async (sql: string, values: unknown[] = []) => Number(await one(sql, values));

  it('declares no primary key, foreign key or unique index', async () => {
    expect(await count('SELECT count(*) FROM pg_constraint c JOIN pg_namespace n ON n.oid = c.connamespace WHERE n.nspname = $1', [hard.schema])).toBe(0);
    expect(await count('SELECT count(*) FROM pg_indexes WHERE schemaname = $1', [hard.schema])).toBe(0);
  });

  it('has a table of 150 columns, mixed-case names and a table larger than the profile sample', async () => {
    expect(
      await count('SELECT count(*) FROM information_schema.columns WHERE table_schema = $1 AND table_name = $2', [hard.schema, 'shipment_telemetry']),
    ).toBe(150);
    expect(hard.tables).toEqual(expect.arrayContaining(['CustomerAccounts', 'CustomerAccounts_old', 'shipments_2024']));
    expect(await count('SELECT count(*) FROM shipments')).toBeGreaterThan(profileSettings().sampleRows);
  });

  it.each(gold.keys.map((k) => [label(k), k] as const))('key %s is unique and never null', async (_, key) => {
    const rows = await count(`SELECT count(*) FROM ${q(key.table)}`);
    const distinct = await count(`SELECT count(*) FROM (SELECT DISTINCT ${cols('t', key).join(', ')} FROM ${q(key.table)} t) d`);
    const nulls = await count(`SELECT count(*) FROM ${q(key.table)} t WHERE ${cols('t', key).map((c) => `${c} IS NULL`).join(' OR ')}`);
    expect(rows).toBeGreaterThan(0);
    expect({ distinct, nulls }).toEqual({ distinct: rows, nulls: 0 });
  });

  const contained = gold.relationships.map((r) => [`${label(r.from)} -> ${label(r.to)}`, r] as const);

  it.each(contained)('relationship %s is contained and its target is a gold key', async (_, r) => {
    expect(gold.keys.map(label)).toContain(label(r.to));
    const on = r.from.columns.map((c, i) => `t.${q(r.to.columns[i])} = f.${q(c)}`).join(' AND ');
    const present = cols('f', r.from).map((c) => `${c} IS NOT NULL`).join(' AND ');
    const from = `FROM ${q(r.from.table)} f WHERE ${present}`;
    expect(await count(`SELECT count(*) ${from}`)).toBeGreaterThan(0);
    expect(await count(`SELECT count(*) ${from} AND NOT EXISTS (SELECT 1 FROM ${q(r.to.table)} t WHERE ${on})`)).toBe(0);
  });

  it.each(gold.conditionalRelationships.map((r) => [`${label(r.from)} -> ${label(r.to)}`, r] as const))(
    'conditional relationship %s matches one row with its condition, and several without it',
    async (_, r) => {
      const on = r.from.columns.map((c, i) => `t.${q(r.to.columns[i])} = f.${q(c)}`).join(' AND ');
      const matches = (where: string) => `SELECT count(*) FROM ${q(r.from.table)} f WHERE (SELECT count(*) FROM ${q(r.to.table)} t WHERE ${where})`;
      expect(await count(`${matches(`${on} AND ${r.condition}`)} <> 1`)).toBe(0);
      expect(await count(`${matches(on)} > 1`)).toBeGreaterThan(0);
    },
  );

  it.each(gold.archiveTables.map((a) => [a.table, a] as const))('archive copy %s holds rows of its live table only', async (_, a) => {
    expect(await count(`SELECT count(*) FROM ${q(a.table)}`)).toBeGreaterThan(0);
    expect(await count(`SELECT count(*) FROM (SELECT * FROM ${q(a.table)} EXCEPT SELECT * FROM ${q(a.copyOf)}) d`)).toBe(0);
  });

  it('has five metrics', () => {
    expect(gold.metrics).toHaveLength(5);
  });

  it.each(gold.metrics.map((m) => [m.name, m] as const))('metric %s runs and has a value', async (_, m) => {
    const value = Number(await one(`SELECT ${m.expression} FROM ${m.from} WHERE ${m.filter}`));
    expect(value).toBeGreaterThan(0);
    if (m.fanOut) {
      // The join repeats the measured rows, so the same expression answers more
      expect(Number(await one(`SELECT ${m.expression} FROM ${m.fanOut.from} WHERE ${m.filter}`))).toBeGreaterThan(value);
    }
    if (m.wrongFilterValue) {
      const { table, column, value: wrong, knownValues } = m.wrongFilterValue;
      expect(await count(`SELECT count(*) FROM ${q(table)} WHERE ${q(column)} = $1`, [wrong])).toBe(0);
      const known = (await hard.client.query(`SELECT DISTINCT ${q(column)} AS v FROM ${q(table)} ORDER BY 1`)).rows.map((row) => row.v);
      expect(known).toEqual(knownValues);
    }
  });
});
