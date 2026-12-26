/** The addresses the Doctor links to open their target (OD.8). */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { useLocation } from 'react-router-dom';
import { server } from '../../../mocks/server';
import { render } from '../../../utils/test-utils';
import { useElementLink } from '../../../../components/semantic-models/review/useElementLink';
import { useRegenerationLink, type RegenerationLinkOptions } from '../../../../components/semantic-models/regeneration/regenerationLinks';
import { VerifiedQueriesPanel } from '../../../../components/ontologies/VerifiedQueriesPanel';
import { ConfirmProvider } from '../../../../ui';

function Address() {
  return <output data-testid="address">{useLocation().search}</output>;
}
const address = () => screen.getByTestId('address').textContent;

const element = (key: string) => ({ id: `id-${key}`, key, name: key.split('::').pop(), kind: 'metric' });

describe('?element= (metrics and relationships)', () => {
  let queries: URLSearchParams[] = [];
  const onFound = vi.fn();
  const onMissing = vi.fn();

  function Probe({ kind }: { kind: 'metric' | 'relationship' }) {
    useElementLink({ modelId: 'sm-1', kind, onFound, onMissing });
    return <Address />;
  }

  beforeEach(() => {
    queries = [];
    onFound.mockClear();
    onMissing.mockClear();
    server.use(
      http.get('*/api/semantic-models/:id/elements', ({ request }) => {
        queries.push(new URL(request.url).searchParams);
        return HttpResponse.json({ data: { items: [element('net'), element('orders::net')], total: 2, page: 1, pageSize: 100, totalPages: 1, modelVersion: 1 } });
      }),
    );
  });

  it('finds the element by its full key and drops the param, keeping the others', async () => {
    render(<Probe kind="metric" />, { wrapperOptions: { route: '/x?element=orders%3A%3Anet&keep=1' } });
    await waitFor(() => expect(onFound).toHaveBeenCalledWith(expect.objectContaining({ id: 'id-orders::net' })));
    expect(queries[0].get('q')).toBe('net');
    expect(queries[0].get('kind')).toBe('metric');
    await waitFor(() => expect(address()).toBe('?keep=1'));
    expect(onMissing).not.toHaveBeenCalled();
  });

  it('says when the element is gone', async () => {
    render(<Probe kind="relationship" />, { wrapperOptions: { route: '/x?element=a_to_b' } });
    await waitFor(() => expect(onMissing).toHaveBeenCalledWith('The relationship a_to_b is not in this model any more'));
    expect(onFound).not.toHaveBeenCalled();
    await waitFor(() => expect(address()).toBe(''));
  });

  it('says when it cannot be read', async () => {
    server.use(http.get('*/api/semantic-models/:id/elements', () => HttpResponse.json({ message: 'no' }, { status: 500 })));
    render(<Probe kind="metric" />, { wrapperOptions: { route: '/x?element=net' } });
    await waitFor(() => expect(onMissing).toHaveBeenCalledWith('The metric net could not be opened'));
  });
});

describe('?regenerate=, ?addTables= and ?changes=', () => {
  const start = vi.fn();
  const openChanges = vi.fn();
  const onRefused = vi.fn();
  beforeEach(() => vi.clearAllMocks());

  function Probe(props: Partial<RegenerationLinkOptions>) {
    useRegenerationLink({ ready: true, canGenerate: true, start, openChanges, onRefused, ...props });
    return <Address />;
  }
  const open = (search: string, props: Partial<RegenerationLinkOptions> = {}) => render(<Probe {...props} />, { wrapperOptions: { route: `/x${search}` } });

  it('opens the regeneration of the named datasets', async () => {
    open('?regenerate=orders&regenerate=clients');
    await waitFor(() => expect(address()).toBe(''));
    expect(start).toHaveBeenCalledTimes(1);
    expect(start).toHaveBeenCalledWith({ scope: 'datasets', datasets: ['orders', 'clients'] });
  });

  it('opens the dialog that adds tables', async () => {
    open('?addTables=public.a');
    await waitFor(() => expect(address()).toBe(''));
    expect(start).toHaveBeenCalledWith({ scope: 'new_tables', tables: ['public.a'] });
  });

  describe('of a model with several connections (#648)', () => {
    const source = (key: string, databaseName: string | null) => ({ key, connectionId: `id-${key}`, connectionName: key, dbType: 'postgresql', databaseName });
    const sources = [source('sales', 'retail'), source('ops', 'ops'), source('lake', null)];
    const documentOf = (...names: string[]) => ({ semantic_model: [{ datasets: names.map((from, i) => ({ name: `d${i}`, source: from })) }] });
    const started = async (search: string, props: Partial<RegenerationLinkOptions> = {}) => {
      open(`${search}&keep=1`, { sources, document: documentOf('files.public.x', 'FILES.public.y', 'retail.public.z'), ...props });
      await waitFor(() => expect(address()).toBe('?keep=1'));
      return start.mock.calls.map(([target]) => target.tables);
    };

    it('adds the tables of the connection the link names', async () => {
      expect(await started('?addTables=public.a&addTables=public.b&source=ops')).toEqual([
        [
          { sourceKey: 'ops', schema: 'public', table: 'a' },
          { sourceKey: 'ops', schema: 'public', table: 'b' },
        ],
      ]);
      expect(openChanges).not.toHaveBeenCalled();
    });

    it('names the database of a connection that covers several', async () => {
      expect(await started('?addTables=public.a&source=lake&database=archive')).toEqual([[{ connectionId: 'id-lake', database: 'archive', schema: 'public', table: 'a' }]]);
    });

    it('takes the one database its datasets are in when the link names none', async () => {
      expect(await started('?addTables=public.a&source=lake')).toEqual([[{ connectionId: 'id-lake', database: 'files', schema: 'public', table: 'a' }]]);
    });

    it.each([
      ['the model does not have the connection', '?addTables=public.a&source=gone', {}],
      ['the only connection is another one', '?addTables=public.a&source=gone', { sources: [sources[0]] }],
      ['the connection now reads another database', '?addTables=public.a&source=ops&database=old', {}],
      ['the database cannot be told', '?addTables=public.a&source=lake', { document: documentOf('files.public.x', 'archive.public.y') }],
    ])('opens Schema changes when %s', async (_why, search, props) => {
      expect(await started(search, props)).toEqual([]);
      expect(openChanges).toHaveBeenCalledTimes(1);
    });

    it('sends the same request as before for a link without a connection', async () => {
      expect(await started('?addTables=public.a')).toEqual([['public.a']]);
    });

    it('names the table alone in a model with one connection', async () => {
      expect(await started('?addTables=public.a&source=sales', { sources: [sources[0]] })).toEqual([['public.a']]);
    });

    it('still needs semantic_models:generate', async () => {
      expect(await started('?addTables=public.a&source=gone', { canGenerate: false })).toEqual([]);
      expect(openChanges).not.toHaveBeenCalled();
      expect(onRefused).toHaveBeenCalledTimes(1);
    });
  });

  it('opens Schema changes', async () => {
    open('?changes=1');
    await waitFor(() => expect(openChanges).toHaveBeenCalledTimes(1));
    expect(start).not.toHaveBeenCalled();
  });

  it('starts nothing without semantic_models:generate, and drops the param', async () => {
    open('?regenerate=orders', { canGenerate: false });
    await waitFor(() => expect(address()).toBe(''));
    expect(start).not.toHaveBeenCalled();
    expect(onRefused).toHaveBeenCalledWith('Regenerating datasets or adding tables needs someone who may generate semantic models.');
  });

  it('waits for the model', () => {
    open('?regenerate=orders', { ready: false });
    expect(start).not.toHaveBeenCalled();
    expect(address()).toBe('?regenerate=orders');
  });
});

describe('?section=verified&query=', () => {
  const query = (id: string, question: string) => ({
    id,
    ontologyId: 'onto-1',
    question,
    sql: 'select 1',
    notes: null,
    status: 'active',
    lastValidatedAt: null,
    validationError: null,
    createdByUserId: 'u',
    createdByName: 'María López',
    createdAt: '2026-12-01T00:00:00Z',
    updatedAt: '2026-12-01T00:00:00Z',
  });
  const onNotify = vi.fn();

  beforeEach(() => {
    onNotify.mockClear();
    server.use(
      http.get('*/api/ontologies/:id/verified-queries', () =>
        HttpResponse.json({ data: { items: [query('q-1', 'First question'), query('q-2', 'Second question')], total: 2 } }),
      ),
    );
  });

  const panel = (props: Partial<React.ComponentProps<typeof VerifiedQueriesPanel>>) =>
    render(
      <ConfirmProvider>
        <VerifiedQueriesPanel ontologyId="onto-1" canWrite onNotify={onNotify} {...props} />
      </ConfirmProvider>,
    );

  it('shows the linked query first and opens its editor', async () => {
    panel({ linkedId: 'q-2', editLinked: true });
    const dialog = await screen.findByRole('dialog');
    // The dialog is there before it is filled
    expect(await within(dialog).findByDisplayValue('Second question')).toBeInTheDocument();
    expect(onNotify).not.toHaveBeenCalled();
  });

  it('marks it without opening the editor, first in the list', async () => {
    panel({ linkedId: 'q-2' });
    const second = await screen.findByText('Second question');
    expect(second.compareDocumentPosition(screen.getByText('First question')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('opens no editor without ontologies:write', async () => {
    panel({ linkedId: 'q-2', editLinked: true, canWrite: false });
    await screen.findByText('Second question');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('says when the linked query is gone', async () => {
    panel({ linkedId: 'q-404', editLinked: true });
    await waitFor(() => expect(onNotify).toHaveBeenCalledWith('That verified query no longer exists', 'error'));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });
});
