/**
 * The frozen schema dump (BM.18, #255): deterministic, built from the pack's
 * DDL, stored with the pack. Regenerating it from `schema.sql` must give the
 * stored text; a deliberate change regenerates the file and raises the suite
 * version (the fingerprint test enforces that).
 */
import * as fs from 'fs';
import { BUILT_IN_PACKS } from '../../packs';
import { packFilePath } from '../../suites/suite-registry';
import { SCHEMA_DUMP_FORMAT, buildSchemaDump, parseSchemaTables } from '../schema-dump';

describe.each(BUILT_IN_PACKS.map((p) => [p.key, p] as const))('stored schema dump of pack %s', (_key, pack) => {
  it('equals the dump regenerated from the pack DDL', () => {
    const ddl = fs.readFileSync(packFilePath(pack, 'schema'), 'utf8');
    const stored = fs.readFileSync(packFilePath(pack, 'schemaDump'), 'utf8');
    const regenerated = buildSchemaDump(ddl);
    if (regenerated !== stored) {
      throw new Error(
        `The schema dump of suite pack "${pack.key}" is out of date. Regenerate ${pack.files.schemaDump} with buildSchemaDump(schema.sql), ` +
          'raise the suite version and add a changelog line.',
      );
    }
    expect(regenerated).toBe(stored);
  });

  it('lists every table of the pack', () => {
    const ddl = fs.readFileSync(packFilePath(pack, 'schema'), 'utf8');
    const tables = parseSchemaTables(ddl).map((t) => t.name.split('.').pop());
    expect(tables.sort()).toEqual([...pack.tableOrder].sort());
  });
});

describe('buildSchemaDump', () => {
  const ddl = `
    -- a comment with a ( parenthesis
    CREATE TABLE s.a (
      id INTEGER PRIMARY KEY,
      code VARCHAR NOT NULL UNIQUE,
      amount NUMERIC(10, 2) NOT NULL DEFAULT 0
    );
    /* block */
    CREATE TABLE IF NOT EXISTS s.b (
      a_id INTEGER NOT NULL REFERENCES s.a (id),
      k INTEGER NOT NULL,
      note VARCHAR,
      CONSTRAINT b_pk PRIMARY KEY (a_id, k),
      CONSTRAINT b_fk FOREIGN KEY (k) REFERENCES s.a (id),
      CHECK (k > 0)
    );`;

  it('prints tables, columns, types and declared keys, deterministically', () => {
    const dump = buildSchemaDump(ddl);
    expect(dump).toBe(
      [
        `# Schema dump, format ${SCHEMA_DUMP_FORMAT}: tables, columns, types and declared keys of the suite database.`,
        '',
        'TABLE s.a',
        '  id INTEGER',
        '  code VARCHAR NOT NULL',
        '  amount NUMERIC(10, 2) NOT NULL',
        '  PRIMARY KEY (id)',
        '  UNIQUE (code)',
        '',
        'TABLE s.b',
        '  a_id INTEGER NOT NULL',
        '  k INTEGER NOT NULL',
        '  note VARCHAR',
        '  PRIMARY KEY (a_id, k)',
        '  FOREIGN KEY (a_id) REFERENCES s.a (id)',
        '  FOREIGN KEY (k) REFERENCES s.a (id)',
        '',
      ].join('\n'),
    );
    expect(buildSchemaDump(ddl)).toBe(dump);
    expect(buildSchemaDump(ddl.replace(/\n/g, '\r\n'))).toBe(dump);
  });

  it('refuses DDL with no table', () => {
    expect(() => buildSchemaDump('CREATE SCHEMA s;')).toThrow(/no table/);
  });
});
