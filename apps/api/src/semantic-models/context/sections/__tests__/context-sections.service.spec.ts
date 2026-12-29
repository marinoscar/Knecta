/**
 * SCE.4 (#1338): when the sections of a part are made and matched again, over
 * the in-memory Prisma: after a write, for older parts on the first read, and
 * after the datasets of the model change. The vocabulary is the model's own.
 */
import { Logger } from '@nestjs/common';
import { createFakePrisma } from '../../../elements/__tests__/fake-prisma';
import { GenerationContextService } from '../../generation-context.service';
import { ContextSectionsService } from '../context-sections.service';

const MODEL_ID = '123e4567-e89b-12d3-a456-4266141740bb';
const USER = '11111111-1111-4111-8111-111111111111';

const dataset = (name: string) => ({ name, source: `tienda.sales.${name}`, fields: [] });
const document = (...names: string[]) => ({ version: '0.1.1', semantic_model: [{ name: 'tienda', datasets: names.map(dataset) }] });
const DATASETS = ['pedidos_web', 'clientes_web', 'tiendas_web', 'productos', 'envios_web'];

const FILE = '## Pedidos\n\nCada fila de pedidos_web es un pedido zzSecreto.\n\n## Calendario\n\nEl año empieza en julio.\n';

function setup() {
  const store: any = createFakePrisma();
  store.user = { findMany: jest.fn(async () => []) };
  store.semanticModel.rows.push({ id: MODEL_ID, name: 'tienda', connectionId: 'conn', databaseName: 'tienda', model: document(...DATASETS), modelVersion: 1 });
  store.sources.push({ id: 's1', semanticModelId: MODEL_ID, key: 'tienda', connectionId: 'conn', databaseName: 'tienda', position: 0, connection: { name: 'Tienda', dbType: 'postgresql' } });
  const context = new GenerationContextService(store);
  const sections = new ContextSectionsService(store);
  const model = () => store.semanticModel.rows[0];
  const put = (parts: object[]) => context.put(MODEL_ID, { parts: parts as any }, model().modelVersion, USER);
  const stored = () => [...store.contextSections].sort((a, b) => a.position - b.position);
  const targeted = () => stored().map((s) => s.targets.map((t: any) => t.table));
  const file = { kind: 'file', title: 'manual.md', text: FILE };
  return { store, context, sections, model, put, stored, targeted, file };
}

describe('ContextSectionsService', () => {
  const logged: unknown[] = [];
  beforeAll(() => {
    for (const level of ['log', 'warn', 'error', 'debug', 'verbose'] as const) jest.spyOn(Logger.prototype, level).mockImplementation((...args: unknown[]) => void logged.push(args));
  });
  afterAll(() => jest.restoreAllMocks());

  it('splits what a write stores, a typed note into one general section, and counts them in the context', async () => {
    const { put, file, stored, store } = setup();

    const view = await put([{ kind: 'text', title: 'Notes', text: 'Sobre pedidos_web.\n\n## Más\n\nOtra.' }, file]);

    expect(view.parts.map((p) => p.sections)).toEqual([
      { total: 1, general: 1, targeted: 0 },
      { total: 2, general: 1, targeted: 1 },
    ]);
    const rows = stored().filter((s) => s.partId === view.parts[1].id);
    expect(rows.map((s) => [s.position, s.heading, s.scope, s.matchedAtModelVersion, s.chars === s.text.length])).toEqual([
      [0, 'Pedidos', 'targeted', 2, true],
      [1, 'Calendario', 'general', 2, true],
    ]);
    expect(rows.map((s) => s.text).join('')).toBe(FILE);
    expect(rows[0].contentHash).toMatch(/^[0-9a-f]{64}$/);
    // No section text, heading or table name in the audit
    expect(JSON.stringify(store.audits)).not.toMatch(/zzSecreto|Calendario|pedidos_web/);
  });

  it('splits an older part on the first read, and no part twice', async () => {
    const { context, store, stored, file } = setup();
    store.contextParts.push({ id: 'old', semanticModelId: MODEL_ID, position: 0, stagedAt: null, sectionsSplitterVersion: null, addedById: null, addedAt: new Date(), fileName: null, readStatus: null, pageStarts: null, ...file });

    expect((await context.get(MODEL_ID)).parts[0].sections).toEqual({ total: 2, general: 1, targeted: 1 });
    const ids = stored().map((s) => s.id);
    await context.get(MODEL_ID);
    expect(stored().map((s) => s.id)).toEqual(ids);
  });

  it('makes the sections again when the text of a part changes, and keeps them when another part does', async () => {
    const { put, file, stored, targeted } = setup();
    const [first] = (await put([file])).parts;
    const ids = stored().map((s) => s.id);

    await put([{ id: first.id }, { kind: 'text', title: 'Notes', text: 'nota' }]);
    expect(stored().filter((s) => s.partId === first.id).map((s) => s.id)).toEqual(ids);

    const view = await put([{ id: first.id, kind: 'file', title: 'manual.md', text: 'Solo envios_web.' }]);
    expect(view.parts[0].sections).toEqual({ total: 1, general: 0, targeted: 1 });
    expect(targeted()).toContainEqual(['envios_web']);
    expect(stored().some((s) => ids.includes(s.id))).toBe(false);
  });

  it.each([
    ['renamed', document('ordenes', ...DATASETS.slice(1))],
    ['removed', document(...DATASETS.slice(1))],
  ])('matches again on the next read after a dataset is %s, without touching the text', async (_how, changed) => {
    const { context, put, file, model, stored, targeted } = setup();
    await put([file]);
    expect(targeted()).toEqual([['pedidos_web'], []]);
    const ids = stored().map((s) => s.id);
    model().model = changed;
    model().modelVersion += 1;

    expect((await context.get(MODEL_ID)).parts[0].sections).toEqual({ total: 2, general: 2, targeted: 0 });
    expect(targeted()).toEqual([[], []]);
    expect(stored().map((s) => [s.id, s.matchedAtModelVersion])).toEqual(ids.map((id) => [id, model().modelVersion]));
  });

  it('matches nothing again while the model is the same', async () => {
    const { context, put, file, store } = setup();
    await put([file]);
    const writes = store.$executeRaw.mock.calls.length;
    await context.get(MODEL_ID);
    expect(store.$executeRaw.mock.calls).toHaveLength(writes);
  });

  it('does nothing for a part that is gone', async () => {
    const { sections, store } = setup();
    await sections.rewrite(store, { id: 'gone', kind: 'file', title: 'a.md', text: 'x', pageStarts: null });
    await sections.splitPart('gone');
    expect(store.contextSections).toEqual([]);
  });

  it('logs no section text, heading or table name', () => {
    expect(JSON.stringify(logged)).not.toMatch(/zzSecreto|Calendario|pedidos_web/);
  });
});
