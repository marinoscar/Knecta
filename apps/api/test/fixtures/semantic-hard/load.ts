/**
 * Loads the hard test schema (SCE.2, #1336) into a throwaway PostgreSQL
 * database, and reads the gold file beside it. `loadHardSchema` drops the
 * schema first, so give it a schema name of your own.
 */
import * as fs from 'fs';
import * as path from 'path';
import type { Client } from 'pg';

export const HARD_SCHEMA = 'semantic_hard';

/** One end of a relationship or key: a table of the schema and its columns. */
export interface GoldKey {
  table: string;
  columns: string[];
}

export interface GoldRelationship {
  from: GoldKey;
  to: GoldKey;
  /** The role the target plays, when the name of the table does not say it. */
  role?: string;
  /** `sql`: the column names say nothing, so only a SQL statement would show the join. */
  discoverableBy?: 'sql';
}

/** A join that is only true with a condition, so it is no plain relationship. */
export interface GoldConditionalRelationship {
  from: GoldKey;
  to: GoldKey;
  /** SQL over the alias `t` of the target table. */
  condition: string;
}

export interface GoldMetric {
  name: string;
  /** The aggregate, over the aliases of `from`. */
  expression: string;
  /** FROM clause, table names unqualified. */
  from: string;
  /** WHERE clause without the keyword. */
  filter: string;
  /** A join that repeats the measured rows: the same expression over it gives another, wrong, value. */
  fanOut?: { from: string };
  /** A filter value a person might write that the column does not hold. */
  wrongFilterValue?: { table: string; column: string; value: string; knownValues: string[] };
}

export interface Gold {
  keys: GoldKey[];
  relationships: GoldRelationship[];
  conditionalRelationships: GoldConditionalRelationship[];
  /** Copies of live tables: a join from or to one is in no gold relationship. */
  archiveTables: { table: string; copyOf: string }[];
  metrics: GoldMetric[];
}

export function readGold(): Gold {
  return JSON.parse(fs.readFileSync(path.join(__dirname, 'gold.json'), 'utf8')) as Gold;
}

const quote = (name: string) => `"${name.replace(/"/g, '""')}"`;

export async function loadHardSchema(client: Client, schema: string = HARD_SCHEMA): Promise<void> {
  const sql = (file: string) => fs.readFileSync(path.join(__dirname, file), 'utf8');
  await dropHardSchema(client, schema);
  await client.query(`CREATE SCHEMA ${quote(schema)}`);
  await client.query(`SET search_path TO ${quote(schema)}`);
  await client.query(sql('schema.sql'));
  await client.query(sql('data.sql'));
}

export async function dropHardSchema(client: Client, schema: string = HARD_SCHEMA): Promise<void> {
  await client.query(`DROP SCHEMA IF EXISTS ${quote(schema)} CASCADE`);
}
