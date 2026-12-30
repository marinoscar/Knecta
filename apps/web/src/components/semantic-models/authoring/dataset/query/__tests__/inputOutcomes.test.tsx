/**
 * #676, the fix round: what a query over several connections answers when a
 * column cannot be carried into the join exactly (`input_type_not_supported`)
 * or a login may no longer read a table (`permission_denied`), the two new
 * reasons of a name that is no table (`system_catalog`,
 * `not_read_for_certain`), and a schema check asked for too often (429).
 * Nothing ran in each case: none of them reads as a fault of the query.
 */
import { describe, expect, it, vi } from 'vitest';
import { screen, within } from '@testing-library/react';
import { http, HttpResponse } from 'msw';

import { server } from '../../../../../../__tests__/mocks/server';
import { render } from '../../../../../../__tests__/utils/test-utils';
import { ApiError } from '../../../../../../services/api';
import type { QueryTestResult } from '../../../../../../services/semanticModelDatasetQueries';
import { driftErrorMessage, type SchemaDrift } from '../../../../../../services/semanticModelRegeneration';
import type { SemanticModelSource } from '../../../../../../types';
import { SchemaDriftDialog } from '../../../../regeneration/SchemaDriftDialog';
import { queryNotCheckedSentence, queryReasonNeedsEdit, queryReasonSentence, reasonSentence } from '../../../../review/reasonSentences';
import { MODEL, VERSION } from '../../__tests__/datasetKit';
import { QueryTestPanel } from '../QueryTestPanel';
import { checkSentence, inconclusiveSentence, problemSentence } from '../queryProblems';
import { passed } from './queryKit';

const SALES: SemanticModelSource = { key: 'sales', connectionId: 'c1', connectionName: 'Warehouse', dbType: 'postgresql', databaseName: 'retail' };
const OPS: SemanticModelSource = { key: 'ops-eu', connectionId: 'c2', connectionName: 'Operations', dbType: 'snowflake', databaseName: 'OPS' };
const SQL = 'SELECT c.id, a.owner FROM sales.public.customers c LEFT JOIN ops_eu.crm.accounts a ON a.customer_id = c.id';

/** A test over two connections that stopped at a table before anything was joined. */
const stopped = (code: string, problem: Record<string, string> = {}): QueryTestResult =>
  passed({
    status: 'inconclusive',
    checks: [
      { name: 'read_only', outcome: 'passed' },
      { name: 'tables_exist', outcome: 'passed' },
      { name: 'runs', outcome: 'inconclusive', code },
      { name: 'column_names', outcome: 'not_run' },
    ],
    problems: [{ code, ...problem }],
    columns: [],
    rows: [],
    rowCount: null,
    readOnlySession: 'not_offered',
  });

const TYPE =
  'The column billing_period of the table ops_eu.crm.accounts has a type or a value that Knecta cannot carry exactly into the join of a query over several connections. Nothing was joined, so nothing says your query is wrong. Leave the column out of the query, or create a view in that database that casts it, and read the view.';
const DENIED =
  'The login of the connection can no longer read the table ops_eu.crm.accounts, or cannot tell whether it exists. Nothing ran, so nothing says your query is wrong. Ask the owner of the connection for read access, then test again.';

describe('a column that cannot be carried into the join', () => {
  const at = { table: 'ops_eu.crm.accounts', columnName: 'billing_period' };

  it('names the column and its table, and says what to do', () => {
    expect(problemSentence({ code: 'input_type_not_supported', ...at }, SQL)).toBe(TYPE);
    const result = stopped('input_type_not_supported', at);
    expect(inconclusiveSentence(result)).toBe(`The query could not be tested. ${TYPE}`);
    expect(checkSentence(result.checks[2], result)).toBe(`Could not be checked. ${TYPE}`);
    // Testing again changes nothing, so it is not asked for
    expect(inconclusiveSentence(result)).not.toContain('test it again');
    // Never a cast in the query: the table is read before the query runs
    expect(TYPE).not.toMatch(/cast (it|the column) in the query/i);
  });

  it('says it with the names it has', () => {
    expect(problemSentence({ code: 'input_type_not_supported', table: 'ops_eu.crm.accounts' }, SQL)).toMatch(/^A column of the table ops_eu\.crm\.accounts has a type or a value/);
    expect(problemSentence({ code: 'input_type_not_supported', columnName: 'billing_period' }, SQL)).toMatch(/^The column billing_period has a type or a value/);
    expect(problemSentence({ code: 'input_type_not_supported' }, SQL)).toMatch(/^A column of a table of the query has a type or a value/);
    const bare = { ...stopped('input_type_not_supported'), problems: [] };
    expect(inconclusiveSentence(bare)).toMatch(/^The query could not be tested\. A column of a table of the query has a type/);
  });

  it('is a warning in the panel, never a failed test', () => {
    render(<QueryTestPanel result={stopped('input_type_not_supported', at)} sql={SQL} connectionName={null} sourceNames={{ sales: 'Warehouse', 'ops-eu': 'Operations' }} />);
    expect(screen.getByRole('alert')).toHaveTextContent(`The query could not be tested. ${TYPE}`);
    expect(screen.queryByText('The query did not pass the test')).not.toBeInTheDocument();
  });

  it('has a sentence in the review and in the schema changes, with "Edit query"', () => {
    expect(queryReasonSentence('input_type_not_supported')).toBe(
      'A column of a table the query reads has a type or a value that Knecta cannot carry exactly into the join of a query over several connections. Leave the column out of the query, or create a view in that database that casts it.',
    );
    expect(queryNotCheckedSentence('input_type_not_supported')).toMatch(/^Not checked: a column of a table the query reads has a type or a value/);
    expect(queryReasonNeedsEdit('input_type_not_supported')).toBe(true);
    // A relationship or a metric over such a dataset
    expect(reasonSentence('input_type_not_supported')).toBe(
      'A table it uses has a query over several connections, and a column of a table that query reads has a type or a value that Knecta cannot carry exactly into the join. Nothing was joined, so it was not checked. Leave the column out of the query, or create a view in that database that casts it.',
    );
    expect(reasonSentence('input_too_large')).toBe(
      'A table it uses has a query over several connections, and a table that query reads has more rows than Knecta reads. Nothing ran, so it was not checked.',
    );
  });
});

describe('a table the login may no longer read', () => {
  it('names the table, and asks for access', () => {
    expect(problemSentence({ code: 'permission_denied', table: 'ops_eu.crm.accounts' }, SQL)).toBe(DENIED);
    const result = stopped('permission_denied', { table: 'ops_eu.crm.accounts' });
    expect(inconclusiveSentence(result)).toBe(`The query could not be tested. ${DENIED}`);
    expect(checkSentence(result.checks[2], result)).toBe(`Could not be checked. ${DENIED}`);
    expect(problemSentence({ code: 'permission_denied', table: 'ops_eu.crm.accounts', columnName: 'owner' }, SQL)).toMatch(
      /^The login of the connection can no longer read the column owner of the table ops_eu\.crm\.accounts, or cannot tell whether it exists\./,
    );
    expect(problemSentence({ code: 'permission_denied' }, SQL)).toMatch(/can no longer read a table of the query, or cannot tell/);
  });

  it('keeps the short sentence of a query on one connection, which names no table', () => {
    const one = { ...stopped('permission_denied'), problems: [] };
    expect(inconclusiveSentence(one)).toBe('The query could not be tested. The login of the connection may not read this. Nothing says it is wrong: test it again.');
    expect(checkSentence(one.checks[2], one)).toBe('Could not be checked. The login of the connection may not read this.');
  });

  it('is not checked in the schema changes, and not broken', () => {
    expect(queryNotCheckedSentence('permission_denied')).toBe('Not checked: the login of a connection can no longer read a table of the query, or cannot tell whether it exists.');
    expect(queryReasonNeedsEdit('permission_denied')).toBe(false);
  });
});

describe('a name that is no table', () => {
  it('says that a dataset query cannot read the system tables', () => {
    expect(problemSentence({ code: 'unknown_table', table: 'pg_catalog.pg_authid', reason: 'system_catalog' }, SQL)).toBe(
      "pg_catalog.pg_authid is a system table of the database. A table from a query cannot read the database's system tables: read the tables that hold your data.",
    );
    expect(problemSentence({ code: 'unknown_table', reason: 'system_catalog' }, SQL)).toMatch(/^What is named here is a system table of the database\. A table from a query cannot read the database's system tables/);
  });

  it('asks for the plain form when the tables are not read one way only', () => {
    expect(problemSentence({ code: 'unknown_table', table: 'sales.public.customers', reason: 'not_read_for_certain' }, SQL)).toBe(
      'Knecta could not read the table list of this query one way only, at sales.public.customers, so the query is not sent. Write the tables after FROM and JOIN in the plain form: schema.table, with an alias if you need one.',
    );
    expect(problemSentence({ code: 'unknown_table', reason: 'not_read_for_certain' }, SQL)).toMatch(/^Knecta could not read the table list of this query one way only, so the query is not sent\./);
  });
});

describe('the schema changes dialog', () => {
  const drift = (inconclusiveTables: SchemaDrift['inconclusiveTables']): SchemaDrift => ({
    semanticModelId: MODEL,
    modelVersion: VERSION,
    checkedAt: '2026-12-21T10:00:00Z',
    status: 'partial',
    schemas: [],
    newTables: [],
    removedTables: [],
    newColumns: [],
    removedColumns: [],
    changedTypes: [],
    inconclusiveTables,
    uncheckedFields: 0,
    counts: { newTables: 0, removedTables: 0, newColumns: 0, removedColumns: 0, changedTypes: 0 },
    sources: [
      { key: 'sales', status: 'checked' },
      { key: 'ops-eu', status: 'checked' },
    ],
  });

  it('says why a query over several connections was not compared, and which table it is about', async () => {
    const at = { sourceKind: 'query' as const, sourceKeys: ['sales', 'ops-eu'], sourceKey: 'ops-eu' };
    server.use(
      http.get('*/api/semantic-models/:id/drift', () =>
        HttpResponse.json({
          data: drift([
            { ...at, dataset: 'accounts_360', table: 'crm.accounts', reasonCode: 'input_type_not_supported' },
            { ...at, dataset: 'owners_360', table: 'crm.owners', reasonCode: 'permission_denied' },
            { ...at, dataset: 'periods_360', table: 'crm.periods', column: 'billing_period', reasonCode: 'input_type_not_supported' },
          ]),
        }),
      ),
    );
    const onEditDataset = vi.fn();
    render(<SchemaDriftDialog open modelId={MODEL} sources={[SALES, OPS]} canGenerate onClose={vi.fn()} onRegenerate={vi.fn()} onEditDataset={onEditDataset} />);
    const group = within(await screen.findByRole('region', { name: 'Queries over several connections' }));
    const typed = group.getByText('crm.accounts').closest('li')!;
    expect(typed).toHaveTextContent(
      'Not checked: a column of a table the query reads has a type or a value that Knecta cannot carry exactly into the join of a query over several connections. Leave the column out of the query, or create a view in that database that casts it. The table is crm.accounts on Operations.',
    );
    expect(within(typed).getByRole('button', { name: 'Edit query of accounts_360' })).toBeInTheDocument();
    // The API names the column when the reason is about one
    expect(group.getByText('billing_period').closest('li')!).toHaveTextContent(
      'create a view in that database that casts it. The column is billing_period of table crm.periods on Operations.',
    );
    const denied = group.getByText('crm.owners').closest('li')!;
    expect(denied).toHaveTextContent('Not checked: the login of a connection can no longer read a table of the query, or cannot tell whether it exists. The table is crm.owners on Operations.');
    // Access is settled on the connection, not in the query
    expect(within(denied).queryByRole('button', { name: /Edit query/ })).not.toBeInTheDocument();
  });

  it('says when to try again after too many checks (429), not a generic error', async () => {
    server.use(
      http.get('*/api/semantic-models/:id/drift', () =>
        HttpResponse.json({ code: 'TOO_MANY_REQUESTS', message: 'Too many drift checks; try again later', details: { retryAfterSeconds: 42 } }, { status: 429 }),
      ),
    );
    render(<SchemaDriftDialog open modelId={MODEL} sources={[SALES, OPS]} canGenerate onClose={vi.fn()} onRegenerate={vi.fn()} />);
    expect(await screen.findByText('Too many schema checks in a short time. Try again in 42 seconds.')).toBeInTheDocument();
    expect(screen.queryByText(/Too many drift checks/)).not.toBeInTheDocument();
  });

  it('words the wait', () => {
    const tooMany = (details?: unknown) => new ApiError('Too many drift checks; try again later', 429, 'TOO_MANY_REQUESTS', details);
    expect(driftErrorMessage(tooMany({ retryAfterSeconds: 1 }))).toBe('Too many schema checks in a short time. Try again in 1 second.');
    expect(driftErrorMessage(tooMany({ retryAfterSeconds: 12.2 }))).toBe('Too many schema checks in a short time. Try again in 13 seconds.');
    expect(driftErrorMessage(tooMany())).toBe('Too many schema checks in a short time. Try again in a minute.');
    expect(driftErrorMessage(new ApiError('Model not found', 404))).toBe('Model not found');
    expect(driftErrorMessage('x')).toBe('The schema check failed');
  });
});
