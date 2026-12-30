/** #1349: every word of the run report about a query history. */
import { describe, it, expect } from 'vitest';
import { screen, within } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { server } from '../../../../__tests__/mocks/server';
import { render, mockUser } from '../../../../__tests__/utils/test-utils';
import type { RunSourceInfo } from '../../../../types';
import { RunReportView } from '../RunReportView';
import { evidenceCount, evidenceDetail, evidenceNotes, hasFileInstead } from '../evidenceText';
import { formatDate } from '../../../../ui/time';
import { ACROSS_REPORT, EVIDENCE, evidenceSource, run } from './fixtures';

const user = { ...mockUser, permissions: [...mockUser.permissions, 'semantic_models:read'] };
const SOURCES: RunSourceInfo[] = [{ key: 'sales', connectionId: 'c1', connectionName: 'Almacén de ventas', dbType: 'snowflake', databaseName: 'ANALYTICS' }];
const SINCE = '2026-09-30T12:00:00.000Z';
const UNTIL = '2026-12-29T12:00:00.000Z';
const history = (over = {}) =>
  evidenceSource({ sourceKind: 'query_history', sourceKey: 'sales', partId: null, read: 48, parsed: 48, leftOut: 0, people: 37, since: SINCE, until: UNTIL, code: null, status: 'read', ...over });
const notes = (over = {}) => evidenceNotes(history(over), 'Ventas');

describe('evidenceText for a query history', () => {
  it('counts queries', () => {
    expect(evidenceCount(history())).toBe('48 queries');
    expect(evidenceCount(history({ read: 1, parsed: 1 }))).toBe('1 query');
    expect(evidenceCount(history({ parsed: 40 }))).toBe('40 of 48 queries used');
    expect(evidenceCount(history({ read: 0, parsed: 0 }))).toBe('No queries');
    expect(evidenceCount(history({ status: 'failed' }))).toBe('Not read');
    expect(evidenceCount(history({ status: 'skipped' }))).toBe('Not read');
  });

  it('says who ran the queries and from when to when, also when a later run had none to read', () => {
    const period = `Run by 37 people, from ${formatDate(SINCE)} to ${formatDate(UNTIL)}.`;
    const detail = (over = {}) => evidenceDetail(history(over));
    expect(detail()).toBe(period);
    expect(detail({ read: 0, parsed: 0 })).toBe(period);
    expect(detail({ status: 'partial', code: 'timeout' })).toBe(period);
    expect(detail({ people: 1, since: null })).toBe('Run by 1 person.');
    expect(detail({ people: null })).toBe(`From ${formatDate(SINCE)} to ${formatDate(UNTIL)}.`);
    expect(detail({ people: null, since: null, until: null })).toBeNull();
    // Not one that was not read, and not a reason for something unused
    expect(detail({ status: 'failed' })).toBeNull();
    expect(detail({ status: 'skipped' })).toBeNull();
    expect(notes()).toEqual([]);
  });

  it.each([
    ['needs_permission', 'the login may not see it. Open the connection to see what to ask your administrator for, then generate again.'],
    ['permission_denied', 'the login may not see it. Open the connection to see what to ask your administrator for, then generate again.'],
    ['no_warehouse', 'no warehouse was running. Start one that this connection may use, then generate again.'],
    ['timeout', 'the data source did not answer in time. Generate again later.'],
    ['connection_failed', 'the connection failed. Test the connection, then generate again.'],
    ['something_else', 'the data source refused the request. Generate again, or add SQL files your team uses.'],
  ])('says why %s kept it from being read, and what to do', (code, rest) => {
    expect(notes({ status: 'failed', code, read: 0, parsed: 0 })).toEqual([{ text: `The query history of Ventas was not read: ${rest}`, warning: true }]);
    expect(notes({ status: 'partial', code })).toEqual([{ text: `The query history of Ventas was read in part: ${rest}`, warning: true }]);
  });

  it('does not warn of a type without query history', () => {
    expect(notes({ status: 'skipped', code: 'not_supported', read: 0, parsed: 0 })).toEqual([
      { text: 'Query history is not available for Ventas yet. Add SQL files your team uses to the context instead.', warning: false },
    ]);
  });

  it('says that the SQL file of the connection was used instead, and does not ask for one', () => {
    const skipped = history({ status: 'skipped', code: 'not_supported', read: 0, parsed: 0 });
    const file = evidenceSource({ sourceKind: 'sql_file', sourceKey: null, partId: 'p', read: 2, parsed: 2, sourceKeys: ['sales'] });
    expect(hasFileInstead(skipped, [skipped, file])).toBe(true);
    expect(evidenceNotes(skipped, 'Ventas', true).map((n) => n.text)).toEqual(['Query history is not available for Ventas yet.', 'Its SQL file was used instead.']);
    expect(evidenceNotes(history({ status: 'failed', code: 'something_else' }), 'Ventas', true).map((n) => n.text)).toEqual([
      'The query history of Ventas was not read: the data source refused the request. Generate again later.',
      'Its SQL file was used instead.',
    ]);
  });

  it('says that a change of the settings kept it from being used, without a warning', () => {
    expect(notes({ status: 'skipped', code: 'settings_changed', read: 0, parsed: 0 })).toEqual([
      { text: 'The query history of Ventas was not used: it was switched off, or its settings changed, while it was read. Generate again to use it with the new settings.', warning: false },
    ]);
  });

  it('says how many older queries were left out at the limit', () => {
    const limit = 'left out: a run reads only so many. An administrator can change the limit.';
    const only = (over: object) => notes(over).map((n) => n.text);
    expect(only({ status: 'partial', leftOut: 507 })).toEqual([`507 older queries were ${limit}`]);
    expect(only({ status: 'partial', leftOut: 1 })).toEqual([`1 older query was ${limit}`]);
    expect(only({ status: 'partial', code: 'limit_reached' })).toEqual([`Older queries were ${limit}`]);
  });

  it('says why queries were not used', () => {
    const texts = notes({ parsed: 45, failed: { parse_failed: 2, too_long: 1 } }).map((n) => n.text);
    expect(texts.join(' ')).toMatch(/2 queries are written in a way Knecta cannot read yet\./);
    expect(texts).toHaveLength(2);
  });
});

describe('the run report with a query history', () => {
  const show = (sources: ReturnType<typeof history>[]) => {
    server.use(http.get('*/api/semantic-models/model-1/evidence/summary', () => HttpResponse.json({}, { status: 500 })));
    render(<RunReportView run={run({ report: { ...ACROSS_REPORT, evidence: { ...EVIDENCE, sources } }, sources: SOURCES })} modelId="model-1" isLatest={false} canWrite />, { wrapperOptions: { user } });
  };

  const read = () => screen.getByRole('list', { name: 'Query history, views and SQL files' });

  it('lists it first, under a name that says so', () => {
    show([evidenceSource({ sourceKind: 'view', sourceKey: 'sales' }), history()]);

    const rows = within(read()).getAllByRole('listitem');
    // The period stands under the label
    expect(rows[0].textContent).toBe(`Query historyRun by 37 people, from ${formatDate(SINCE)} to ${formatDate(UNTIL)}.48 queries`);
    expect(rows[1]).toHaveTextContent('Views');
  });

  it('names the connection of each when there are several', () => {
    show([history(), history({ sourceKey: 'other' })]);

    expect(within(read()).getByText('Query history of Almacén de ventas')).toBeInTheDocument();
  });

  it('keeps who ran the queries out of what it could not use', () => {
    show([history()]);
    expect(read()).toHaveTextContent('Run by 37 people');
    expect(screen.queryByText('What it could not use')).not.toBeInTheDocument();
  });

  it('lists there only the reason of a history that was read in part', () => {
    show([history({ status: 'partial', leftOut: 507 })]);
    const items = within(screen.getByRole('list', { name: 'Query history, views and SQL files that were not used' })).getAllByRole('listitem');
    expect(items.map((i) => i.textContent)).toEqual(['Query history507 older queries were left out: a run reads only so many. An administrator can change the limit.']);
    expect(within(read()).getByText(/^Run by 37 people/)).toBeInTheDocument();
  });

  it('shows no period for a history that was not read', () => {
    show([history({ status: 'failed', code: 'timeout', read: 0, parsed: 0 })]);
    expect(read()).toHaveTextContent('Query historyNot read');
    expect(screen.queryByText(/Run by 37 people/)).not.toBeInTheDocument();
  });
});
