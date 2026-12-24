/**
 * The databases of a suite (#649). A usual pack has one and is left as it is;
 * a pack over several connections has one part per connection, each with its
 * own database, login and connection.
 */
import type { BenchmarkPackManifest, LoadedSuite } from './suite.types';

/** What one database of a suite holds, in the shape `SuiteDatabase` loads. */
export interface PackPart {
  /** Key of the source in the semantic model; null for a pack of one connection. */
  key: string | null;
  /** Appended to the suite's title in the connection name; null for a pack of one connection. */
  title: string | null;
  /** The database is `<suite database>_<suffix>`; null for the suite database itself. */
  suffix: string | null;
  manifest: BenchmarkPackManifest;
  schemaSql: string;
}

export function packParts({ manifest, schemaSql }: Pick<LoadedSuite, 'manifest' | 'schemaSql'>): PackPart[] {
  if (!manifest.sources) return [{ key: null, title: null, suffix: null, manifest, schemaSql }];
  return manifest.sources.list.map((s) => ({
    key: s.key,
    title: s.title,
    suffix: s.databaseSuffix ?? null,
    manifest: { ...manifest, schemaName: s.schemaName, tableOrder: s.tables },
    schemaSql: schemaStatements(schemaSql, s.schemaName),
  }));
}

/** The statements of the pack's DDL that name a schema. The DDL has no semicolon but the ones that end a statement. */
export function schemaStatements(schemaSql: string, schemaName: string): string {
  const named = new RegExp(`\\b${schemaName}\\b`);
  return schemaSql
    .replace(/--[^\n]*/g, '')
    .split(';')
    .map((s) => s.trim())
    .filter((s) => named.test(s))
    .map((s) => `${s};\n`)
    .join('\n');
}
