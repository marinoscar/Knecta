
// OD.8: the Ontology Doctor's links open a dialog; nothing runs until it is confirmed.
describe('SemanticModelDetailPage with a regeneration link', () => {
  beforeEach(() => {
    mockCanWrite = true;
    mockCanGenerate = true;
    mockParams = { id: 'model-1' };
    server.use(
      http.get('*/api/semantic-models/:id', ({ params }) =>
        HttpResponse.json({
          data: {
            id: params.id, name: 'Test Semantic Model', description: null, connectionId: 'conn-1', databaseName: 'testdb', status: 'ready',
            model: { tables: [] }, modelVersion: 1, tableCount: 1, fieldCount: 1, relationshipCount: 0, metricCount: 0,
            createdByUserId: 'u', createdAt: '2026-12-12T00:00:00.000Z', updatedAt: '2026-12-12T00:00:00.000Z', hasGenerationContext: false,
          },
        }),
      ),
    );
  });

  const open = (search: string) =>
    render(
      <ConfirmProvider>
        <SemanticModelDetailPage />
      </ConfirmProvider>,
      { wrapperOptions: { route: `/semantic-models/model-1${search}` } },
    );

  it('?regenerate= opens the regenerate dialog for the datasets', async () => {
    open('?regenerate=orders');
    expect(await screen.findByRole('dialog', { name: 'Regenerate orders' })).toBeInTheDocument();
  });

  it('?changes=1 opens Schema changes', async () => {
    open('?changes=1');
    expect(await screen.findByRole('dialog', { name: /schema changes/i })).toBeInTheDocument();
  });

  it('says why nothing opens without semantic_models:generate', async () => {
    mockCanGenerate = false;
    open('?regenerate=orders');
    expect(await screen.findByText(/needs someone who may generate semantic models/)).toBeInTheDocument();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });
});
