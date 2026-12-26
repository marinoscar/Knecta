import { describe, it, expect, vi, beforeEach } from 'vitest';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { server } from '../../../../__tests__/mocks/server';
import { render } from '../../../../__tests__/utils/test-utils';
import { mockViewportWidth } from '../../../../__tests__/utils/viewport';
import type { NewModelImportResult } from '../../../../services/semanticModelInterchange';
import { NewModelFromFileDialog } from '../NewModelFromFileDialog';

const DOC = `semantic_model:
  - name: Ventas
    datasets:
      - name: pedidos
        source: dwh_ventas.public.pedidos
`;

const connection = (id: string, name: string, databaseName: string | null, over: object = {}) => ({
  id, name, dbType: 'postgresql', kind: 'warehouse', databaseName, capabilities: { discovery: true }, lastTestedAt: '2026-01-01T00:00:00Z', ...over,
});
const CONNECTIONS = [
  connection('w-1', 'Almacén Norte', 'analitica'),
  connection('w-2', 'Operaciones', null),
  connection('w-3', 'Finanzas', 'gl'),
  connection('w-4', 'Lakehouse', null, { capabilities: { discovery: false } }),
];
const DATABASES: Record<string, string[]> = { 'w-1': ['analitica', 'pruebas'], 'w-2': ['erp', 'crm'], 'w-3': ['gl'] };

const RESULT: NewModelImportResult = {
  dryRun: true,
  valid: true,
  problems: [],
  warnings: [],
  fixedIssues: [],
  counts: { dataset: 3, field: 14, relationship: 1, metric: 2 },
  sources: { status: 'checked', checked: 3, missing: [], unchecked: [] },
  modelSources: [
    { key: 'almacen-norte', connectionId: 'w-1', connectionName: 'Almacén Norte', dbType: 'postgresql', databaseName: 'analitica' },
    { key: 'operaciones', connectionId: 'w-2', connectionName: 'Operaciones', dbType: 'postgresql', databaseName: null },
  ],
  sourceMapping: [
    { dataset: 'pedidos', sourceKey: 'almacen-norte' },
    { dataset: 'clientes', sourceKey: 'almacen-norte' },
    { dataset: 'compras', sourceKey: 'operaciones' },
  ],
  databasesChanged: [{ from: 'dwh_ventas', to: 'analitica', datasets: 2 }],
  specVersion: '0.1.1',
  lossy: [],
  suggestedName: 'Ventas',
  semanticModel: null,
};

type Name = { name: string; databases: string[]; datasets: string[] };
const unmapped = (names: Name[], unnamed: string[] = []) => () =>
  HttpResponse.json({ statusCode: 422, code: 'IMPORT_SOURCE_UNMAPPED', message: 'Unmapped', details: { unmapped: [], names, unnamed } }, { status: 422 });
const refuse = (status: number, code: string, details?: object) => () => HttpResponse.json({ statusCode: status, code, message: `Refused: ${code}`, details }, { status });
const accept = (over: Partial<NewModelImportResult> = {}) => () => HttpResponse.json({ data: { ...RESULT, ...over } });
const created = () => HttpResponse.json({ data: { ...RESULT, dryRun: false, semanticModel: { id: 'm-9', name: 'Ventas', modelVersion: 1 } } }, { status: 201 });

const button = (name: string) => screen.getByRole('button', { name });
const nameField = () => screen.getByRole('textbox', { name: /Name of the model/ });

describe('NewModelFromFileDialog (#958)', () => {
  let requests: any[];
  beforeEach(() => {
    requests = [];
    server.use(
      http.get('*/api/catalog/connections', () => HttpResponse.json({ data: CONNECTIONS })),
      http.get('*/api/catalog/connections/:id/tree', ({ params }) => {
        const saved = CONNECTIONS.find((c) => c.id === params.id)?.databaseName;
        return HttpResponse.json({ data: { databases: DATABASES[params.id as string].map((name) => ({ name, ...(name === saved ? { default: true } : {}) })), listing: { status: 'complete' } } });
      }),
    );
  });

  /** Each request gets the next answer; the last one repeats. */
  const serve = (...answers: (() => Response)[]) =>
    server.use(
      http.post('*/api/semantic-models/import', async ({ request }) => {
        requests.push(await request.json());
        return answers[Math.min(requests.length, answers.length) - 1]();
      }),
    );
  const setup = () => {
    const props = { onClose: vi.fn(), onCreated: vi.fn() };
    render(<NewModelFromFileDialog {...props} />);
    return { user: userEvent.setup(), ...props };
  };
  const paste = async (user: ReturnType<typeof userEvent.setup>, text = DOC) => {
    await user.click(button('Paste text'));
    fireEvent.change(screen.getByRole('textbox', { name: 'Ossie document text' }), { target: { value: text } });
  };
  const choose = async (user: ReturnType<typeof userEvent.setup>, field: string, option: RegExp | string) => {
    await user.click(await screen.findByRole('combobox', { name: field }));
    await user.click(await screen.findByRole('option', { name: option }));
  };

  it('starts with the name in the document, and keeps a name the person wrote', async () => {
    const { user } = setup();
    expect(button('Dry run')).toBeDisabled();
    await paste(user);
    expect(nameField()).toHaveValue('Ventas');
    expect(button('Dry run')).toBeEnabled();
    expect(button('Create model')).toBeDisabled();
    await user.clear(nameField());
    await user.type(nameField(), 'Ventas de Lucía');
    fireEvent.change(screen.getByRole('textbox', { name: 'Ossie document text' }), { target: { value: DOC.replace('Ventas', 'Otra') } });
    expect(nameField()).toHaveValue('Ventas de Lucía');
  });

  it('takes the name of the file when the document has none, and its format', async () => {
    const { user } = setup();
    await user.upload(screen.getByLabelText('Ossie document file'), new File(['{"semantic_model": []}'], 'inventario.json', { type: 'application/json' }));
    await waitFor(() => expect(nameField()).toHaveValue('inventario'));
    expect(screen.getByRole('radio', { name: 'JSON' })).toBeChecked();

    serve(accept());
    await user.click(button('Dry run'));
    await waitFor(() => expect(requests).toHaveLength(1));
    expect(requests[0]).toMatchObject({ name: 'inventario', format: 'json', fileName: 'inventario.json', dryRun: true });
  });

  it('shows a valid dry run, then creates the model with the same input', async () => {
    serve(accept(), created);
    const { user, onCreated } = setup();
    await paste(user);
    await user.click(button('Dry run'));
    const preview = await screen.findByTestId('new-model-preview');
    expect(preview).toHaveTextContent('Dry run · nothing is saved yet');
    expect(preview).toHaveTextContent('The model will have 3 datasets, 14 fields, 1 relationship and 2 metrics.');
    const perConnection = within(preview).getByRole('region', { name: 'Datasets per connection' });
    expect(within(perConnection).getAllByRole('listitem').map((li) => li.textContent)).toEqual(['Almacén Norte · analitica: 2 datasets', 'Operaciones · the databases of the document: 1 dataset']);
    expect(preview).toHaveTextContent('dwh_ventas in the document becomes analitica in 2 datasets');
    expect(preview).toHaveTextContent('All 3 dataset sources found on the connections.');

    await user.click(button('Create model'));
    await waitFor(() => expect(onCreated).toHaveBeenCalledWith(expect.objectContaining({ id: 'm-9' })));
    const input = { name: 'Ventas', document: DOC, format: 'yaml' };
    expect(requests).toEqual([{ ...input, dryRun: true }, { ...input, dryRun: false }]);
  });

  it('asks for the connection and database of each source, with what is likely chosen', async () => {
    serve(
      unmapped(
        [
          { name: 'dwh_ventas', databases: ['dwh_ventas'], datasets: ['pedidos', 'clientes'] },
          { name: 'operaciones', databases: ['ERP'], datasets: ['compras'] },
          { name: 'gl', databases: ['gl'], datasets: ['asientos'] },
          { name: 'central', databases: ['norte', 'sur'], datasets: ['tiendas', 'cajas'] },
        ],
        ['metas'],
      ),
      accept(),
    );
    const { user } = setup();
    await paste(user);
    await user.click(button('Dry run'));
    const step = await screen.findByRole('region', { name: 'Which connection is each source?' });

    // By the name of the connection, and by its saved database; the database as the connection writes it
    expect(await within(step).findByRole('combobox', { name: 'Connection for operaciones' })).toHaveTextContent('Operaciones');
    expect(await within(step).findByRole('combobox', { name: 'Database for operaciones' })).toHaveTextContent('erp');
    expect(within(step).getByRole('combobox', { name: 'Connection for gl' })).toHaveTextContent('Finanzas');
    expect(button('Dry run')).toBeDisabled();

    await user.click(within(step).getByRole('combobox', { name: 'Connection for dwh_ventas' }));
    expect(screen.queryByRole('option', { name: /Lakehouse/ })).not.toBeInTheDocument();
    await user.click(screen.getByRole('option', { name: /Almacén Norte/ }));

    // The other sources without an answer get the same connection; those with one keep it
    expect(within(step).getByRole('combobox', { name: 'Connection for central' })).toHaveTextContent('Almacén Norte');
    expect(within(step).getByRole('combobox', { name: 'Connection for datasets without a source' })).toHaveTextContent('Almacén Norte');
    expect(within(step).getByRole('combobox', { name: 'Connection for operaciones' })).toHaveTextContent('Operaciones');
    // Not on the connection: its saved one, and the change is said
    expect(await within(step).findByRole('combobox', { name: 'Database for dwh_ventas' })).toHaveTextContent('analitica');
    expect(step).toHaveTextContent('The document says dwh_ventas. The model will use analitica in its place.');
    // Several databases: nothing to choose
    expect(within(step).queryByRole('combobox', { name: 'Database for central' })).not.toBeInTheDocument();
    expect(step).toHaveTextContent('It keeps its databases.');

    await choose(user, 'Database for dwh_ventas', 'pruebas');
    await waitFor(() => expect(button('Dry run')).toBeEnabled());
    await user.click(button('Dry run'));
    await screen.findByTestId('new-model-preview');
    expect(requests[1]).toEqual({
      name: 'Ventas', document: DOC, format: 'yaml', dryRun: true,
      sourceMap: {
        dwh_ventas: { connectionId: 'w-1', database: 'pruebas' },
        operaciones: { connectionId: 'w-2', database: 'erp' },
        gl: { connectionId: 'w-3', database: 'gl' },
        central: { connectionId: 'w-1', database: null },
      },
      // No database in the document: the one of the other source on this connection, not its saved one
      defaultSource: { connectionId: 'w-1', database: 'pruebas' },
    });

    // Another answer needs another dry run
    await choose(user, 'Connection for central', /Finanzas/);
    expect(screen.queryByTestId('new-model-preview')).not.toBeInTheDocument();
    expect(button('Create model')).toBeDisabled();
    // Another document has other sources
    fireEvent.change(screen.getByRole('textbox', { name: 'Ossie document text' }), { target: { value: `${DOC}\n` } });
    expect(screen.queryByRole('region', { name: 'Which connection is each source?' })).not.toBeInTheDocument();
  });

  it('sends a source that only queries name to the same place as the other source of its connection', async () => {
    serve(
      unmapped([
        { name: 'ventas_norte', databases: ['ventas_norte'], datasets: ['pedidos'] },
        { name: 'almacen-norte', databases: [], datasets: ['pedidos_por_mes'] },
      ]),
      accept(),
    );
    const { user } = setup();
    await paste(user);
    await user.click(button('Dry run'));
    // Known by the name of its connection, set to its saved database while it is alone there
    expect(await screen.findByRole('combobox', { name: 'Database for almacen-norte' })).toHaveTextContent('analitica');
    await choose(user, 'Connection for ventas_norte', /Almacén Norte/);
    await choose(user, 'Database for ventas_norte', 'pruebas');
    expect(screen.getByRole('combobox', { name: 'Database for almacen-norte' })).toHaveTextContent('pruebas');
    await user.click(button('Dry run'));
    await screen.findByTestId('new-model-preview');
    const place = { connectionId: 'w-1', database: 'pruebas' };
    expect(requests[1].sourceMap).toEqual({ ventas_norte: place, 'almacen-norte': place });
  });

  it('keeps the databases with it when the other source of its connection keeps them, and asks when there are two', async () => {
    serve(
      unmapped([
        { name: 'central', databases: ['norte', 'sur'], datasets: ['tiendas'] },
        { name: 'almacen-norte', databases: [], datasets: ['resumen'] },
        { name: 'erp', databases: ['erp'], datasets: ['compras'] },
        { name: 'crm', databases: ['crm'], datasets: ['clientes'] },
        { name: 'operaciones', databases: [], datasets: ['actividad'] },
      ]),
      accept(),
    );
    const { user } = setup();
    await paste(user);
    await user.click(button('Dry run'));
    await choose(user, 'Connection for central', /Almacén Norte/);
    await choose(user, 'Connection for erp', /Operaciones/);
    await choose(user, 'Connection for crm', /Operaciones/);
    expect(await screen.findByRole('combobox', { name: 'Database for crm' })).toHaveTextContent('crm');
    expect(screen.queryByRole('combobox', { name: 'Database for almacen-norte' })).not.toBeInTheDocument();
    expect(button('Dry run')).toBeDisabled();
    await choose(user, 'Database for operaciones', 'crm');
    await user.click(button('Dry run'));
    await screen.findByTestId('new-model-preview');
    expect(requests[1].sourceMap).toMatchObject({
      central: { connectionId: 'w-1', database: null },
      'almacen-norte': { connectionId: 'w-1', database: null },
      operaciones: { connectionId: 'w-2', database: 'crm' },
    });
  });

  it('lets a source keep its databases when one was given for several', async () => {
    serve(unmapped([{ name: 'gl', databases: ['gl'], datasets: ['asientos'] }]), refuse(422, 'SOURCE_SEVERAL_DATABASES', { name: 'gl', databases: ['gl', 'gl_2024'] }), accept());
    const { user } = setup();
    await paste(user);
    await user.click(button('Dry run'));
    await screen.findByRole('combobox', { name: 'Database for gl' });
    await user.click(button('Dry run'));
    expect(await screen.findByText(/gl covers 2 databases \(gl, gl_2024\)/)).toBeInTheDocument();
    expect(screen.queryByRole('combobox', { name: 'Database for gl' })).not.toBeInTheDocument();
    await user.click(button('Dry run'));
    await screen.findByTestId('new-model-preview');
    expect(requests[2].sourceMap).toEqual({ gl: { connectionId: 'w-3', database: null } });
  });

  it('offers to read the databases again when they could not be read', async () => {
    let reads = 0;
    server.use(
      http.get('*/api/catalog/connections/w-1/tree', () => (reads++ === 0 ? HttpResponse.json({ code: 'CATALOG_UNAVAILABLE', message: 'no' }, { status: 422 }) : HttpResponse.json({ data: { databases: [{ name: 'dwh_ventas' }], listing: { status: 'complete' } } }))),
    );
    serve(unmapped([{ name: 'dwh_ventas', databases: ['dwh_ventas'], datasets: ['pedidos'] }]));
    const { user } = setup();
    await paste(user);
    await user.click(button('Dry run'));
    await choose(user, 'Connection for dwh_ventas', /Almacén Norte/);
    await user.click(await screen.findByRole('button', { name: 'Retry' }));
    expect(await screen.findByRole('combobox', { name: 'Database for dwh_ventas' })).toHaveTextContent('dwh_ventas');
    expect(button('Dry run')).toBeEnabled();
  });

  it.each([
    ['the name', async (user: ReturnType<typeof userEvent.setup>) => user.type(nameField(), ' 2')],
    ['the format', async (user: ReturnType<typeof userEvent.setup>) => user.click(screen.getByRole('radio', { name: 'JSON' }))],
    ['the document', async () => fireEvent.change(screen.getByRole('textbox', { name: 'Ossie document text' }), { target: { value: `${DOC}#` } })],
  ])('needs a new dry run after a change of %s', async (_what, change) => {
    serve(accept());
    const { user } = setup();
    await paste(user);
    await user.click(button('Dry run'));
    await screen.findByTestId('new-model-preview');
    expect(button('Create model')).toBeEnabled();
    await change(user);
    expect(screen.queryByTestId('new-model-preview')).not.toBeInTheDocument();
    expect(button('Create model')).toBeDisabled();
  });

  it('says at the name that it is taken', async () => {
    serve(refuse(409, 'SEMANTIC_MODEL_NAME_TAKEN'));
    const { user } = setup();
    await paste(user);
    await user.click(button('Dry run'));
    await waitFor(() => expect(nameField()).toBeInvalid());
    expect(nameField()).toHaveAccessibleDescription('A semantic model already has this name. Choose another one.');
    expect(nameField()).toHaveFocus();
    expect(button('Dry run')).toBeDisabled();
    await user.type(nameField(), ' 2');
    expect(nameField()).toBeValid();
    expect(button('Dry run')).toBeEnabled();
  });

  it('lists the problems of an invalid document with where they are', async () => {
    serve(accept({ valid: false, counts: null, problems: [{ source: 'knecta', severity: 'error', pointer: '/semantic_model/0/datasets/0/source', message: 'The source names no table', element: { kind: 'dataset', key: 'pedidos' } }] }));
    const { user } = setup();
    await paste(user);
    await user.click(button('Dry run'));
    const problems = await screen.findByRole('list', { name: 'Import problems' });
    expect(problems).toHaveTextContent('/semantic_model/0/datasets/0/source');
    expect(problems).toHaveTextContent('line 5');
    // There is no model to jump to
    expect(within(problems).queryByRole('link')).not.toBeInTheDocument();
    expect(button('Create model')).toBeDisabled();
  });

  it('shows the problems of a file that cannot be read (422)', async () => {
    serve(refuse(422, 'IMPORT_UNREADABLE', { problems: [{ source: 'parse', severity: 'error', pointer: '', message: 'bad indentation', line: 3, column: 2 }] }));
    const { user } = setup();
    await paste(user);
    await user.click(button('Dry run'));
    expect(await screen.findByText('Refused: IMPORT_UNREADABLE')).toBeInTheDocument();
    expect(screen.getByRole('list', { name: 'Import problems' })).toHaveTextContent('line 3, column 2');
  });

  it.each([
    ['no connection to Knecta', () => HttpResponse.error()],
    ['a server error', refuse(500, 'INTERNAL')],
  ])('keeps the input and the dry run after %s', async (_what, failure) => {
    serve(accept(), failure as () => Response, created);
    const { user, onCreated } = setup();
    await paste(user);
    await user.click(button('Dry run'));
    await screen.findByTestId('new-model-preview');
    await user.click(button('Create model'));
    await waitFor(() => expect(requests).toHaveLength(2));
    await waitFor(() => expect(button('Create model')).toBeEnabled());
    expect(nameField()).toHaveValue('Ventas');
    expect(screen.getByRole('textbox', { name: 'Ossie document text' })).toHaveValue(DOC);
    expect(onCreated).not.toHaveBeenCalled();
    await user.click(button('Create model'));
    await waitFor(() => expect(onCreated).toHaveBeenCalled());
  });

  it('names a connection that was never tested', async () => {
    serve(refuse(422, 'SOURCE_NOT_DISCOVERABLE', { connectionId: 'w-2', reason: 'not_tested' }));
    const { user } = setup();
    await paste(user);
    await user.click(button('Dry run'));
    expect(await screen.findByText(/^Operaciones was never tested successfully/)).toBeInTheDocument();
  });

  it('is full screen on a phone', () => {
    const restore = mockViewportWidth(390);
    setup();
    expect(screen.getByRole('dialog')).toHaveClass('MuiDialog-paperFullScreen');
    restore();
  });
});
