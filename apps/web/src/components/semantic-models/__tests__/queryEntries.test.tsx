/**
 * #673: a query dataset on the regeneration screens. It is named by its
 * dataset with the "Query" chip, never by the `(query).` name of a run; a
 * retry asks for it by that run name; every reason has a sentence.
 */
import { describe, it, expect, vi } from 'vitest';
import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { render } from '../../../__tests__/utils/test-utils';
import type { OutstandingFailedTable, RegenerationReport } from '../../../services/semanticModelRegeneration';
import type { SemanticModelSource } from '../../../types';
import { failedTableRequest, requestLabel } from '../modelSources';
import { EntryName, failedCountWords, failedNoun, queryDatasetOf, queryDatasetOfName, runTableName, runTableWords } from '../queryEntries';
import { KeepUpToDateCard, failedHeading } from '../regeneration/KeepUpToDateCard';
import { RegenerateDialog, regenerationTitle } from '../regeneration/RegenerateDialog';
import { RegenerationSummary } from '../regeneration/RegenerationSummary';
import { queryNotCheckedSentence, queryReasonNeedsEdit, queryReasonSentence, reasonSentence } from '../review/reasonSentences';

const TABLE: OutstandingFailedTable = { table: 'public.inventory', reasonCode: 'timeout', message: 'timed out', runId: 'r-0' };
const QUERY: OutstandingFailedTable = { table: '(query).order_names', sourceKind: 'query', dataset: 'order_names', reasonCode: 'query_column_missing', message: 'gone', runId: 'r-0' };
const SOURCES: SemanticModelSource[] = [
  { key: 'sales', connectionId: 'c-1', connectionName: 'Sales Postgres', dbType: 'postgresql', databaseName: 'shop' },
  { key: 'finance', connectionId: 'c-2', connectionName: 'Finance', dbType: 'postgresql', databaseName: 'ledger' },
] as SemanticModelSource[];

describe('the name of a query dataset', () => {
  it('reads the dataset from the entry, or from the name a run gave it', () => {
    expect(queryDatasetOf(QUERY)).toBe('order_names');
    expect(queryDatasetOf({ table: '(query).order_names' })).toBe('order_names');
    expect(queryDatasetOf({ table: '', sourceKind: 'query', dataset: 'order_names' })).toBe('order_names');
    expect(queryDatasetOf(TABLE)).toBeNull();
    expect(queryDatasetOfName('public.orders')).toBeNull();
    expect(queryDatasetOfName('(query).')).toBeNull();
    expect(runTableName('(query).order_names')).toBe('order_names');
    expect(runTableName('public.orders')).toBe('public.orders');
    expect(runTableWords('(query).order_names')).toBe('order_names (a query)');
  });

  it('shows the dataset with the Query chip, and a table as it is', () => {
    const { container } = render(
      <>
        <EntryName entry={QUERY} />
        <EntryName entry={TABLE} />
      </>,
    );
    expect(container).toHaveTextContent('order_namesQuerypublic.inventory');
    expect(container).not.toHaveTextContent('(query)');
  });

  it('asks for a retry by the name of the run, also in a model with several connections', () => {
    expect(failedTableRequest(QUERY, undefined)).toBe('(query).order_names');
    expect(failedTableRequest({ ...QUERY, sourceKey: 'finance' }, SOURCES)).toBe('(query).order_names');
    expect(failedTableRequest({ ...TABLE, sourceKey: 'finance' }, SOURCES)).toEqual({ sourceKey: 'finance', schema: 'public', table: 'inventory' });
    expect(requestLabel('(query).order_names', SOURCES)).toBe('order_names');
    expect(regenerationTitle({ scope: 'failed_tables', tables: ['(query).order_names'] })).toBe('Retry order_names');
  });
});

describe('failures that are not all tables', () => {
  it('counts tables and datasets from a query apart, and names what a retry is about', () => {
    expect(failedCountWords([TABLE])).toBe('1 table');
    expect(failedCountWords([QUERY])).toBe('1 dataset from a query');
    expect(failedCountWords(['public.a', 'public.b', '(query).order_names'])).toBe('2 tables and 1 dataset from a query');
    expect(failedCountWords([])).toBe('0 tables');
    expect(failedNoun([TABLE, TABLE])).toBe('tables');
    expect(failedNoun([QUERY])).toBe('queries');
    expect(failedNoun(['public.a', '(query).order_names'])).toBe('tables and queries');
    expect(regenerationTitle({ scope: 'failed_tables' }, undefined, [TABLE, TABLE])).toBe('Retry failed tables');
    expect(regenerationTitle({ scope: 'failed_tables' }, undefined, [TABLE, QUERY])).toBe('Retry failed tables and queries');
    expect(regenerationTitle({ scope: 'failed_tables', tables: ['(query).a', '(query).b'] }, undefined, [TABLE])).toBe('Retry failed queries');
    expect(regenerationTitle({ scope: 'failed_tables', tables: [{ sourceKey: 'sales', schema: 'public', table: 'a' }, '(query).b'] }, SOURCES)).toBe('Retry failed tables and queries');
  });
});

describe('the reasons of a query dataset', () => {
  const CODES = [
    'query_not_read_only', 'query_table_missing', 'query_column_missing', 'query_fails', 'timeout', 'permission_denied', 'connection_unavailable',
    'multi_source_not_supported', 'query_table_not_in_model', 'source_unresolved', 'engine_not_supported', 'not_supported', 'no_warehouse', 'unity_catalog_required',
  ];

  it.each(CODES)('says what was not checked and why: %s', (code) => {
    const said = queryNotCheckedSentence(code);
    expect(said).toMatch(/^Not checked: .+\.$/);
    expect(said).not.toMatch(/Reason:/);
    expect(queryReasonSentence(code)).not.toMatch(/Reason:|this table/);
  });

  it('uses the words of the issue, and never an empty sentence', () => {
    expect(queryNotCheckedSentence('query_table_missing')).toBe('Not checked: the query reads a table that no longer exists.');
    expect(queryNotCheckedSentence('permission_denied')).toBe('Not checked: the login of a connection can no longer read a table of the query, or cannot tell whether it exists.');
    expect(queryNotCheckedSentence(null)).toBe('Not checked: the query could not be read.');
    expect(queryNotCheckedSentence('something_new')).toBe('Not checked. Reason: something new.');
    expect(reasonSentence('QUERY_NOT_READ_ONLY')).toBe('Not checked: the stored query is not read-only. Edit the query.');
    expect(queryNotCheckedSentence('QUERY_NOT_READ_ONLY')).toBe('Not checked: the stored query is not read-only. Edit the query.');
    expect(reasonSentence('unsupported_engine')).toBe('The proof cannot run on this type of database.');
  });

  it('offers the edit only where changing the query settles it', () => {
    for (const code of ['query_not_read_only', 'query_table_missing', 'query_column_missing', 'query_fails', 'query_table_not_in_model', 'multi_source_not_supported', 'source_unresolved']) {
      expect(queryReasonNeedsEdit(code)).toBe(true);
    }
    for (const code of ['timeout', 'permission_denied', 'connection_unavailable', 'engine_not_supported', 'not_supported', null]) {
      expect(queryReasonNeedsEdit(code)).toBe(false);
    }
  });
});

describe('the regeneration screens', () => {
  it('lists a failed query dataset by its name on the Overview card', () => {
    expect(failedHeading([TABLE, QUERY])).toBe('1 table and 1 dataset from a query could not be generated');
    expect(failedHeading([TABLE, TABLE])).toBe('2 tables could not be generated');
    render(<KeepUpToDateCard failedTables={[TABLE, QUERY]} canGenerate onRegenerate={vi.fn()} onCheckDrift={vi.fn()} />);
    const card = screen.getByRole('region', { name: 'Keep the model up to date' });
    expect(card).toHaveTextContent('order_namesQuery · The query names a column that no longer exists.');
    expect(card).not.toHaveTextContent('(query)');
    expect(within(card).getByRole('button', { name: 'Retry failed tables and queries' })).toBeInTheDocument();
  });

  it('retries a failed query dataset from the dialog by the name the API matches', async () => {
    const user = userEvent.setup();
    const onConfirm = vi.fn().mockResolvedValue(undefined);
    render(<RegenerateDialog target={{ scope: 'failed_tables' }} failedTables={[TABLE, QUERY]} onClose={vi.fn()} onConfirm={onConfirm} />);
    const dialog = screen.getByRole('dialog', { name: 'Retry failed tables and queries' });
    expect(within(dialog).getByRole('group', { name: 'Tables and queries to retry' })).toBeInTheDocument();
    expect(dialog).not.toHaveTextContent('(query)');
    const box = within(dialog).getByRole('checkbox', { name: /order_names/ });
    expect(box).toBeChecked();
    expect(box.closest('label')).toHaveTextContent('order_namesQueryThe query names a column that no longer exists.');
    await user.click(within(dialog).getByRole('checkbox', { name: /public\.inventory/ }));
    await user.click(within(dialog).getByRole('button', { name: 'Retry' }));
    expect(onConfirm).toHaveBeenCalledWith({ scope: 'failed_tables', tables: ['(query).order_names'], includeMetrics: false });
  });

  it('sends a query dataset by its name for the scope "datasets"', async () => {
    const user = userEvent.setup();
    const onConfirm = vi.fn().mockResolvedValue(undefined);
    render(<RegenerateDialog target={{ scope: 'datasets', datasets: ['order_names'] }} onClose={vi.fn()} onConfirm={onConfirm} />);
    await user.click(within(screen.getByRole('dialog', { name: 'Regenerate order_names' })).getByRole('button', { name: 'Regenerate' }));
    expect(onConfirm).toHaveBeenCalledWith({ scope: 'datasets', datasets: ['order_names'], includeMetrics: false });
  });

  it('names the scope of a run report without the run name', () => {
    const report: RegenerationReport = {
      semanticModelId: 'm-1', scope: 'failed_tables', datasets: ['order_names'], tables: ['public.inventory', '(query).order_names'], includeMetrics: false,
      baseModelVersion: 7, modelVersion: 8,
      merge: { replaced: 0, unchanged: 0, added: 0, keptProtected: 0, proposals: 0, keptRejected: 0, noLongerGenerated: 0, columnMissing: 0, notRegenerated: 0, renamed: 0 },
      items: {}, renamed: [], outOfDateOntologies: [],
    };
    render(<RegenerationSummary report={report} />);
    expect(screen.getByText('public.inventory, order_names (a query)')).toBeInTheDocument();
    expect(screen.queryByText(/out of date/)).not.toBeInTheDocument();
  });
});
