/**
 * Component check of the choice of context for a call (SCE.5, #1339; spec
 * section 3.6, "Worked example"): which sections reach which call and the
 * arithmetic of the budget, over the code of a run. No database, no warehouse,
 * no model.
 */
import { NO_PROGRESS } from '../../src/semantic-models/agent/run-progress';
import { DEFAULT_GENERATION_SETTINGS } from '../../src/semantic-models/agent/graph';
import { createReadContextNode } from '../../src/semantic-models/agent/nodes/read-context';
import { contextText, type CallContext } from '../../src/semantic-models/context/context-block';
import { RunContextCheckService } from '../../src/semantic-models/context/run-context-check.service';
import { SchemaTablesService } from '../../src/semantic-models/context/schema-tables.service';
import { selectionVocabulary } from '../../src/semantic-models/context/sections/section-vocabulary';
import { readPhaseWindows } from '../../src/semantic-models/context/phase-windows';
import { printTable } from './print-table';

jest.mock('../../src/semantic-models/context/phase-windows', () => ({ readPhaseWindows: jest.fn() }));

const CONNECTION = '6f1c0000-0000-4000-8000-000000000001';
const PHASES = ['describe', 'relationships', 'domains', 'metrics', 'verifier', 'repair'];
const windowsOf = (windowTokens: number) => Object.fromEntries(PHASES.map((phase) => [phase, { phase, model: 'm', windowTokens }]));

const file = (id: string, text: string, title = `${id}.md`) => ({ id, kind: 'file' as const, title, text });
const notes = (text: string) => ({ id: 'n', kind: 'text' as const, title: '', text });

function state(tables: string[]) {
  return {
    tables: tables.map((table) => ({ sourceKey: 'shop', database: 'shopdb', schema: 'public', table })),
    sources: [{ key: 'shop', connectionId: CONNECTION, databaseName: 'shopdb', dbType: 'postgresql' }],
    selectedTables: tables,
    instructions: 'the joined text',
  } as any;
}

async function readContext(parts: object[], tables: string[], windowTokens: number, schemaTables?: SchemaTablesService) {
  const node = createReadContextNode(
    NO_PROGRESS,
    'run',
    { ...DEFAULT_GENERATION_SETTINGS, windows: windowsOf(windowTokens) },
    { parts: { sourcesOfRun: async () => parts as any }, schemaTables },
  );
  return (await node(state(tables))).context!;
}

const tokensOf = (context: unknown) => Math.ceil(contextText(context as CallContext).length / 4);
const found = (text: string, mark: RegExp) => new Set(text.match(mark) ?? []).size;

describe('the worked example of the spec: a window of 200,000 tokens', () => {
  /** A section of exactly `chars` characters under `heading`. */
  const section = (heading: string, mark: string, chars: number) => {
    const head = `## ${heading}\n\n${mark} `;
    return `${head}${'z'.repeat(chars - 2 - head.length)}\n\n`;
  };
  // 1,000 tokens typed, 14,000 about no table, 60 sections of 1,500 about orders and 4 about stores
  const typed = 'n'.repeat(4_000);
  const general = section('How we work', 'GENERAL', 56_000);
  const dictionary =
    Array.from({ length: 60 }, (_, i) => section(`Table orders part ${i}`, `MARK_orders_${i}`, 6_000)).join('') +
    Array.from({ length: 4 }, (_, i) => section(`Table stores part ${i}`, `MARK_stores_${i}`, 6_000)).join('');

  it('sends 43 of the 60 sections of ORDERS and holds 17 back; STORES gets all of its 4', async () => {
    const context = await readContext([notes(typed), file('g', general), file('d', dictionary)], ['orders', 'stores'], 200_000);
    const call = (table: string) => context.contextFor({ step: 'describe_datasets', phase: 'describe', tables: [{ sourceKey: 'shop', schema: 'public', table }] }) as CallContext;
    const orders = call('orders');
    const stores = call('stores');
    (orders.onCall as () => void)();

    expect(orders.prefix).toBe(stores.prefix);
    const rows = [
      ['ORDERS', 60, found(orders.targeted, /MARK_orders_\d+/g), tokensOf(orders)],
      ['STORES', 4, found(stores.targeted, /MARK_stores_\d+/g), tokensOf(stores)],
    ];
    printTable('Selected mode: budget 80,000 tokens', ['call', 'sections', 'sent', 'context tokens'], rows as Array<Array<string | number>>);
    expect(rows.map((r) => r.slice(0, 3))).toEqual([['ORDERS', 60, 43], ['STORES', 4, 4]]);
    expect(tokensOf(orders)).toBeLessThanOrEqual(80_000);
    // Section 44 would not have fitted
    expect(tokensOf(orders) + 1_500).toBeGreaterThan(80_000);
    expect(tokensOf(stores)).toBeLessThan(22_000);
    expect(context.report().steps).toEqual([{ step: 'describe_datasets', calls: 1, sent: 43, heldBack: 17 }]);
  });

  it('sends a context of 31,000 tokens whole', async () => {
    const context = await readContext([notes(typed), file('s', 'z'.repeat(120_000))], ['orders'], 200_000);
    expect(context.report()).toMatchObject({ mode: 'whole', sections: null, steps: [] });
  });

  it('refuses 1,000 tokens typed and 90,000 about no table with 91000, 80000 and 200000', async () => {
    await expect(readContext([notes(typed), file('g', 'words of the business. '.repeat(20_000).slice(0, 360_000))], ['orders'], 200_000)).rejects.toMatchObject({
      code: 'CONTEXT_EXCEEDS_MODEL_WINDOW',
      details: { generalTokens: 91_000, budgetTokens: 80_000, window: 200_000 },
    });
  });
});

describe('a data dictionary of a whole schema: 300 tables, 5 of them chosen', () => {
  const words = ['orders', 'customers', 'stores', 'products', 'returns', 'suppliers', 'shipments', 'invoices', 'payments', 'regions'];
  const names = Array.from({ length: 300 }, (_, i) => (i < 10 ? words[i] : `${words[i % 10]}_${i}`));
  const chosen = names.slice(0, 5);
  const columns = Array.from({ length: 12 }, (_, i) => i);
  const HOW =
    '# How we work\n\nGENERAL_MARK Revenue is without tax and counts the invoices of suppliers by region; regions follow the calendar that starts in May.\n\n';
  const markdown = (upper: boolean) =>
    HOW +
    names
      .map((n, i) => `## ${upper ? n.toUpperCase() : n}\n\nMARK_${i}_ One row per entry of the business.\n\n${columns.map((c) => `- col${c}: what the business keeps in this place, as text of some length`).join('\n')}\n\n`)
      .join('');
  const csv = 'table,column,meaning\n' + names.flatMap((n, i) => columns.map((c) => `${n},col${c},MARK_${i}_ what the business keeps in this place`)).join('\n');

  const prisma: any = {
    dataConnection: { findMany: async () => [{ id: CONNECTION, name: 'shop', dbType: 'postgresql', databaseName: 'shopdb', updatedAt: new Date(0) }] },
  };
  const listing = (fail?: Error) => ({
    listTables: jest.fn(async () => {
      if (fail) throw fail;
      return { data: names.map((name) => ({ name, schema: 'public', database: 'shopdb', type: 'TABLE' })) };
    }),
    listSchemas: async () => ({ data: [{ name: 'public' }] }),
  });
  const schema = (discovery: ReturnType<typeof listing>) => new SchemaTablesService(prisma, discovery as any);

  it.each([
    ['markdown, names as written', [file('d', markdown(false))]],
    ['markdown, names in capitals', [file('d', markdown(true))]],
    ['one CSV of columns and a note', [file('d', csv, 'd.csv'), file('g', HOW)]],
  ])('%s: a call reads how we work and its own table, and nothing of the 295 others', async (label, files) => {
    const discovery = listing();
    const context = await readContext([notes('NOTES_MARK'), ...files], chosen, 30_000, schema(discovery));
    expect(discovery.listTables).toHaveBeenCalledTimes(1);
    const call = context.contextFor({ step: 'describe_datasets', phase: 'describe', tables: [{ sourceKey: 'shop', schema: 'public', table: 'orders' }] }) as CallContext;
    const report = context.report();
    printTable(`300 tables, 5 chosen: ${label}`, ['mode', 'sections', 'general', 'targeted', 'not in run', 'context tokens'], [
      [report.mode, report.sections!.total, report.sections!.general, report.sections!.targeted, report.notInRun.sections, tokensOf(call)],
    ]);
    expect(call.prefix).toContain('GENERAL_MARK');
    expect(call.prefix).not.toMatch(/MARK_\d/);
    expect(call.targeted).toContain('MARK_0_');
    // No section about a table that was not chosen is sent
    expect(call.targeted).not.toMatch(/MARK_2\d\d_/);
    expect(report.mode).toBe('selected');
    expect(report.sections!.general).toBe(1);
    expect(report.sections!.total).toBe(report.sections!.general + report.sections!.targeted);
    expect(report.notInRun.namesCode).toBeNull();
    expect(report.notInRun.sections).toBeGreaterThanOrEqual(report.sections!.targeted - 10);
    expect(tokensOf(call)).toBeLessThanOrEqual(12_000);
  });

  describe('the check before the run starts', () => {
    const selection = chosen.map((table) => ({ connectionId: CONNECTION, database: 'shopdb', schema: 'public', table }));
    const check = (discovery: ReturnType<typeof listing>, text: string, typedText = 'n') =>
      new RunContextCheckService({} as any, { getSettings: async () => ({}) } as any, schema(discovery)).assertFits({
        context: [notes(typedText), file('d', text)],
        vocabulary: () => selectionVocabulary(selection),
        places: () => selection,
        shape: { tables: 5, includeMetrics: true, isRegeneration: false },
      });
    const prose = 'We count revenue by regions and shipments. '.repeat(20) + '\n\n';

    beforeAll(() => jest.mocked(readPhaseWindows).mockResolvedValue(windowsOf(30_000)));

    it('lets the dictionary pass, and lets the run decide when the schema cannot be listed', async () => {
      await expect(check(listing(), markdown(false))).resolves.toBeUndefined();
      await expect(check(listing(new Error('permission denied')), markdown(false))).resolves.toBeUndefined();
      await expect(check(listing(new Error('boom')), prose.repeat(80))).resolves.toBeUndefined();
    });

    it('refuses general text that is too large', async () => {
      await expect(check(listing(), prose.repeat(80))).rejects.toMatchObject({ code: 'CONTEXT_EXCEEDS_MODEL_WINDOW', details: { budgetTokens: 12_000, window: 30_000 } });
    });

    it('refuses typed text that is too large without listing anything', async () => {
      const discovery = listing();
      await expect(check(discovery, 'short', 'w'.repeat(60_000))).rejects.toMatchObject({ details: { generalTokens: 15_000 } });
      expect(discovery.listTables).not.toHaveBeenCalled();
    });

    it('refuses nothing while the window is not known', async () => {
      jest.mocked(readPhaseWindows).mockResolvedValueOnce({ describe: { phase: 'describe', model: 'own', windowTokens: null } });
      await expect(check(listing(), prose.repeat(80), 'w'.repeat(600_000))).resolves.toBeUndefined();
    });
  });
});
