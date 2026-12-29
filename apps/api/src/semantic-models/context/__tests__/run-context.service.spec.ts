import { partsOfRunRow, RunContextService, type RunContextRow } from '../run-context.service';

const run = (change: Partial<RunContextRow> = {}): RunContextRow => ({ id: 'run-1', semanticModelId: null, plan: null, contextParts: null, instructions: null, ...change });
const PARTS = [
  { kind: 'file', title: 'a.md', text: 'first' },
  { kind: 'sql', title: 'blank.sql', text: '   ' },
  { kind: 'sql', title: 'b.sql', text: 'SELECT 1' },
];

describe('partsOfRunRow (#1347)', () => {
  it('gives each part a UUID that is the same at every read, per run and position', () => {
    const parts = partsOfRunRow(run({ contextParts: PARTS }));

    expect(parts.map((p) => [p.kind, p.title, p.fileName])).toEqual([['file', 'a.md', null], ['sql', 'b.sql', null]]);
    for (const p of parts) expect(p.id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-8[0-9a-f]{3}-a[0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(partsOfRunRow(run({ contextParts: PARTS }))).toEqual(parts);
    expect(partsOfRunRow(run({ id: 'run-2', contextParts: PARTS }))[0].id).not.toBe(parts[0].id);
    // A part keeps its id when the one before it has no text
    expect(parts[1].id).not.toBe(parts[0].id);
    expect(partsOfRunRow(run({ contextParts: [PARTS[0], PARTS[2], PARTS[2]] }))[2].id).toBe(parts[1].id);
  });

  it('reads the one text of a run that stored no parts', () => {
    expect(partsOfRunRow(run({ instructions: 'notes' }))).toEqual([expect.objectContaining({ kind: 'text', title: '', text: 'notes' })]);
    expect(partsOfRunRow(run())).toEqual([]);
  });
});

describe('RunContextService (#1347)', () => {
  const findMany = jest.fn(async () => [{ id: 'part-1', kind: 'sql', title: 'm.sql', text: 'SELECT 2', fileName: 'm.sql' }, { id: 'part-2', kind: 'text', title: '', text: ' ', fileName: null }]);
  const findUnique = jest.fn(async () => null as RunContextRow | null);
  const service = new RunContextService({ semanticModelContextPart: { findMany }, semanticModelRun: { findUnique } } as never);
  const regeneration = (change: object = {}) => ({ kind: 'regeneration', scope: 'datasets', datasets: ['orders'], tables: [], includeMetrics: false, contextMode: 'model', ...change });

  beforeEach(() => jest.clearAllMocks());

  it('reads the run row for a run that makes a model', async () => {
    await expect(service.partsOf(run({ contextParts: PARTS }))).resolves.toEqual(partsOfRunRow(run({ contextParts: PARTS })));
    expect(findMany).not.toHaveBeenCalled();
  });

  it('reads the saved parts of the model for a regeneration, with their ids, never staged ones', async () => {
    const parts = await service.partsOf(run({ semanticModelId: 'model-1', plan: regeneration() as never, instructions: 'one-off' }));

    expect(parts).toEqual([{ id: 'part-1', kind: 'sql', title: 'm.sql', text: 'SELECT 2', fileName: 'm.sql' }]);
    expect(findMany).toHaveBeenCalledWith(expect.objectContaining({ where: { semanticModelId: 'model-1', stagedAt: null }, orderBy: { position: 'asc' } }));
  });

  it('reads the text a regeneration was given in place of the context', async () => {
    const parts = await service.partsOf(run({ semanticModelId: 'model-1', plan: regeneration({ contextMode: 'override' }) as never, instructions: 'instead' }));

    expect(parts.map((p) => p.text)).toEqual(['instead']);
    expect(findMany).not.toHaveBeenCalled();
  });

  it('has none for a run that is gone', async () => {
    await expect(service.partsOfRun('nope')).resolves.toEqual([]);
  });
});
