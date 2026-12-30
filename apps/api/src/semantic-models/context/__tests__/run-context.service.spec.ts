import { givenCall, givenSections } from '../given-context';
import { withProvenance } from '../../elements/provenance';
import { purchases, SHOP_SOURCES } from '../../evidence/__tests__/usage-fixtures';
import { RunContextService, type RunContextRow } from '../run-context.service';

const run = (change: Partial<RunContextRow> = {}): RunContextRow => ({ id: 'run-1', semanticModelId: null, plan: null, contextParts: null, instructions: null, ...change });
const PARTS = [
  { kind: 'file', title: 'a.md', text: 'first' },
  { kind: 'sql', title: 'blank.sql', text: '   ' },
  { kind: 'sql', title: 'b.sql', text: 'SELECT 1' },
];

/** The rows of the parts, by their owner. */
let rows: { runId?: string; semanticModelId?: string; id: string; kind: string; isSql: boolean; title: string; text: string; fileName: string | null }[] = [];
const findMany = jest.fn(async ({ where }: any) => rows.filter((r) => (where.runId ? r.runId === where.runId : r.semanticModelId === where.semanticModelId)));
const findUnique = jest.fn(async () => null as RunContextRow | null);
const service = new RunContextService({ semanticModelContextPart: { findMany }, semanticModelRun: { findUnique } } as never);

beforeEach(() => {
  rows = [];
  jest.clearAllMocks();
});

describe('the context of a run that makes a model', () => {
  it('reads the rows of the run with their ids, without those that have no text', async () => {
    rows = [
      { runId: 'run-1', id: 'part-1', kind: 'file', isSql: true, title: 'm.sql', text: 'SELECT 2', fileName: 'm.sql' },
      { runId: 'run-1', id: 'part-2', kind: 'file', isSql: false, title: 'scan.pdf', text: '', fileName: 'scan.pdf' },
      { runId: 'run-2', id: 'part-3', kind: 'text', isSql: false, title: '', text: 'of another run', fileName: null },
    ];
    await expect(service.partsOf(run({ instructions: 'joined' }))).resolves.toEqual([{ id: 'part-1', kind: 'sql', title: 'm.sql', text: 'SELECT 2', fileName: 'm.sql' }]);
    expect((await service.storedPartsOf(run()))?.map((p) => p.id)).toEqual(['part-1', 'part-2']);
  });

  it('gives each part of an older run a UUID that is the same at every read, per run and position', async () => {
    const parts = await service.partsOf(run({ contextParts: PARTS }));

    expect(parts.map((p) => [p.kind, p.title, p.fileName])).toEqual([['file', 'a.md', null], ['sql', 'b.sql', null]]);
    for (const p of parts) expect(p.id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-8[0-9a-f]{3}-a[0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(await service.partsOf(run({ contextParts: PARTS }))).toEqual(parts);
    expect((await service.partsOf(run({ id: 'run-2', contextParts: PARTS })))[0].id).not.toBe(parts[0].id);
    expect(parts[1].id).not.toBe(parts[0].id);
    // A part keeps its id when the one before it has no text
    expect((await service.partsOf(run({ contextParts: [PARTS[0], PARTS[2], PARTS[2]] })))[2].id).toBe(parts[1].id);
  });

  it('reads the one text of a run that stored no parts', async () => {
    await expect(service.partsOf(run({ instructions: 'notes' }))).resolves.toEqual([expect.objectContaining({ kind: 'text', title: '', text: 'notes' })]);
    await expect(service.partsOf(run())).resolves.toEqual([]);
  });

  it('has none for a run that is gone', async () => {
    await expect(service.partsOfRun('nope')).resolves.toEqual([]);
  });
});

describe('the context of a regeneration', () => {
  const regeneration = (instructions: string, contextMode = 'model') =>
    run({
      semanticModelId: 'model-1',
      plan: { kind: 'regeneration', scope: 'datasets', datasets: ['orders'], tables: [], includeMetrics: false, contextMode } as never,
      instructions,
    });
  const ids = async (row: RunContextRow) => (await service.partsOf(row)).map((p) => [p.id, p.text]);

  beforeEach(() => {
    rows = [
      { semanticModelId: 'model-1', id: 'part-1', kind: 'file', isSql: true, title: 'm.sql', text: 'SELECT 2', fileName: 'm.sql' },
      { semanticModelId: 'model-1', id: 'part-2', kind: 'text', isSql: false, title: '', text: ' ', fileName: null },
    ];
  });

  it('is the saved parts of the model with their ids, never staged ones', async () => {
    await expect(service.partsOf(regeneration('### File: m.sql\nSELECT 2'))).resolves.toEqual([{ id: 'part-1', kind: 'sql', title: 'm.sql', text: 'SELECT 2', fileName: 'm.sql' }]);
    expect(findMany).toHaveBeenCalledWith(expect.objectContaining({ where: { semanticModelId: 'model-1' }, orderBy: { position: 'asc' } }));
  });

  it('ends with the instructions of the run', async () => {
    expect(await ids(regeneration('### File: m.sql\nSELECT 2\n\nonly this time'))).toEqual([['part-1', 'SELECT 2'], [expect.any(String), 'only this time']]);
  });

  it.each(['### File: m.sql\nSELECT 1', '### File: m.sql\nSELECT 22'])('is the saved parts as they are now when the context changed since (%j)', async (instructions) => {
    expect(await ids(regeneration(instructions))).toEqual([['part-1', 'SELECT 2']]);
  });

  it('is the text it was given in place of the context', async () => {
    expect(await ids(regeneration('instead', 'override'))).toEqual([[expect.any(String), 'instead']]);
    expect(findMany).not.toHaveBeenCalled();
  });
});

describe('what the provenance of an element names of the context of a run (#1348)', () => {
  const ORDERS = { sourceKey: 'shop', database: 'shopdb', schema: 'sales', table: 'orders' };
  const NOTE = 'orders has one row per order';
  const saved = { semanticModelId: 'model-1', id: 'part-1', kind: 'text', isSql: false, title: '', text: NOTE, fileName: null };
  const regeneration = (instructions: string, more: Record<string, unknown>) =>
    run({ semanticModelId: 'model-1', plan: { kind: 'regeneration', scope: 'datasets', datasets: ['purchases'], tables: [], includeMetrics: false, ...more } as never, instructions });

  /** The entries of the dataset, when its describe calls were given the whole context. */
  const provenanceOf = async (row: RunContextRow, repeat = 1) => {
    const parts = await service.partsOf(row);
    const contextGiven = await givenSections(Array.from({ length: repeat }, () => parts).flat(), [{ ...ORDERS, columns: [] }]);
    const calls = [givenCall({ contextGiven }, 'describe_datasets', [ORDERS], null)];
    const document = { semantic_model: [{ name: 'shop', datasets: [purchases()] }] };
    const [element] = withProvenance([{ kind: 'dataset', key: 'purchases', origin: 'generated', evidence: {} }], document, { usage: [], calls, sources: SHOP_SOURCES, tableProfiles: [] });
    return element.provenance;
  };

  it('is a note without an id for the instructions of a regeneration, beside the saved parts', async () => {
    rows = [saved];
    const row = regeneration(`${NOTE}\n\norders are never deleted`, { instructionsFrom: NOTE.length + 2 });
    expect(await provenanceOf(row)).toEqual([{ kind: 'note', partId: 'part-1' }, { kind: 'note' }]);
    // From before the start of the instructions was recorded
    expect(await provenanceOf(regeneration(row.instructions!, {}))).toEqual([{ kind: 'note', partId: 'part-1' }, { kind: 'note' }]);
  });

  it('is one note without an id for a context given for that run only', async () => {
    rows = [saved];
    const row = regeneration('orders of the web shop', { contextMode: 'override' });
    expect(await provenanceOf(row)).toEqual([{ kind: 'note' }]);
    expect(await provenanceOf(row, 2)).toEqual([{ kind: 'note' }]);
  });

  it('is the same when that context was saved as well, with an id that the run does not know', async () => {
    rows = [{ ...saved, text: 'orders of the web shop' }];
    expect(await provenanceOf(regeneration('orders of the web shop\n\norders are never deleted', { contextMode: 'override' }))).toEqual([{ kind: 'note' }]);
  });

  it('names the parts of a run that makes a model, which the model is saved with', async () => {
    rows = [{ ...saved, semanticModelId: undefined, runId: 'run-1' }];
    expect(await provenanceOf(run())).toEqual([{ kind: 'note', partId: 'part-1' }]);
    // An older run has no rows: its parts are stored with the ids it reads them by
    rows = [];
    const older = run({ contextParts: [{ kind: 'text', title: '', text: NOTE }] });
    const [{ id }] = await service.partsOf(older);
    expect(await provenanceOf(older)).toEqual([{ kind: 'note', partId: id }]);
  });
});
