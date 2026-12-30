/** #1350: the three blocks of a run report: what the agent read, what it built and checked, what it could not use. */
import { describe, it, expect } from 'vitest';
import { screen, within } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { server } from '../../../../__tests__/mocks/server';
import { render, mockUser } from '../../../../__tests__/utils/test-utils';
import type { RunSourceInfo } from '../../../../types';
import type { SemanticModelRunReport } from '../../../../services/semanticModelRuns';
import { RunReportView } from '../RunReportView';
import { builtRows } from '../RunReportBlocks';
import { evidenceRows } from '../EvidenceReport';
import { hasFileInstead } from '../evidenceText';
import { CLEAN_REPORT, FAILED_REPORT, WARNINGS_REPORT, evidenceSource, run } from './fixtures';

const user = { ...mockUser, permissions: [...mockUser.permissions, 'semantic_models:read'] };
const SOURCES: RunSourceInfo[] = [
  { key: 'sales', connectionId: 'c1', connectionName: 'Almacén de ventas', dbType: 'snowflake', databaseName: 'ANALYTICS' },
  { key: 'ops', connectionId: 'c2', connectionName: 'Operaciones ERP', dbType: 'postgresql', databaseName: 'erp' },
];
const show = (report: SemanticModelRunReport, sources?: RunSourceInfo[]) =>
  render(<RunReportView run={run({ report, ...(sources ? { sources } : {}) })} modelId="model-1" isLatest={false} canWrite />, { wrapperOptions: { user } });
const block = (name: string) => screen.getByRole('region', { name });
const built = (report: SemanticModelRunReport) => Object.fromEntries(builtRows(report));

describe('what it built and checked', () => {
  it('counts metrics by their check when the report says how many ran', () => {
    const report: SemanticModelRunReport = { ...WARNINGS_REPORT, metrics: { ...WARNINGS_REPORT.metrics, ran: 6, checks: { passed: 4, failed: 2, inconclusive: 1, notChecked: 3 } } };
    expect(built(report)).toEqual({
      Datasets: '12 described · 1 failed',
      Relationships: '13 proven · 1 not proven · 3 rejected',
      Metrics: '6 run on the warehouse · 2 failed · 1 not certain · 3 not checked',
    });
    expect(built({ ...report, metrics: { ...report.metrics, checks: { passed: 6, failed: 0, inconclusive: 0, notChecked: 0 } } }).Metrics).toBe('6 run on the warehouse');
  });

  it('counts what was kept and rejected for an older report without `ran` and `checks`', () => {
    expect(built(WARNINGS_REPORT).Metrics).toBe('5 kept · 5 rejected');
    expect(built(CLEAN_REPORT).Metrics).toBe('3 kept');
    expect(built({ ...CLEAN_REPORT, metrics: { ...CLEAN_REPORT.metrics, ran: 3 } }).Metrics).toBe('3 kept');
    expect(built(FAILED_REPORT)).toMatchObject({ Relationships: '2 kept', Metrics: 'No usable answer from the model' });
  });

  it('is in its block on the page', () => {
    show(WARNINGS_REPORT);
    expect(block('What it built and checked')).toHaveTextContent(
      'Datasets12 described · 1 failedRelationships13 proven · 1 not proven · 3 rejectedMetrics5 kept · 5 rejected',
    );
  });
});

describe('what the agent read', () => {
  it('counts the tables, without evidence too, and has no block for what was not used', () => {
    show(CLEAN_REPORT);
    expect(block('What the agent read')).toHaveTextContent(/^What the agent readTables5$/);
    expect(screen.queryByRole('region', { name: 'What it could not use' })).not.toBeInTheDocument();
  });

  it('says on how many connections the tables are', () => {
    show({ ...CLEAN_REPORT, sources: [] }, SOURCES);
    expect(block('What the agent read')).toHaveTextContent('Tables5, on 2 connections');
  });

  it('names the connections of a SQL file when the model has several', () => {
    const evidence = { statementsRead: 1, statementsParsed: 1, claims: {}, sources: [evidenceSource({ sourceKind: 'sql_file' as const, partId: 'p', read: 1, parsed: 1, sourceKeys: ['sales', 'ops'] })] };
    expect(evidenceRows(evidence, new Map(), SOURCES)[0].label).toBe('SQL file, for Almacén de ventas and Operaciones ERP');
    expect(evidenceRows(evidence, new Map([['p', 'compras.sql']]), SOURCES)[0].label).toBe('SQL file compras.sql, for Almacén de ventas and Operaciones ERP');
    // With one connection there is nothing to tell apart
    expect(evidenceRows(evidence, new Map(), SOURCES.slice(0, 1))[0].label).toBe('SQL file');
  });
});

describe('what it could not use', () => {
  const views = evidenceSource({ sourceKey: 'ops', status: 'skipped', code: 'not_supported', databasesFailed: 1 });
  const file = evidenceSource({ sourceKind: 'sql_file', partId: 'p', read: 2, parsed: 2, sourceKeys: ['ops'] });

  it('says that the SQL file of a connection was used instead of its views', () => {
    server.use(http.get('*/api/semantic-models/model-1/evidence/summary', () => HttpResponse.json({}, { status: 500 })));
    show({ ...CLEAN_REPORT, evidence: { statementsRead: 2, statementsParsed: 2, claims: {}, sources: [views, file] } }, SOURCES);
    const notUsed = block('What it could not use');
    expect(within(notUsed).getAllByRole('listitem').map((i) => i.textContent)).toEqual([
      'ViewsOperaciones ERP does not give the SQL of its views.Its SQL file was used instead.',
    ]);
    expect(notUsed).not.toHaveTextContent('Add a SQL file');
  });

  it('says so only when a file that was read names tables of that connection', () => {
    expect(hasFileInstead(views, [views, file])).toBe(true);
    expect(hasFileInstead(views, [views, { ...file, sourceKeys: ['sales'] }])).toBe(false);
    expect(hasFileInstead(views, [views, { ...file, sourceKeys: undefined }])).toBe(false);
    expect(hasFileInstead(views, [views, { ...file, parsed: 0 }])).toBe(false);
    expect(hasFileInstead({ ...views, status: 'read' }, [views, file])).toBe(false);
  });
});
