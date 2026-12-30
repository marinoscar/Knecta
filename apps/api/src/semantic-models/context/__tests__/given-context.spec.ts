/** What a call of a large context is recorded to have been given (#1348): the sections its prompt holds, by the ids they are stored with. */
import { contextBlock } from '../context-block';
import { contextContent, matchedSections, phasePlans, type ContextSource } from '../context-content';
import { givenCall, givenSections } from '../given-context';
import { RunCallContext } from '../run-call-context';
import { ContextSectionsService } from '../sections/context-sections.service';
import { selectionVocabulary } from '../sections/section-vocabulary';

const TABLES = ['orders', 'returns', 'carriers', 'depots'].map((table) => ({ sourceKey: 'shop', database: 'shopdb', schema: 'sales', table }));
const PARTS: (ContextSource & { fileName: null })[] = [
  { id: 'note', kind: 'text', title: '', text: 'Amounts are in colones.', fileName: null },
  {
    id: 'manual',
    kind: 'file',
    title: 'manual.md',
    fileName: null,
    // The first names three of the four tables: general, and still about each of them
    text: ['# All\nsales.orders, sales.returns and sales.carriers are loaded at night.', '# Orders\norders.status is open or closed.', '# Returns\nThe returns table has one row per line.'].join('\n\n'),
  },
];

async function largeContext(callShare: number) {
  const content = contextContent(PARTS);
  const sections = await matchedSections(content.documents, selectionVocabulary(TABLES));
  const plans = phasePlans(1_000_000, ['describe'], { describe: { phase: 'describe', windowTokens: 1_000 } }, { wholeShare: 0.05, callShare });
  const context = new RunCallContext(content, plans, sections, TABLES);
  const contextGiven = await givenSections(PARTS, TABLES.map((t) => ({ ...t, columns: t.table === 'orders' ? ['status'] : [] })), context.sectionTexts());
  return { sections, context, contextGiven };
}

describe('the sections a call was given (#1348)', () => {
  it('are the notes, those about its tables and the general ones, with the columns the profile knows', async () => {
    const { sections, context, contextGiven } = await largeContext(0.9);
    const [all] = sections.general;
    const [orders, returns] = sections.targeted;
    const prompt = context.contextFor({ step: 'describe_datasets', phase: 'describe', tables: [TABLES[0]] });

    const given = givenCall({ contextGiven }, 'describe_datasets', [TABLES[0]], prompt).sections;

    expect(contextBlock(prompt)).toContain('open or closed');
    expect(contextBlock(prompt)).not.toContain('one row per line');
    expect(given.map((s) => [s.kind, s.partId, s.sectionId])).toEqual([['note', 'note', undefined], ['document', 'manual', orders.id], ['document', 'manual', all.id]]);
    expect(given.some((s) => s.sectionId === returns.id)).toBe(false);
    expect(given[1].targets.map((t) => [t.table, t.column])).toEqual([['orders', undefined], ['orders', 'status']]);
    expect(given[2].targets.map((t) => t.table)).toEqual(['orders', 'returns', 'carriers']);
    expect(JSON.stringify(given)).not.toContain('loaded at night');
  });

  it('never hold one that did not fit', async () => {
    const { sections, context, contextGiven } = await largeContext(0.1);
    const prompt = context.contextFor({ step: 'describe_datasets', phase: 'describe', tables: [TABLES[0]] });

    expect(contextBlock(prompt)).not.toContain('open or closed');
    expect(givenCall({ contextGiven }, 'describe_datasets', [TABLES[0]], prompt).sections.map((s) => s.sectionId)).toEqual([undefined, sections.general[0].id]);
  });

  it('have the ids that the rows of the part get, and another id once the text changed', async () => {
    const rowsOf = async (text: string) => {
      const rows: { id: string }[] = [];
      const tx = {
        semanticModelContextPart: { updateMany: async () => ({ count: 1 }) },
        semanticModelContextSection: { deleteMany: async () => ({ count: 0 }), createMany: async ({ data }: { data: { id: string }[] }) => void rows.push(...data) },
      };
      await new ContextSectionsService({} as never).rewrite(tx as never, { ...PARTS[1], text, pageStarts: null });
      return rows.map((r) => r.id);
    };
    const { sections } = await largeContext(0.9);

    expect(await rowsOf(PARTS[1].text)).toEqual([...sections.general, ...sections.targeted].map((s) => s.id));
    const changed = await rowsOf(PARTS[1].text.replace('open or closed', 'open or shut'));
    expect(changed.map((id, i) => id === [...sections.general, ...sections.targeted][i].id)).toEqual([true, false, true]);
  });
});
