/**
 * OD.16 (#584): the remap dialog. The suggested column, columns other fields
 * use, the dry-run preview, the apply with If-Match, a stale version with
 * Reload, the messages of the refusals and the steps after the apply; and
 * the row action of the Datasets tab.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';

import { server } from '../../../__tests__/mocks/server';
import { render } from '../../../__tests__/utils/test-utils';
import { mockViewportWidth } from '../../../__tests__/utils/viewport';
import { ApiError } from '../../../services/api';
import { remapErrorMessage, type FieldRemapResult } from '../../../services/semanticModelRemap';
import { DatasetsReviewTab } from '../review/DatasetsReviewTab';
import { RemapFieldDialog, type RemapFieldDialogProps } from '../RemapFieldDialog';

const expr = (e: string) => ({ dialects: [{ dialect: 'ANSI_SQL', expression: e }] });
const DOCUMENT = {
  semantic_model: [
    {
      name: 'sales',
      datasets: [
        {
          name: 'customers',
          source: 'retail.public.customers',
          fields: [
            { name: 'region', expression: expr('region_code') },
            { name: 'country', expression: expr('"country_code"') },
            { name: 'full_name', expression: expr("first_name || ' ' || last_name") },
          ],
        },
      ],
    },
  ],
};
const col = (name: string, dataType = 'text') => ({ name, dataType, nativeType: dataType, isNullable: true, isPrimaryKey: false });
const row = (id: string, name: string) => ({
  id, kind: 'field', key: `customers.${name}`, name, dataset: 'customers', summary: {}, origin: 'generated', reviewStatus: 'accepted', checkStatus: 'not_checked',
  reasonCode: null, evidence: {}, inModel: true, editedByUser: false, decidedByUserId: null, decidedAt: null, runId: null, updatedAt: '2026-12-20T10:00:00Z',
});

const result = (to: string, over: Partial<FieldRemapResult['dependents']> = {}): FieldRemapResult => ({
  modelVersion: 7,
  field: { elementId: 'f-1', key: 'customers.region', dataset: 'customers', name: 'region' },
  from: 'region_code', to, typeFrom: 'text', typeTo: 'character varying', typeChange: 'compatible',
  dependents: {
    relationships: [{ elementId: 'r-1', key: 'customers_to_regions' }],
    metrics: [
      { elementId: 'm-1', key: 'customers_by_region', rewritten: true, needsEdit: false },
      { elementId: 'm-2', key: 'region_share', rewritten: false, needsEdit: true },
    ],
    fields: [{ elementId: 'f-9', key: 'customers.region_label', needsEdit: true }],
    concepts: [{ id: 'c-1', ontologyId: 'o-1', name: 'Customer' }],
    conceptCount: 1,
    verifiedQueries: [{ id: 'q-1', ontologyId: 'o-1', question: 'Customers per region' }],
    verifiedQueryCount: 1,
    ...over,
  },
});

let version: number;
let columns: ReturnType<typeof col>[];
let calls: { dryRun: boolean; toColumn: string; ifMatch: string | null }[];
let onApply: () => Response | null;

beforeEach(() => {
  mockViewportWidth(1440);
  version = 7;
  columns = [col('customer_id', 'integer'), col('country_code'), col('sales_region'), col('first_name')];
  calls = [];
  onApply = () => null;
  server.use(
    http.get('*/api/semantic-models/m-1', () => HttpResponse.json({ data: { id: 'm-1', connectionId: 'c-1', databaseName: 'retail', model: DOCUMENT, modelVersion: version } })),
    http.get('*/api/semantic-models/m-1/elements/f-1', () => HttpResponse.json({ data: { ...row('f-1', 'region'), fragment: null, regeneratedProposal: null, modelVersion: version } })),
    http.get('*/api/connections/c-1/databases/retail/schemas/public/tables/customers/columns', () => HttpResponse.json({ data: columns })),
    http.post('*/api/semantic-models/m-1/elements/f-1/remap', async ({ request }) => {
      const body = (await request.json()) as { toColumn: string; dryRun?: boolean };
      calls.push({ dryRun: body.dryRun === true, toColumn: body.toColumn, ifMatch: request.headers.get('if-match') });
      const refused = body.dryRun ? null : onApply();
      return refused ?? HttpResponse.json({ data: result(body.toColumn) });
    }),
  );
});
afterEach(() => server.resetHandlers());

function open(props: Partial<RemapFieldDialogProps> = {}) {
  const handlers = { onClose: vi.fn(), onApplied: vi.fn() };
  render(<RemapFieldDialog open modelId="m-1" elementId="f-1" fieldLabel="customers.region" currentColumn="region_code" {...handlers} {...props} />);
  return handlers;
}
const still = () => screen.findByRole('region', { name: 'Still to edit by hand' });

describe('RemapFieldDialog', () => {
  it('starts on the suggested column and previews it without writing', async () => {
    open({ suggestedColumn: 'sales_region' });
    const edits = await still();
    expect(edits).toHaveTextContent('region_share');
    expect(edits).toHaveTextContent('customers.region_label');
    expect(edits).toHaveTextContent('Customers per region');
    expect(screen.getByText('Rejected elements, and new versions still waiting for a decision, keep the old column.')).toBeInTheDocument();
    const follows = screen.getByRole('region', { name: 'Follows the field' });
    expect(follows).toHaveTextContent('customers_to_regions');
    expect(follows).toHaveTextContent('1 metric rewritten');
    expect(screen.getByRole('combobox', { name: 'New column' })).toHaveTextContent('sales_region');
    expect(screen.getByText('The table no longer has this column.')).toBeInTheDocument();
    expect(calls).toEqual([{ dryRun: true, toColumn: 'sales_region', ifMatch: '"7"' }]);
  });

  it('asks for a column first, and does not offer one another field uses', async () => {
    const user = userEvent.setup();
    open();
    await user.click(await screen.findByRole('combobox', { name: 'New column' }));
    expect(screen.getByRole('option', { name: /country_code/ })).toHaveAttribute('aria-disabled', 'true');
    expect(screen.getByRole('option', { name: /country_code/ })).toHaveTextContent('used by country');
    expect(calls).toHaveLength(0);
    await user.click(screen.getByRole('option', { name: /sales_region/ }));
    await still();
    expect(screen.getByRole('button', { name: 'Apply' })).toBeEnabled();
  });

  it('applies with If-Match, then says to rebuild and offers a check-up', async () => {
    const user = userEvent.setup();
    const onRunCheckup = vi.fn();
    const { onApplied, onClose } = open({ suggestedColumn: 'sales_region', onRunCheckup });
    await still();
    await user.click(screen.getByRole('button', { name: 'Apply' }));
    expect(await screen.findByText('Rebuild the ontology')).toBeInTheDocument();
    expect(calls[1]).toEqual({ dryRun: false, toColumn: 'sales_region', ifMatch: '"7"' });
    expect(screen.getByText('Rejected elements, and new versions still waiting for a decision, keep the old column.')).toBeInTheDocument();
    expect(onApplied).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('link', { name: 'Customers per region' })).toHaveAttribute('href', '/ontologies/o-1?section=verified');
    await user.click(screen.getByRole('button', { name: 'Run a check-up' }));
    expect(onClose).toHaveBeenCalled();
    expect(onRunCheckup).toHaveBeenCalledTimes(1);
  });

  it('has no check-up button without onRunCheckup', async () => {
    const user = userEvent.setup();
    open({ suggestedColumn: 'sales_region' });
    await still();
    await user.click(screen.getByRole('button', { name: 'Apply' }));
    await screen.findByText('Rebuild the ontology');
    expect(screen.queryByRole('button', { name: 'Run a check-up' })).not.toBeInTheDocument();
  });

  it('on a stale version offers Reload, previews the new version, and only then applies', async () => {
    const user = userEvent.setup();
    const { onApplied } = open({ suggestedColumn: 'sales_region' });
    await still();
    onApply = () => HttpResponse.json({ code: 'MODEL_VERSION_STALE', message: 'stale' }, { status: 409 });
    await user.click(screen.getByRole('button', { name: 'Apply' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/Someone changed this model/);
    expect(onApplied).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Apply' })).toBeDisabled();
    version = 8;
    onApply = () => null;
    await user.click(screen.getByRole('button', { name: 'Reload' }));
    await still();
    await user.click(screen.getByRole('button', { name: 'Apply' }));
    await waitFor(() => expect(onApplied).toHaveBeenCalledTimes(1));
    expect(calls.slice(2)).toEqual([
      { dryRun: true, toColumn: 'sales_region', ifMatch: '"8"' },
      { dryRun: false, toColumn: 'sales_region', ifMatch: '"8"' },
    ]);
  });

  it('says so when the columns cannot be read, and never applies unseen', async () => {
    server.use(http.get('*/api/connections/c-1/databases/*', () => HttpResponse.json({ message: 'Login timeout' }, { status: 500 })));
    open();
    expect(await screen.findByText(/The columns of the table could not be read/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Apply' })).toBeDisabled();
  });

  it('says what to do when the warehouse is not running', async () => {
    server.use(http.get('*/api/connections/c-1/databases/*', () => HttpResponse.json({ code: 'CATALOG_UNAVAILABLE', message: 'raw', details: { reason: 'no_warehouse' } }, { status: 503 })));
    open();
    expect(await screen.findByText(/^The columns of the table could not be read\. The SQL warehouse of the connection is not running or did not answer\. Start it/)).toBeInTheDocument();
  });

  it('says what keeps the old column even when nothing is left to edit', async () => {
    server.use(
      http.post('*/api/semantic-models/m-1/elements/f-1/remap', () =>
        HttpResponse.json({ data: result('sales_region', { metrics: [], fields: [], verifiedQueries: [], verifiedQueryCount: 0 }) }),
      ),
    );
    open({ suggestedColumn: 'sales_region' });
    expect(await screen.findByText('Rejected elements, and new versions still waiting for a decision, keep the old column.')).toBeInTheDocument();
    expect(screen.queryByRole('region', { name: 'Still to edit by hand' })).not.toBeInTheDocument();
  });

  it('counts what the person may not see', async () => {
    server.use(
      http.post('*/api/semantic-models/m-1/elements/f-1/remap', () =>
        HttpResponse.json({ data: result('sales_region', { concepts: [], conceptCount: 2, verifiedQueries: [], verifiedQueryCount: 3 }) }),
      ),
    );
    open({ suggestedColumn: 'sales_region' });
    expect(await still()).toHaveTextContent(/3 verified queries.*ontology read permission/);
    expect(screen.getByRole('region', { name: 'Follows the field' })).toHaveTextContent(/2 business concepts.*ontology read permission/);
  });
});

describe('remapErrorMessage', () => {
  it.each([
    [400, 'NOT_A_FIELD', undefined, /Only a field/],
    [400, 'COMPUTED_FIELD', undefined, /computed by an expression/],
    [400, 'COLUMN_UNCHANGED', undefined, /already uses the column sales_region/],
    [404, 'ELEMENT_NOT_FOUND', undefined, /no longer in the model/],
    [409, 'ELEMENT_NOT_IN_MODEL', undefined, /was rejected/],
    [409, 'COLUMN_NOT_FOUND', undefined, /has no column sales_region/],
    [409, 'COLUMN_IN_USE', { fields: ['territory'] }, /The field territory already uses/],
    [409, 'MODEL_VERSION_STALE', undefined, /Someone changed this model/],
    [422, 'TYPE_INCOMPATIBLE', { typeFrom: 'text', typeTo: 'integer' }, /is integer, which does not fit the type of the field \(text\)/],
    [422, 'OSSIE_SCHEMA_INVALID', undefined, /would not be valid/],
    [428, 'PRECONDITION_REQUIRED', undefined, /Reload and try again/],
    [503, 'CATALOG_UNAVAILABLE', { reason: 'permission_denied' }, /may not read the columns/],
    [503, 'CATALOG_UNAVAILABLE', { reason: 'discovery_failed' }, /could not be read from the data source/],
    [503, 'CATALOG_UNAVAILABLE', { reason: 'no_warehouse' }, /nothing was changed\. The SQL warehouse of the connection is not running/],
    [503, 'CATALOG_UNAVAILABLE', { reason: 'unity_catalog_required' }, /nothing was changed\. Knecta reads Databricks tables only from Unity Catalog/],
    [503, 'BULK_TIMEOUT', undefined, /took too long/],
  ])('%i %s', (status, code, details, words) => {
    expect(remapErrorMessage(new ApiError('raw', status, code, details), 'sales_region')).toMatch(words);
  });
});

describe('the row action of the Datasets tab', () => {
  beforeEach(() => {
    server.use(
      http.get('*/api/semantic-models/m-1/elements', ({ request }) => {
        const field = new URL(request.url).searchParams.get('kind') === 'field';
        const items = field ? [row('f-1', 'region'), row('f-3', 'full_name')] : [{ ...row('d-1', 'customers'), kind: 'dataset', key: 'customers' }];
        return HttpResponse.json({ data: { items, total: items.length, page: 1, pageSize: 50, totalPages: 1, modelVersion: 7 } });
      }),
    );
  });
  const tab = (canWrite: boolean) =>
    render(<DatasetsReviewTab modelId="m-1" document={DOCUMENT} modelVersion={7} canWrite={canWrite} onChanged={vi.fn()} onReload={vi.fn()} />);

  it('opens the dialog from a plain field, and is not offered for a computed one', async () => {
    const user = userEvent.setup();
    tab(true);
    await user.click(await screen.findByRole('button', { name: 'Change source column of region' }));
    expect(within(await screen.findByRole('dialog')).getByText('Change source column')).toBeInTheDocument();
    expect(await screen.findByText('region_code')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Change source column of full_name', hidden: true })).not.toBeInTheDocument();
  });

  it('moves to the field panel while the panel is open beside the table', async () => {
    const user = userEvent.setup();
    tab(true);
    await user.click(await screen.findByText('region'));
    await user.click(await screen.findByRole('button', { name: 'Change source column' }));
    expect(await screen.findByRole('dialog')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Change source column of region', hidden: true })).not.toBeInTheDocument();
  });

  it('is hidden without the write permission', async () => {
    tab(false);
    await screen.findByText('full_name');
    expect(screen.queryByRole('button', { name: /Change source column/ })).not.toBeInTheDocument();
  });
});

/** #647: the columns are those of the connection the dataset is on. */
describe('RemapFieldDialog, several connections', () => {
  const SOURCES = [
    { key: 'sales', connectionId: 'c-1', connectionName: 'Sales Postgres', dbType: 'postgresql', databaseName: 'shop' },
    { key: 'crm', connectionId: 'c-2', connectionName: 'CRM Postgres', dbType: 'postgresql', databaseName: 'retail' },
  ];
  const serveModel = (sources: object[]) =>
    server.use(
      http.get('*/api/semantic-models/m-1', () => HttpResponse.json({ data: { id: 'm-1', connectionId: 'c-1', databaseName: 'shop', model: DOCUMENT, modelVersion: version, sources } })),
      http.get('*/api/connections/c-2/databases/retail/schemas/public/tables/customers/columns', () => HttpResponse.json({ data: columns })),
    );

  it('reads the columns of the second connection and names it', async () => {
    serveModel(SOURCES);
    open({ suggestedColumn: 'sales_region' });
    expect(await screen.findByText('The columns are read from the connection CRM Postgres.')).toBeInTheDocument();
    expect(screen.getByRole('combobox', { name: 'New column' })).toHaveTextContent('sales_region');
  });

  it('says that the connection is not known instead of reading the first one', async () => {
    serveModel(SOURCES.map((s) => ({ ...s, databaseName: 'elsewhere' })));
    open();
    expect(await screen.findByText(/The columns cannot be listed/)).toBeInTheDocument();
  });

  it('has words for a refusal because the connection is not known', () => {
    expect(remapErrorMessage(new ApiError('x', 503, 'CATALOG_UNAVAILABLE', { reason: 'source_unknown' }), 'a')).toContain('does not say which of its connections');
  });
});
