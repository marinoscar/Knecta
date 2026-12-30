/** How the dataset editor is reached (#623): the Datasets tab, the schema changes dialog and `?addDataset=1`. */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';

import { server } from '../../../../../__tests__/mocks/server';

import { render } from '../../../../../__tests__/utils/test-utils';
import SemanticModelDetailPage from '../../../../../pages/SemanticModelDetailPage';
import { ConfirmProvider } from '../../../../../ui';
import { SchemaDriftDialog } from '../../../regeneration/SchemaDriftDialog';
import { DatasetsReviewTab } from '../../../review/DatasetsReviewTab';
import { VERSION, makeDocument, ok, row, serve, MODEL, button, type } from './datasetKit';

let mockCanWrite = true;
vi.mock('react-router-dom', async () => ({ ...(await vi.importActual<object>('react-router-dom')), useParams: () => ({ id: 'm' }) }));
vi.mock('../../../../../hooks/usePermissions', () => ({
  usePermissions: () => ({ hasPermission: (p: string) => (p === 'semantic_models:write' ? mockCanWrite : true) }),
}));

const setup = () => userEvent.setup({ delay: null, pointerEventsCheck: 0 });
beforeEach(() => {
  mockCanWrite = true;
});

describe('Datasets tab', () => {
  const listed = () =>
    serve({
      'GET elements': ({ query }) => {
        const items = query.get('kind') === 'dataset' ? [row('dataset', 'orders')] : [];
        return ok({ items, total: items.length, page: 1, pageSize: 50, totalPages: 1, modelVersion: VERSION });
      },
    });
  const tab = (canWrite: boolean, onAddDataset = vi.fn()) => {
    render(<DatasetsReviewTab modelId={MODEL} document={makeDocument()} modelVersion={VERSION} lastRun={null} canWrite={canWrite} onChanged={vi.fn()} onReload={vi.fn()} onAddDataset={onAddDataset} />);
    return onAddDataset;
  };

  it('offers "Add dataset" and opens the stored dataset in the editor', async () => {
    listed();
    const user = setup();
    const onAdd = tab(true);
    await user.click(screen.getByRole('button', { name: 'Add table' }));
    expect(onAdd).toHaveBeenCalled();
    await user.click(await screen.findByRole('button', { name: 'Edit' }));
    expect(await screen.findByRole('dialog', { name: 'Edit orders' })).toBeInTheDocument();
    expect(screen.getByLabelText(/^Source/)).toHaveValue('retail.public.orders');
  }, 20000);

  it.each([
    ['renamed elsewhere, so it is not listed any more', 'orders', 'sales_orders'],
    ['listed, but not in the loaded document', 'sales_orders', 'sales_orders'],
  ])('Edit on a dataset that is %s offers Reload and opens nothing', async (_case, open, listedAs) => {
    const api = serve({
      'GET elements': ({ query }) => {
        const items = query.get('kind') === 'dataset' && (query.get('dataset') ?? listedAs) === listedAs ? [row('dataset', listedAs)] : [];
        return ok({ items, total: items.length, page: 1, pageSize: 50, totalPages: 1, modelVersion: VERSION + 1 });
      },
    });
    const user = setup();
    const onReload = vi.fn();
    render(<DatasetsReviewTab modelId={MODEL} document={makeDocument()} modelVersion={VERSION} lastRun={null} canWrite onChanged={vi.fn()} onReload={onReload} />, {
      wrapperOptions: { route: `/semantic-models/m?dataset=${open}` },
    });
    await user.click(await screen.findByRole('button', { name: 'Edit' }));
    expect(await screen.findByText(/Someone changed this model since you opened it/)).toBeInTheDocument();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    await user.click(button('Reload'));
    expect(onReload).toHaveBeenCalledTimes(1);
    expect(api.writes()).toEqual([]);
  }, 20000);

  it('adds a field to the stored dataset on its own', async () => {
    const api = serve({
      'GET elements': ({ query }) => {
        const items = query.get('kind') === 'dataset' ? [row('dataset', 'orders')] : [];
        return ok({ items, total: items.length, page: 1, pageSize: 50, totalPages: 1, modelVersion: VERSION });
      },
      'POST elements': () => ok({ modelVersion: VERSION + 1, element: row('field', 'orders.channel') }),
    });
    const user = setup();
    tab(true);
    await user.click(await screen.findByRole('button', { name: 'Add field' }));
    type(/^Name/, 'channel');
    expect(api.writes()).toEqual([]);
    await user.click(button('Save'));
    await waitFor(() => expect(api.writes()).toEqual(['POST elements']));
    expect(api.to('POST elements')[0]).toMatchObject({ ifMatch: '"7"', body: { kind: 'field', dataset: 'orders', fragment: { name: 'channel' } } });
  }, 20000);

  it('offers neither without the write permission', async () => {
    listed();
    tab(false);
    await screen.findByRole('region', { name: 'orders' });
    expect(screen.queryByRole('button', { name: 'Add table' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Edit' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Add field' })).not.toBeInTheDocument();
  });
});

describe('Schema changes: "Add without AI"', () => {
  const drift = () =>
    serve({
      'GET drift': () =>
        ok({
          semanticModelId: MODEL,
          modelVersion: VERSION,
          checkedAt: '2026-12-21T10:00:00Z',
          status: 'checked',
          schemas: [{ schema: 'public', status: 'checked' }],
          newTables: [{ table: 'public.returns', type: 'TABLE', previouslyFailed: false }],
          removedTables: [],
          newColumns: [],
          removedColumns: [],
          changedTypes: [],
          inconclusiveTables: [],
          uncheckedFields: 0,
          counts: { newTables: 1, removedTables: 0, newColumns: 0, removedColumns: 0, changedTypes: 0 },
        }),
    });

  it('closes the dialog and hands over the table, also for someone who may not generate', async () => {
    drift();
    const user = setup();
    const onClose = vi.fn();
    const onAddDataset = vi.fn();
    render(<SchemaDriftDialog open modelId={MODEL} canGenerate={false} onClose={onClose} onRegenerate={vi.fn()} onAddDataset={onAddDataset} />);
    await user.click(await screen.findByRole('button', { name: 'Add public.returns without AI' }));
    expect(onClose).toHaveBeenCalled();
    expect(onAddDataset).toHaveBeenCalledWith('public.returns');
  });

  it('is absent when adding is not offered', async () => {
    drift();
    render(<SchemaDriftDialog open modelId={MODEL} canGenerate onClose={vi.fn()} onRegenerate={vi.fn()} />);
    await screen.findByText('1 change found');
    expect(screen.queryByRole('button', { name: /without AI/ })).not.toBeInTheDocument();
  });
});

describe('?addDataset=1', () => {
  const page = (route = '/semantic-models/m?addDataset=1') => {
    const api = serve({
      [`GET semantic-models/${MODEL}`]: () =>
        ok({
          id: MODEL,
          name: 'Retail',
          description: null,
          connectionId: 'c1',
          connection: { name: 'Warehouse' },
          databaseName: 'retail',
          status: 'ready',
          model: makeDocument(),
          modelVersion: VERSION,
          tableCount: 2,
          fieldCount: 4,
          relationshipCount: 0,
          metricCount: 0,
          createdByUserId: 'u',
          createdAt: '2026-12-12T00:00:00.000Z',
          updatedAt: '2026-12-12T00:00:00.000Z',
          hasGenerationContext: false,
        }),
    });
    render(
      <ConfirmProvider>
        <SemanticModelDetailPage />
      </ConfirmProvider>,
      { wrapperOptions: { route } },
    );
    return api;
  };

  it('opens "Add dataset", and writes nothing', async () => {
    const api = page();
    const dialog = await screen.findByRole('dialog', { name: 'Add table' });
    expect(within(dialog).getByText('Retail · connection Warehouse')).toBeInTheDocument();
    expect(button('Continue')).toBeInTheDocument();
    expect(api.writes()).toEqual([]);
  });

  describe('for a concept (OSL.3)', () => {
    const concept = '/semantic-models/m?addDataset=1&forOntology=o-1&forConcept=RiskAssessment';
    const ontology = (over: object | 404) =>
      server.use(
        http.get('*/api/ontologies/o-1', () => (over === 404 ? HttpResponse.json({ message: 'Not found' }, { status: 404 }) : HttpResponse.json({ data: { id: 'o-1', name: 'Supplier management', semanticModelId: MODEL, ...over } }))),
        http.get('*/api/ontologies/o-1/business/concepts/:name', () => HttpResponse.json({ data: { name: 'RiskAssessment', displayName: 'Risk assessment' } })),
      );

    it('says which concept needs the table, with names read by id', async () => {
      page(concept);
      ontology({});
      const dialog = await screen.findByRole('dialog', { name: 'Add table' });
      expect(await within(dialog).findByText('You need this for the concept Risk assessment')).toBeInTheDocument();
      expect(dialog).toHaveTextContent('in Supplier management.');
    });

    it.each([
      ['is unknown or out of reach', 404 as const],
      ['is built on another model', { semanticModelId: 'other' }],
    ])('says nothing when the ontology %s', async (_case, over) => {
      page(concept);
      ontology(over);
      const dialog = await screen.findByRole('dialog', { name: 'Add table' });
      await new Promise((r) => setTimeout(r, 100));
      expect(dialog).not.toHaveTextContent('You need this');
      expect(dialog).not.toHaveTextContent('RiskAssessment');
    });
  });

  it('refuses it in words without the write permission', async () => {
    mockCanWrite = false;
    page();
    expect(await screen.findByText(/Changing it needs “Can edit” access/)).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Add table' })).not.toBeInTheDocument());
  });
});
