import { Prisma } from '@prisma/client';
import {
  diagnosticsCountSql,
  diagnosticsIdsSql,
  diagnosticsListSql,
  diagnosticsScopeSql,
} from './admin-diagnostics.sql';

/**
 * DIAG.4 (#518): the SQL of the administrator list and export. Every value is
 * a bound parameter: it is in `values` and never in the statement text. What
 * the statements select is proved on PostgreSQL by
 * `test/data-agent-admin-diagnostics.pg.integration.spec.ts`.
 */
const ONTOLOGY = '11111111-1111-4111-8111-111111111111';
const USER = '22222222-2222-4222-8222-222222222222';
const PLANTED = "zz'; DROP TABLE data_chats; --";

const text = (sql: Prisma.Sql) => sql.strings.join('?').replace(/\s+/g, ' ');
const base = diagnosticsScopeSql(ONTOLOGY, {});
/** The values the fragment adds to the unfiltered scope. */
const added = (sql: Prisma.Sql) => sql.values.filter((v) => !base.values.includes(v));

describe('diagnosticsScopeSql', () => {
  it('always scopes to the ontology, assistant messages, finished and not a benchmark chat', () => {
    expect(base.values).toContain(ONTOLOGY);
    expect(text(base)).toContain('c.ontology_id = ?::uuid');
    expect(text(base)).toContain('c.benchmark_id IS NULL');
    expect(text(base)).toContain("m.role = 'assistant'");
    expect(text(base)).toContain("m.status <> 'generating'");
    expect(text(base)).not.toContain(ONTOLOGY);
  });

  it('adds no condition for an absent filter', () => {
    for (const fragment of ['m.created_at >=', 'm.created_at <', 'c.owner_id', 'ANY(', 'ALL(', 'diagnostics,signals', 'deep_research']) {
      expect(text(base)).not.toContain(fragment);
    }
  });

  it.each([
    ['from', { from: new Date('2026-01-01T00:00:00Z') }, 'm.created_at >= ?', new Date('2026-01-01T00:00:00Z')],
    ['to', { to: new Date('2026-02-01T00:00:00Z') }, 'm.created_at < ?', new Date('2026-02-01T00:00:00Z')],
    ['userId', { userId: USER }, 'c.owner_id = ?::uuid', USER],
  ] as const)('%s adds its condition with a bound value', (_name, filters, fragment, value) => {
    const sql = diagnosticsScopeSql(ONTOLOGY, filters);
    expect(text(sql)).toContain(fragment);
    expect(sql.values).toContainEqual(value);
  });

  it('outcome is compared as a bound value', () => {
    const sql = diagnosticsScopeSql(ONTOLOGY, { outcome: 'cannot_answer' });
    expect(text(sql)).toMatch(/END\) = \?/);
    expect(sql.values[sql.values.length - 1]).toBe('cannot_answer');
  });

  it('mode adds the deep research test or its negation', () => {
    expect(text(diagnosticsScopeSql(ONTOLOGY, { mode: 'deep_research' }))).toContain("= 'deep_research'");
    expect(text(diagnosticsScopeSql(ONTOLOGY, { mode: 'deep_research' }))).not.toContain('NOT (');
    expect(text(diagnosticsScopeSql(ONTOLOGY, { mode: 'standard' }))).toContain('NOT (');
  });

  it('signal is a bound JSON containment', () => {
    const sql = diagnosticsScopeSql(ONTOLOGY, { signal: 'llm_retry' });
    expect(text(sql)).toContain("m.metadata #> '{diagnostics,signals}' @> ?::jsonb");
    expect(added(sql)).toEqual([JSON.stringify([{ code: 'llm_retry' }])]);
  });

  it('a rating include is one bound array, and an empty one matches nothing', () => {
    const ids = ['a', 'b'];
    const sql = diagnosticsScopeSql(ONTOLOGY, {}, { include: ids });
    expect(text(sql)).toContain('m.id = ANY(?::uuid[])');
    expect(sql.values).toContainEqual(ids);
    expect(text(diagnosticsScopeSql(ONTOLOGY, {}, { include: [] }))).toContain('AND FALSE');
  });

  it('a rating exclude is one bound array, and an empty one excludes nothing', () => {
    const sql = diagnosticsScopeSql(ONTOLOGY, {}, { exclude: ['a'] });
    expect(text(sql)).toContain('m.id <> ALL(?::uuid[])');
    expect(sql.values).toContainEqual(['a']);
    expect(text(diagnosticsScopeSql(ONTOLOGY, {}, { exclude: [] }))).toBe(text(base));
  });

  it.each([
    ['the ontology id', () => diagnosticsScopeSql(PLANTED, {}), PLANTED],
    ['userId', () => diagnosticsScopeSql(ONTOLOGY, { userId: PLANTED }), PLANTED],
    ['outcome', () => diagnosticsScopeSql(ONTOLOGY, { outcome: PLANTED as any }), PLANTED],
    ['signal', () => diagnosticsScopeSql(ONTOLOGY, { signal: PLANTED as any }), JSON.stringify([{ code: PLANTED }])],
    ['mode', () => diagnosticsScopeSql(ONTOLOGY, { mode: PLANTED as any }), null],
    ['rating ids', () => diagnosticsScopeSql(ONTOLOGY, {}, { include: [PLANTED], exclude: [PLANTED] }), [PLANTED]],
  ])('never puts a planted value of %s into the statement text', (_name, build, bound) => {
    const sql = build();
    expect(sql.sql).not.toContain('DROP TABLE');
    expect(sql.strings.join('')).not.toContain('DROP TABLE');
    if (bound !== null) expect(sql.values).toContainEqual(bound);
  });

  it('combines every filter with AND', () => {
    const sql = diagnosticsScopeSql(
      ONTOLOGY,
      { from: new Date(1), to: new Date(2), userId: USER, outcome: 'answer', mode: 'standard', signal: 'slow_call' },
      { include: ['a'] },
    );
    for (const fragment of ['m.created_at >=', 'm.created_at <', 'c.owner_id', 'END) = ?', 'NOT (', 'ANY(', '@>']) {
      expect(text(sql)).toContain(fragment);
    }
  });
});

describe('statements over a scope', () => {
  const list = diagnosticsListSql(base, 50, 100);

  it('orders newest first with the id as tie break, and binds limit and offset', () => {
    expect(text(list)).toContain('ORDER BY m.created_at DESC, m.id DESC LIMIT ? OFFSET ?');
    expect(list.values.slice(-2)).toEqual([50, 100]);
    const ids = diagnosticsIdsSql(base, 501);
    expect(text(ids)).toContain('ORDER BY m.created_at DESC, m.id DESC LIMIT ?');
    expect(ids.values.slice(-1)).toEqual([501]);
  });

  it('the list selects no content, whole metadata or trace text', () => {
    const select = text(list).split(' FROM data_chat_messages')[0];
    expect(select).not.toMatch(/m\.content|prompt_messages|response_content|c\.name|m\.metadata\s*(,|AS)/);
    expect(select).not.toContain('executedQueries');
  });

  it('the count and id statements carry the same scope', () => {
    expect(diagnosticsCountSql(base).values).toEqual(base.values);
    expect(diagnosticsIdsSql(base, 1).values).toEqual([...base.values, 1]);
    expect(text(diagnosticsCountSql(base))).toContain('c.benchmark_id IS NULL');
  });
});
