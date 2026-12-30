import { describe, expect, it } from 'vitest';
import { datasetFromQuery, isQueryDataset, originOf, tablesNamedIn, withQuery } from '../queryDataset';
import { problemSentence, readOnlyLayers } from '../queryProblems';
import { SQL, blocked, passed } from './queryKit';

const names = (f: { fields?: unknown }) => (f.fields as { name: string }[]).map((x) => x.name);

describe('a dataset from a query', () => {
  it('tells a query from a table', () => {
    expect(isQueryDataset({ source: 'retail.public.orders' })).toBe(false);
    expect(isQueryDataset({ source: SQL })).toBe(true);
    expect(isQueryDataset({ source: '-- customers\nWITH a AS (SELECT 1) SELECT * FROM a' })).toBe(true);
    expect(isQueryDataset(null)).toBe(false);
  });

  it('names the tables a query reads, and not its CTEs', () => {
    expect(tablesNamedIn(SQL)).toEqual(['public.customers', 'public.customer_details']);
    expect(tablesNamedIn('WITH recent AS (SELECT * FROM public.orders) SELECT * FROM recent')).toEqual(['public.orders']);
  });

  it('makes one field per column, with no key chosen', () => {
    const made = datasetFromQuery(SQL, passed().columns);
    expect(made.source).toBe(SQL);
    expect(names(made)).toEqual(['id', 'email', 'segment']);
    expect(made.primary_key ?? []).toEqual([]);
  });

  it('keeps what the person wrote when they come back with another query', () => {
    const first = { ...datasetFromQuery(SQL, passed().columns), name: 'customers_360', description: 'One row per customer.', primary_key: ['id'] };
    const again = datasetFromQuery(`${SQL} WHERE c.id > 0`, passed().columns.slice(0, 2), first);
    expect(again.name).toBe('customers_360');
    expect(again.description).toBe('One row per customer.');
    expect(again.primary_key).toEqual(['id']);
    expect(names(again)).toEqual(['id', 'email']);
    // A key whose column is gone is not kept
    expect(datasetFromQuery(SQL, passed().columns.slice(1), first).primary_key ?? []).toEqual([]);
  });

  it('says which table each column comes from', () => {
    const origin = originOf(passed().columns, passed().reads);
    expect(origin.reads).toEqual(['retail.public.customers', 'retail.public.customer_details']);
    expect(origin.from.segment).toBe('retail.public.customer_details');
  });

  it('adds a field per new column of a changed query and lists the fields that lost theirs', () => {
    const stored = datasetFromQuery(SQL, passed().columns);
    const { fragment, added, lost } = withQuery(stored, 'SELECT id, 1 AS score FROM public.customers', [
      { name: 'id', dataType: 'integer' },
      { name: 'score', dataType: 'integer' },
    ]);
    expect(added).toEqual(['score']);
    expect(lost).toEqual(['email', 'segment']);
    expect(names(fragment)).toEqual(['id', 'email', 'segment', 'score']);
    expect(fragment.source).toBe('SELECT id, 1 AS score FROM public.customers');
  });
});

describe('what the API says about a query, in words', () => {
  it('names the word at the place of a problem', () => {
    expect(problemSentence({ code: 'writes_data', line: 2, column: 1 }, 'SELECT 1;\nDELETE FROM t')).toBe('DELETE changes data. A table from a query can only read: one SELECT.');
    expect(problemSentence({ code: 'unknown_table', table: 'custmers', suggestion: 'public.customers' }, '')).toContain('Did you mean public.customers?');
  });

  it('gives the three read-only layers their real states', () => {
    const ok = readOnlyLayers(passed(), 'Warehouse');
    expect(ok).toHaveLength(3);
    expect(ok.map((l) => l.status)).toEqual(['completed', 'completed', 'completed']);
    // A blocked query reached no connection: the two layers behind the rules were not checked, and are not shown as passed
    const stopped = readOnlyLayers(blocked(), 'Warehouse');
    expect(stopped[0].status).toBe('failed');
    expect(stopped.slice(1).every((l) => l.status !== 'completed')).toBe(true);
    // An engine with no read-only session says so
    expect(readOnlyLayers(passed({ readOnlySession: 'not_offered', readOnlyLogin: false }), 'Warehouse').slice(1).every((l) => l.status !== 'completed')).toBe(true);
  });

  it('writes the login layer as whole sentences, with or without a connection name', () => {
    const login = (r: Parameters<typeof readOnlyLayers>[0], name: string | null) => readOnlyLayers(r, name)[2].text;
    const lead = "The connection's login should have read permission only. ";
    expect(login(passed(), 'Warehouse')).toBe(`${lead}Warehouse: read-only login.`);
    expect(login(passed(), null)).toBe(`${lead}Read-only login.`);
    expect(login(passed({ readOnlyLogin: false }), null)).toBe(`${lead}The login can change data. Ask for a login that can only read.`);
    expect(login(passed({ readOnlyLogin: null }), null)).toBe(`${lead}Not checked for this query.`);
    expect(login(passed({ readOnlyLogin: false }), 'Warehouse')).toBe(`${lead}Warehouse: the login can change data. Ask for a login that can only read.`);
    // No sentence starts in lower case, whatever the result
    for (const r of [passed(), passed({ readOnlyLogin: false }), passed({ readOnlyLogin: null }), passed({ readOnlySession: 'not_offered' }), blocked()]) {
      for (const layer of readOnlyLayers(r, null)) expect(layer.text).not.toMatch(/(^|[.!?] )[a-z]/);
    }
  });
});
