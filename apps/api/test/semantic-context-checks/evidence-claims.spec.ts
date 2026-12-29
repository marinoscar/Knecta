/**
 * Component check of evidence from SQL (#1346, spec section 5): fixed
 * statements per dialect and exactly the claims each must give. Code only: no
 * database, no warehouse, no model. The table it prints is the evidence the
 * issue asks for.
 */
import { readFileSync } from 'fs';
import { join } from 'path';
import { claimsOfStatement } from '../../src/semantic-models/evidence/aggregate';
import type { StatementClaim } from '../../src/semantic-models/evidence/claims';
import { compileVocabulary, type EvidenceVocabularyInput } from '../../src/semantic-models/evidence/vocabulary';
import { DEFAULT_VALUE_INDEX_DENY_PATTERNS } from '../../src/common/schemas/settings.schema';
import type { SqlDialect } from '../../src/common/sql/sql-analysis';
import { printTable } from './print-table';

interface Fixture {
  dialect: SqlDialect;
  defaults: { defaultDatabase: string; defaultSchema: string };
  vocabulary: Omit<EvidenceVocabularyInput, 'denyPatterns'>;
  statements: Array<{ id: string; sql: string; claims?: string[]; failure?: string }>;
}

const fixture = (name: string): Fixture => JSON.parse(readFileSync(join(__dirname, 'evidence-claims', `${name}.json`), 'utf8'));

/** A claim on one line, as the fixtures write it. */
function line(claim: StatementClaim): string {
  const at = (t: StatementClaim['subject']['tables'][number]) => `${t.schema}.${t.table}`;
  const [first, second] = claim.subject.tables;
  switch (claim.kind) {
    case 'table_use':
      return `table_use ${at(first)}`;
    case 'join':
      return `join ${at(first)}(${first.columns.join(',')}) = ${at(second)}(${second.columns.join(',')})`;
    case 'filter':
      return `filter ${at(first)}.${first.columns[0]} ${claim.expression}`;
    case 'grouping':
      return `grouping ${at(first)}.${first.columns[0]}`;
    case 'expression': {
      const where = claim.filters.map((f) => `${f.schema}.${f.table}.${f.column} ${f.expression}`).sort();
      const over = claim.subject.tables.map((t) => `${at(t)}(${t.columns.join(',')})`).join(', ');
      return `expression ${claim.alias}: ${claim.expression} over ${over}${where.length ? ` where ${where.join('; ')}` : ''}`;
    }
  }
}

describe.each(['postgresql', 'snowflake', 'databricks'])('evidence claims of fixed %s statements', (name) => {
  const { dialect, defaults, vocabulary, statements } = fixture(name);
  const compiled = compileVocabulary({ ...vocabulary, denyPatterns: [...DEFAULT_VALUE_INDEX_DENY_PATTERNS] });
  const rows: Array<Array<string | number>> = [];

  afterAll(() => printTable(`Evidence claims, ${name}: expected against found`, ['statement', 'expected', 'found', 'same'], rows));

  it.each(statements.map((s) => [s.id, s] as const))('%s', (id, statement) => {
    const result = claimsOfStatement({ text: statement.sql, dialect, ...defaults }, compiled);
    const found = result.parsed ? result.claims.map(line).sort() : `failed: ${result.reason}`;
    const expected = statement.failure ? `failed: ${statement.failure}` : [...statement.claims!].sort();
    const short = (v: string | string[]) => (typeof v === 'string' ? v : `${v.length} claims`);
    rows.push([id, short(expected), short(found), JSON.stringify(found) === JSON.stringify(expected) ? 'yes' : 'NO']);

    expect(found).toEqual(expected);
  });
});
