import { businessStateOf } from '../../change-history/business-history';
import type { ReferenceHistory } from '../../change-history/business-references';
import type { BusinessLayer } from './business-ontology-read.service';
import { changesOf, countsOf, planElementRestore, planLayerRestore, RestoreRefused } from './business-restore';
import type { ConceptDocument, ConceptMapping } from './business.types';

/** CH.8 (#1169): what a restore of a business layer writes; concepts are followed by lineage, whatever their names were. */
describe('business restore plans', () => {
  const ROOT = 'root-id';
  type Row = { id: string; document: ConceptDocument; mapping?: ConceptMapping | null; origin?: 'seeded' | 'user'; reviewStatus?: 'draft' | 'reviewed' };
  const concept = (name: string, extra: object = {}): ConceptDocument => ({ name, type: 'EntityType', ...extra });
  const relationship = (from: string, name: string, to: string) => ({ name, roles: [{ concept: to }], verbalizes: [`{${from}} ${name} {${to}}`] });
  const map = (name: string, expression = 'orders.id'): ConceptMapping => ({ concept: name, object_mappings: [{ expression }] }) as ConceptMapping;

  function layerOf(rows: Row[], root: object = { name: 'Ventas' }): BusinessLayer {
    const model = { id: ROOT, version: 1, updatedAt: new Date(0), ...root };
    const concepts = rows.map((r, position) => ({ version: 1, origin: 'user', reviewStatus: 'reviewed', position, updatedAt: new Date(0), mapping: null, ...r, name: r.document.name }));
    return {
      ontology: { id: 'o', name: 'Ventas', description: null, semanticModelName: null },
      model,
      concepts,
      document: { version: '0.3.0.dev0', ...root, concepts: rows.map((r) => r.document) },
      mappings: rows.flatMap((r) => (r.mapping ? [r.mapping] : [])),
    } as unknown as BusinessLayer;
  }
  const element = (now: BusinessLayer, then: BusinessLayer, lineageId: string, references?: ReferenceHistory) =>
    planElementRestore({ layer: now, state: businessStateOf(then), lineageId, references, validate: async () => [] });
  const refusal = (plan: Promise<unknown>) => plan.then(() => null, (e) => (e instanceof RestoreRefused ? e.refusal : Promise.reject(e)));
  const documentOf = (plan: { ontology: { concepts: ConceptDocument[] } }, name: string) => plan.ontology.concepts.find((c) => c.name === name);

  it('writes an old concept with the names its neighbours have now, in roles, sentences, rules and links', async () => {
    const order = concept('Order', { extends: ['Deal'], requires: ['Client.age > 18'], relationships: [relationship('Order', 'placed_by', 'Client')] });
    const then = layerOf([{ id: 'c', document: concept('Client') }, { id: 'd', document: concept('Deal') }, { id: 'o', document: order, mapping: map('Order') }]);
    const now = layerOf([{ id: 'c', document: concept('Customer') }, { id: 'd', document: concept('Sale') }, { id: 'o', document: concept('Order') }]);
    const plan = await element(now, then, 'o');
    expect(documentOf(plan, 'Order')).toEqual({ ...order, extends: ['Sale'], requires: ['Customer.age > 18'], relationships: [relationship('Order', 'placed_by', 'Customer')] });
    expect(plan.mappings).toEqual([map('Order')]);
    expect(plan.layerDiff).toEqual({ added: [], changed: ['Order'], removed: [] });
  });

  it('keeps neighbours apart that swapped names since', async () => {
    const pair = { relationships: [relationship('Order', 'placed_by', 'Client'), relationship('Order', 'sold_in', 'Store')] };
    const then = layerOf([{ id: 'c', document: concept('Client') }, { id: 's', document: concept('Store') }, { id: 'o', document: concept('Order', pair) }]);
    const now = layerOf([{ id: 'c', document: concept('Store') }, { id: 's', document: concept('Client') }, { id: 'o', document: concept('Order') }]);
    const plan = await element(now, then, 'o');
    expect(documentOf(plan, 'Order')!.relationships!.map((r) => [r.name, r.roles![0].concept])).toEqual([['placed_by', 'Store'], ['sold_in', 'Client']]);
  });

  it('gives a renamed concept its name back and rewrites what names it', async () => {
    const then = layerOf([{ id: 'c', document: concept('Client') }]);
    const now = layerOf([{ id: 'c', document: concept('Customer'), mapping: map('Customer') }, { id: 'o', document: concept('Order', { relationships: [relationship('Order', 'placed_by', 'Customer')] }) }]);
    const plan = await element(now, then, 'c');
    expect(plan.ontology.concepts.map((c) => c.name)).toEqual(['Client', 'Order']);
    expect(documentOf(plan, 'Order')!.relationships).toEqual([relationship('Order', 'placed_by', 'Client')]);
    expect(plan.mappings).toEqual([]);
    expect(plan.dependents).toEqual([{ kind: 'concept', key: 'Order', effect: 'reference_rewritten' }]);
    expect(plan.oldNames).toEqual(['Customer']);
    expect(changesOf(plan, 'c')[0]).toMatchObject({ kind: 'concept', key: 'Client', previousKey: 'Customer', change: 'changed' });
  });

  it('refuses a name that is gone, and takes a concept that has the name now in its place', async () => {
    const then = layerOf([{ id: 'c', document: concept('Client') }, { id: 'o', document: concept('Order', { extends: ['Client'] }) }]);
    const gone = layerOf([{ id: 'o', document: concept('Order') }]);
    expect(await refusal(element(gone, then, 'o'))).toMatchObject({ code: 'RESTORE_REFERENCE_MISSING', details: { missing: ['Client'] } });
    const another = layerOf([{ id: 'x', document: concept('Client') }, { id: 'o', document: concept('Order') }]);
    expect(documentOf(await element(another, then, 'o'), 'Order')!.extends).toEqual(['Client']);
  });

  it('restores one relationship at its place, and leaves the others and the texts', async () => {
    const then = layerOf([{ id: 'c', document: concept('Client') }, { id: 'o', document: concept('Order', { description: 'Old', relationships: [relationship('Order', 'placed_by', 'Client'), relationship('Order', 'paid_by', 'Client')] }) }]);
    const now = layerOf([{ id: 'c', document: concept('Client') }, { id: 'o', document: concept('Order', { description: 'New', relationships: [relationship('Order', 'paid_by', 'Client')] }) }]);
    const id = [...businessStateOf(then).items].find(([, i]) => i.key === 'placed_by')![0];
    const plan = await element(now, then, id);
    expect(documentOf(plan, 'Order')).toMatchObject({ description: 'New', relationships: [{ name: 'placed_by' }, { name: 'paid_by' }] });
    expect(countsOf(plan.diff)).toMatchObject({ concept_relationship: { removed: 0, changedBack: 0, addedBack: 1 } });
  });

  it('restores the root record and no concept', async () => {
    const then = layerOf([{ id: 'c', document: concept('Client') }], { name: 'Ventas', description: 'Old' });
    const now = layerOf([{ id: 'c', document: concept('Customer') }], { name: 'Sales', description: 'New' });
    const plan = await element(now, then, ROOT);
    expect(plan.ontology).toMatchObject({ name: 'Ventas', description: 'Old', concepts: [{ name: 'Customer' }] });
    expect(plan.layerDiff).toEqual({ added: [], changed: [], removed: [] });
  });

  describe('relationships of other concepts', () => {
    const then = layerOf([{ id: 'c', document: concept('Client') }]);
    const now = layerOf([{ id: 'o', document: concept('Order') }]);
    const removed = (version: number, to: string, name = 'placed_by', owner = 'o') => ({
      version,
      item: { lineageId: `${owner}.${name}`, parentLineageId: owner, key: name, before: { fragment: relationship('Order', name, to) } } as any,
    });
    const history = (extra: Partial<ReferenceHistory>): ReferenceHistory => ({ deleted: { version: 9, key: 'Customer' }, removed: [], renames: [], notListed: [], ...extra });

    it('come back with the name the concept gets, through its renames before the deletion', async () => {
      const plan = await element(now, then, 'c', history({ removed: [removed(5, 'Client')], renames: [{ version: 7, from: 'Client', to: 'Customer' }] as any }));
      expect(documentOf(plan, 'Order')!.relationships).toEqual([relationship('Order', 'placed_by', 'Client')]);
      expect(plan.dependents).toEqual([{ kind: 'concept_relationship', key: 'Order.placed_by', effect: 'restored' }]);
    });

    it('that named another concept stay out, without a warning', async () => {
      const plan = await element(now, then, 'c', history({ removed: [removed(8, 'Store')] }));
      expect([plan.dependents, plan.warnings, documentOf(plan, 'Order')!.relationships]).toEqual([[], [], undefined]);
    });

    it('warn when their concept has one of that name, and when versions list nothing', async () => {
      const busy = layerOf([{ id: 's', document: concept('Store') }, { id: 'o', document: concept('Order', { relationships: [relationship('Order', 'placed_by', 'Store')] }) }]);
      const plan = await element(busy, then, 'c', history({ removed: [removed(8, 'Customer')], notListed: [6] }));
      expect(plan.warnings.map((w) => [w.code, w.details])).toEqual([['VERSION_NOT_LISTED', { versions: [6] }], ['RELATIONSHIP_NOT_RESTORED', { relationship: 'Order.placed_by' }]]);
      expect(documentOf(plan, 'Order')!.relationships).toEqual([relationship('Order', 'placed_by', 'Store')]);
    });

    it('that the rules refuse are left out with a warning', async () => {
      const problems = [{ severity: 'error', document: 'ontology', path: '/concepts/0/relationships/0/roles', code: 'x', message: 'x' }] as any;
      const plan = await planElementRestore({ layer: now, state: businessStateOf(then), lineageId: 'c', references: history({ removed: [removed(8, 'Customer')] }), validate: async () => problems });
      expect(plan.dependents).toEqual([]);
      expect(plan.warnings).toEqual([expect.objectContaining({ code: 'RELATIONSHIP_NOT_RESTORED' })]);
      expect(documentOf(plan, 'Order')).toEqual(concept('Order'));
    });
  });

  it('a whole layer: swapped names, origin and review status, and what came since goes', async () => {
    const then = layerOf([
      { id: 'a', document: concept('A'), origin: 'seeded', reviewStatus: 'draft' },
      { id: 'b', document: concept('B', { extends: ['A'] }) },
      { id: 'g', document: concept('Gone') },
    ]);
    const now = layerOf([{ id: 'b', document: concept('A') }, { id: 'a', document: concept('B') }, { id: 'n', document: concept('New') }, { id: 'g2', document: concept('Gone', { description: 'Again' }) }]);
    const plan = await planLayerRestore(now, businessStateOf(then));
    expect(plan.ontology.concepts).toEqual(then.document.concepts);
    expect([...plan.rows].map(([name, r]) => [name, r.id, r.stored?.name, r.origin, r.reviewStatus])).toEqual([
      ['A', 'a', 'B', 'seeded', 'draft'],
      ['B', 'b', 'A', 'user', 'reviewed'],
      ['Gone', 'g2', 'Gone', 'user', 'reviewed'],
    ]);
    expect(plan.layerDiff).toEqual({ added: [], changed: ['A', 'B', 'Gone'], removed: ['New'] });
    expect(countsOf(plan.diff)).toEqual({ concept: { removed: 1, changedBack: 3, addedBack: 0 } });
    expect(await refusal(planLayerRestore(then, businessStateOf(then)))).toMatchObject({ code: 'RESTORE_NOTHING_TO_CHANGE' });
  });
});
