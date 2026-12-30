/** #1347: the step that learns from views and SQL files, in the run report and in the progress of a run. */
import { describe, it, expect } from 'vitest';
import { screen, within } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { server } from '../../../../__tests__/mocks/server';
import { render, mockUser } from '../../../../__tests__/utils/test-utils';
import type { RunSourceInfo } from '../../../../types';
import { RunReportView } from '../RunReportView';
import { evidenceCount, evidenceNotes, hasFileInstead } from '../evidenceText';
import { runSteps } from '../runReport';
import { stepDetail, stepStateText, stepTitle } from '../runText';
import { ACROSS_REPORT, CLEAN_REPORT, EVIDENCE, evidenceSource, progressAt, run } from './fixtures';

const user = { ...mockUser, permissions: [...mockUser.permissions, 'semantic_models:read'] };
const SOURCES: RunSourceInfo[] = [
  { key: 'sales', connectionId: 'c1', connectionName: 'Almacén de ventas', dbType: 'snowflake', databaseName: 'ANALYTICS' },
  { key: 'ops', connectionId: 'c2', connectionName: 'Operaciones ERP', dbType: 'postgresql', databaseName: 'erp' },
];
const show = (evidence = EVIDENCE) =>
  render(<RunReportView run={run({ report: { ...ACROSS_REPORT, evidence }, sources: SOURCES })} modelId="model-1" isLatest={false} canWrite />, { wrapperOptions: { user } });
const serveSummary = (answer: () => Response) => server.use(http.get('*/api/semantic-models/model-1/evidence/summary', answer));

describe('the run report', () => {
  it('says what was read of each source, why the rest was not, and what was found', async () => {
    serveSummary(() => HttpResponse.json({ data: { semanticModelId: 'model-1', claims: {}, sources: [{ sourceKind: 'sql_file', partId: 'part-1', title: 'compras.sql' }] } }));
    show();
    const section = screen.getByRole('region', { name: 'What the agent read' });
    expect(await within(section).findByText('SQL file compras.sql')).toBeInTheDocument();
    const rows = within(within(section).getByRole('list', { name: 'Views and SQL files' })).getAllByRole('listitem');
    expect(rows.map((r) => r.textContent)).toEqual([
      'Views of Almacén de ventas9 of 12 views used',
      'Views of Operaciones ERPNot read',
      'SQL file compras.sql14 of 16 statements used',
      'SQL file 22 statements',
    ]);
    expect(section).toHaveTextContent('Tables in use11Joins9Filters6Calculations1');
    expect(section).not.toHaveTextContent('Groupings');

    // Why the rest was not read is in its own block
    const notUsed = within(screen.getByRole('region', { name: 'What it could not use' })).getByRole('list', { name: 'Views and SQL files that were not used' });
    expect(within(notUsed).getAllByRole('listitem').map((r) => r.textContent)).toEqual([
      'Views of Almacén de ventas' +
        'The login may not see the SQL of 2 views of Almacén de ventas. Ask for permission to read view definitions, then generate again.' +
        '3 views read none of the tables of this run. To learn from such SQL, add its tables to the model.',
      'Views of Operaciones ERPThe views of Operaciones ERP were not read: no warehouse was running. Start one that this connection may use, then generate again.',
      'SQL file compras.sql1 statement is written in a way Knecta cannot read yet.1 statement is not a query.',
    ]);
  });

  it('numbers the files when their names cannot be read', () => {
    serveSummary(() => HttpResponse.json({}, { status: 500 }));
    show();
    const read = within(screen.getByRole('list', { name: 'Views and SQL files' }));
    expect(read.getByText('SQL file 1')).toBeInTheDocument();
    const notUsed = within(screen.getByRole('list', { name: 'Views and SQL files that were not used' }));
    expect(notUsed.getByText('SQL file 1')).toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('lists ten sources, those with something to say first, and counts the rest', () => {
    serveSummary(() => HttpResponse.json({}, { status: 500 }));
    const file = (i: number, over = {}) => evidenceSource({ sourceKind: 'sql_file', partId: `p${i}`, read: 1, parsed: 1, ...over });
    show({ ...EVIDENCE, claims: {}, sources: [...Array.from({ length: 11 }, (_, i) => file(i)), file(11, { parsed: 0, failed: { too_long: 1 } })] });
    const rows = within(screen.getByRole('list', { name: 'Views and SQL files' })).getAllByRole('listitem');
    expect(rows).toHaveLength(11);
    expect(rows[0]).toHaveTextContent('SQL file 12');
    expect(rows[10]).toHaveTextContent('2 more sources are not listed.');
    expect(screen.getByText('Nothing about the tables of this run was found in this SQL.')).toBeInTheDocument();
    const notUsed = within(screen.getByRole('list', { name: 'Views and SQL files that were not used' })).getAllByRole('listitem');
    expect(notUsed.map((r) => r.textContent)).toEqual(['SQL file 121 statement is over 50,000 characters. Split long SQL into shorter queries to use it.']);
  });

  it('shows only the tables for a run without evidence', () => {
    render(<RunReportView run={run({ report: CLEAN_REPORT })} modelId="model-1" isLatest={false} canWrite />, { wrapperOptions: { user } });
    expect(screen.getByRole('region', { name: 'What the agent read' })).toHaveTextContent(/^What the agent readTables5$/);
    expect(screen.queryByRole('list', { name: /Views and SQL files/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('region', { name: 'What it could not use' })).not.toBeInTheDocument();
    expect(screen.queryByText('Learn from how the data is used')).not.toBeInTheDocument();
  });

  it('lists the step after the profile for a run that has it', () => {
    const [profile, ...rest] = CLEAN_REPORT.phases;
    expect(runSteps({ ...CLEAN_REPORT, phases: [profile, { ...profile, name: 'collect_evidence' }, ...rest] })[1]).toMatchObject({ label: 'Learn from how the data is used', chip: 'Done' });
  });
});

describe('the words of a source', () => {
  it.each(['permission_denied', 'no_warehouse', 'timeout', 'connection_failed', 'query_failed', 'something_new'])('says what to do about %s, without the code', (code) => {
    const [note, ...more] = evidenceNotes(evidenceSource({ status: 'failed', code, databasesFailed: 1 }), 'Ventas');
    expect(more).toEqual([]);
    expect(note.warning).toBe(true);
    expect(note.text).toMatch(/^The views of Ventas were not read: .+\. .+\.$/);
    expect(note.text).not.toContain(code);
  });

  it('explains a connection that gives no views, a part that failed and a limit', () => {
    expect(evidenceNotes(evidenceSource({ status: 'skipped', code: 'not_supported', databasesFailed: 1 }), 'Archivo')).toEqual([
      { text: 'Archivo does not give the SQL of its views. Add a SQL file to the context to use it here.', warning: false },
    ]);
    const partly = evidenceNotes(evidenceSource({ status: 'partial', code: 'timeout', databasesFailed: 2, read: 5, parsed: 5, leftOut: 30 }), 'Ventas').map((x) => x.text);
    expect(partly[0]).toMatch(/^The views of 2 databases of Ventas were not read/);
    expect(partly[1]).toBe('30 views were left out: a run reads at most 2,000. Add the SQL of the important ones as a file.');
  });

  it('does not ask for a SQL file when one was used instead of the views', () => {
    const file = evidenceSource({ sourceKind: 'sql_file', sourceKey: null, partId: 'p', read: 2, parsed: 2, sourceKeys: ['sales'] });
    const texts = (over: object) => {
      const views = evidenceSource({ sourceKey: 'sales', databasesFailed: 1, ...over });
      return evidenceNotes(views, 'Ventas', hasFileInstead(views, [views, file])).map((x) => x.text);
    };
    expect(texts({ status: 'failed', code: 'query_failed' })).toEqual([
      'The views of Ventas were not read: the data source refused the request. Generate again later.',
      'Its SQL file was used instead.',
    ]);
    expect(texts({ status: 'skipped', code: 'not_supported' })).toEqual(['Ventas does not give the SQL of its views.', 'Its SQL file was used instead.']);
  });

  it('does not say twice that the login may not read the views', () => {
    const source = evidenceSource({ status: 'failed', code: 'permission_denied', unreadable: 4 });
    expect(evidenceNotes(source, 'Ventas')).toHaveLength(1);
    expect(evidenceCount(source)).toBe('Not read');
  });

  it('counts what was read', () => {
    expect(evidenceCount(evidenceSource({ read: 1, parsed: 1 }))).toBe('1 view');
    expect(evidenceCount(evidenceSource({}))).toBe('No views');
    expect(evidenceCount(evidenceSource({ sourceKind: 'sql_file' }))).toBe('No statements');
  });
});

describe('the progress of a run', () => {
  const step = { key: 'collect_evidence', state: 'running' as const, done: 31, total: 48, errorCode: null };
  it('names the step and counts its queries', () => {
    const p = progressAt();
    expect(stepTitle(step.key, [])).toBe('Learn from how the data is used');
    expect(stepStateText(step, p)).toBe('31 of 48 queries');
    expect(stepStateText({ ...step, state: 'done', done: 48 }, p)).toBe('Done · 48 queries read');
    expect(stepDetail(step, p)).toBe('Joins, filters and calculations in the SQL people already wrote');
  });
});

describe('the relationships not proven (#1348)', () => {
  const report = { ...CLEAN_REPORT, relationships: { kept: 4, rejected: 0, proofEnabled: true, checks: { passed: 2, inconclusive: 2, failed: 0, notChecked: 0 } } };
  const item = (id: string, provenance?: unknown) => ({ id, name: id, summary: {}, reasonCode: null, provenance, evidence: {}, origin: 'inferred' });
  const serve = (items: unknown[], context: () => Response) =>
    server.use(
      http.get('*/api/semantic-models/model-1/elements', () => HttpResponse.json({ data: { items, total: items.length, page: 1, pageSize: 3, totalPages: 1 } })),
      http.get('*/api/semantic-models/model-1/context', context),
    );
  const showLatest = () => render(<RunReportView run={run({ report })} modelId="model-1" isLatest canWrite />, { wrapperOptions: { user } });

  it('says under each where it was seen, and nothing where nothing is known', async () => {
    serve(
      [item('orders_to_stores', [{ kind: 'sql_file', partId: 'p1', statements: 2 }, { kind: 'view', viewName: 'sales.v' }]), item('plain', null)],
      () => HttpResponse.json({ data: { parts: [{ id: 'p1', fileName: 'compras.sql', title: 'compras' }] } }),
    );
    showLatest();

    const line = await screen.findByText('Seen in 2 statements of compras.sql · used in the view sales.v');
    expect(line.closest('li')).toHaveTextContent('orders_to_stores');
    // The one of nothing known has its sentence alone
    const plain = within(line.closest('ul')!).getByText('plain').closest('li')!;
    expect(plain.textContent).toBe('plain: the proof could not run.');
  });
});
