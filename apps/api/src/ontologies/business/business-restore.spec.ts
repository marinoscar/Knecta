import { businessStateOf } from '../../change-history/business-history';
import type { ReferenceHistory, RemovedReference } from '../../change-history/business-references';
import type { BusinessLayer } from './business-ontology-read.service';
import { changesOf, countsOf, planElementRestore, planLayerRestore, RestoreRefused } from './business-restore';
import type { ConceptDocument, ConceptMapping, LinkMapping } from './business.types';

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
    const removed = (version: number, to: string, name = 'placed_by', owner = 'o', mapping: RemovedReference['mapping'] = null) => ({
      version,
      mapping,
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

    /** CH.19 (#1214): each comes back with its link in the mapping of its concept, or a warning says that it does not. */
    describe('and their links to data', () => {
      const subject = { referent_mappings: [{ relationship: 'id', expression: 'orders.order_id' }] };
      const link = (name: string, column = name): LinkMapping => ({ relationship: name, object_mapping: { concept: 'Customer', expression: `orders.${column}` } });
      const linked = (...children: LinkMapping[]): ConceptMapping => ({ concept: 'Order', object_mappings: [subject], link_mappings: [{ object_mapping: subject, children }] });
      const layerWith = (mapping: ConceptMapping | null) => layerOf([{ id: 'o', document: concept('Order'), mapping }]);
      const restored = (mapping: ConceptMapping | null, ...removals: RemovedReference[]) => element(layerWith(mapping), then, 'c', history({ removed: removals }));
      const taken = (before: ConceptMapping, name = 'placed_by', version = 7) => removed(8, 'Customer', name, 'o', { version, before });
      const as = (mapping: ConceptMapping) => JSON.parse(JSON.stringify(mapping).replaceAll('"Customer"', '"Client"'));
      const warning = (why: string) => ({
        code: 'LINK_MAPPING_NOT_RESTORED',
        message: `The relationship "Order.placed_by" was restored without its link to data: ${why}.`,
        details: { relationship: 'Order.placed_by' },
      });

      it('in their old place, with the name the concept gets, and nothing else changed', async () => {
        const edited = link('total', 'grand_total');
        const plan = await restored(as(linked(link('status'), edited)), taken(linked(link('status'), link('placed_by', 'customer_id'), link('total'))));
        expect(plan.mappings).toEqual([as(linked(link('status'), link('placed_by', 'customer_id'), edited))]);
        expect(plan.warnings).toEqual([]);
        expect(plan.layerDiff).toEqual({ added: ['Client'], changed: ['Order'], removed: [] });
        expect(countsOf(plan.diff).mapping).toEqual({ removed: 0, changedBack: 1, addedBack: 0 });
        expect(changesOf(plan, 'c').map((c) => [c.kind, c.change, c.fields])).toContainEqual(['mapping', 'changed', ['content']]);
      });

      it('several, taken out one after the other or at once, each find their place', async () => {
        const full = linked(link('paid_by'), link('placed_by'), link('sent_to'), link('status'));
        const oneByOne = [taken(full, 'paid_by', 5), taken(linked(link('placed_by'), link('sent_to'), link('status')), 'placed_by', 6), taken(linked(link('sent_to'), link('status')), 'sent_to', 7)];
        for (const removals of [oneByOne, ['placed_by', 'sent_to', 'paid_by'].map((name) => taken(full, name))]) {
          expect((await restored(as(linked(link('status'))), ...removals)).mappings).toEqual([as(full)]);
        }
      });

      it('with what their branch needs when it went with them, or as the name of a node that stayed', async () => {
        const only = linked(link('placed_by'));
        expect((await restored({ concept: 'Order', object_mappings: [subject] }, taken(only))).mappings).toEqual([as(only)]);
        const store: LinkMapping = { object_mapping: { concept: 'Store', expression: 'orders.store_id' }, children: [{ ...link('placed_by'), relationship: 'Order.placed_by' }] };
        expect((await restored(as(linked(link('status'))), taken(linked(link('status'), store)))).mappings).toEqual([as(linked(link('status'), store))]);
        const named = { ...linked(link('status')), link_mappings: [{ relationship: 'placed_by', object_mapping: subject, children: [link('status')] }] };
        expect((await restored(as(linked(link('status'))), taken(named))).mappings).toEqual([as(named)]);
      });

      it('warn when the mapping is gone or finds the objects in another way now', async () => {
        const plan = await restored(null, taken(linked(link('placed_by'))));
        expect([plan.mappings, plan.warnings, plan.dependents.length]).toEqual([[], [warning('its concept has no mapping now')], 1]);
        const other = { ...linked(link('status')), link_mappings: [{ object_mapping: { expression: 'orders.number' }, children: [link('status')] }] };
        const changed = await restored(other, taken(linked(link('status'), link('placed_by'))));
        expect([changed.mappings, changed.warnings]).toEqual([[other], [warning('the mapping of its concept finds the objects in another way now')]]);
        const key: ConceptMapping = { concept: 'Order', object_mappings: [{ referent_mappings: [{ relationship: 'placed_by', expression: 'orders.customer_id' }] }] };
        expect((await restored(map('Order'), taken(key))).warnings).toEqual([warning('the mapping of its concept found the objects with it')]);
      });

      it('one that the validator refuses stays out alone; that of a refused relationship goes with it', async () => {
        const full = linked(link('placed_by'), link('sent_to'));
        const plan = (path: string, document: string) =>
          planElementRestore({
            layer: layerWith(as(linked(link('status')))),
            state: businessStateOf(then),
            lineageId: 'c',
            references: history({ removed: [taken(full), taken(full, 'sent_to')] }),
            validate: async () => [{ severity: 'error', document, path, code: 'x', message: 'x' }] as any,
          });
        const refusedLink = await plan('/concept_mappings/0/link_mappings/0/children/0/object_mapping/concept', 'mapping');
        expect(refusedLink.warnings).toEqual([warning('it is not valid in the mapping as it is now')]);
        expect(refusedLink.dependents.map((d) => d.key)).toEqual(['Order.placed_by', 'Order.sent_to']);
        expect(JSON.stringify(refusedLink.mappings)).not.toContain('placed_by');
        expect(JSON.stringify(refusedLink.mappings)).toContain('sent_to');
        const refusedRelationship = await plan('/concepts/0/relationships/0/roles', 'ontology');
        expect(refusedRelationship.warnings.map((w) => [w.code, w.details])).toEqual([['RELATIONSHIP_NOT_RESTORED', { relationship: 'Order.placed_by' }]]);
        expect(refusedRelationship.mappings).toEqual(refusedLink.mappings);
      });

      it('say nothing when there was no link', async () => {
        expect((await restored(null, removed(8, 'Customer'))).warnings).toEqual([]);
      });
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
