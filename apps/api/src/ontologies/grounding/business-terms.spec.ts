/**
 * BO.13 (#215): business concepts in grounding. Concept retrieval (lexical
 * and vector), concept datasets as candidates with reason `concept:<name>`,
 * the pack's `concepts` / `conceptRelationships` inside the schema budget,
 * and joins that still come only from the resolver.
 */
import * as yaml from 'js-yaml';
import { GroundingService } from './grounding.service';
import { JoinPathResolverService } from '../join-paths/join-path-resolver.service';
import { unchangedGraphs } from '../join-paths/fake-graph-versions.fixture';
import type { OntologyTopology } from '../join-paths/join-path-resolver';
import type { GroundingCatalogDataset } from '../neo-ontology.service';
import {
  buildBusinessTermsPack,
  conceptDatasets,
  matchBusinessTerms,
  MAX_CONCEPT_DATASETS,
  relationshipSentences,
  type BusinessTermsCatalog,
} from './business-terms';
import { selectCandidates } from './fusion';

const ONTOLOGY = 'onto-bo13';

const ds = (name: string, fields: string[], synonyms: string[] = []): GroundingCatalogDataset => ({
  name,
  label: name.replace(/_/g, ' '),
  source: `shop.${name}`,
  description: `${name} table`,
  synonyms,
  primaryKey: [fields[0]],
  embedded: true,
  fields: fields.map((f) => ({ name: f, label: f.replace(/_/g, ' '), synonyms: [], isTime: false })),
});

const CATALOG = [
  ds('orders', ['order_id', 'customer_id', 'amount']),
  ds('customers', ['customer_id', 'customer_name']),
  ds('vendor_master', ['vendor_id', 'vendor_name']),
];

/** customers ↔ orders is declared; vendor_master is joined to nothing. */
const TOPOLOGY: OntologyTopology = {
  datasets: CATALOG.map((d) => d.name).sort(),
  edges: [
    { relationshipName: 'order_customer', fromDataset: 'orders', toDataset: 'customers', fromColumns: ['customer_id'], toColumns: ['customer_id'] },
  ],
};

const BUSINESS: BusinessTermsCatalog = {
  concepts: [
    {
      name: 'Customer',
      type: 'entity',
      displayName: 'Customer',
      description: 'A person or company that buys from us.',
      synonyms: ['client'],
      status: 'mapped',
      mapsTo: ['customers'],
    },
    {
      name: 'Supplier',
      type: 'entity',
      displayName: 'Supplier',
      description: 'A company we buy goods from.',
      synonyms: ['merchant', 'purveyor'],
      status: 'mapped',
      mapsTo: ['vendor_master'],
    },
    {
      name: 'Carrier',
      type: 'entity',
      displayName: 'Carrier',
      description: 'A company that ships our orders.',
      synonyms: ['shipper'],
      status: 'none',
      mapsTo: [],
    },
  ],
  relationships: [
    {
      key: 'Customer.buys_from',
      owner: 'Customer',
      name: 'buys_from',
      kind: 'link',
      description: null,
      verbalizes: ['{Customer} buys from {Supplier}'],
      roleConcepts: ['Customer', 'Supplier'],
    },
  ],
};

function datasetYaml(name: string): string {
  const d = CATALOG.find((c) => c.name === name)!;
  return yaml.dump({ name, source: d.source, primary_key: d.primaryKey, fields: d.fields.map((f) => ({ name: f.name })) });
}

describe('business terms (BO.13)', () => {
  describe('pure helpers', () => {
    it('fills relationship placeholders with display names', () => {
      const names = new Map([['Customer', 'Customer'], ['Supplier', 'Supplier']]);
      expect(relationshipSentences(BUSINESS.relationships[0], names)).toEqual(['Customer buys from Supplier']);
    });

    it('matches a concept by a synonym only it has, and a relationship by its sentence', () => {
      const m = matchBusinessTerms('Which merchant had the most orders?', BUSINESS);
      expect(m.concepts.map((h) => [h.key, h.source])).toEqual([['Supplier', 'lexical']]);
      const r = matchBusinessTerms('Which customer buys from which supplier?', BUSINESS);
      expect(r.relationships.map((h) => h.key)).toEqual(['Customer.buys_from']);
    });

    it('counts a vector-only concept only among the best two hits', () => {
      const m = matchBusinessTerms('totally unrelated words', BUSINESS, {
        concepts: [{ key: 'Carrier', score: 0.9 }, { key: 'Customer', score: 0.8 }, { key: 'Supplier', score: 0.7 }],
        relationships: [],
      });
      expect(m.concepts.map((h) => [h.key, h.source])).toEqual([['Carrier', 'vector'], ['Customer', 'vector']]);
    });

    it('turns matched concepts into dataset reasons, only for known datasets', () => {
      const m = matchBusinessTerms('merchant and client', BUSINESS);
      expect(conceptDatasets(m.concepts, BUSINESS, new Set(['customers']))).toEqual([
        { dataset: 'customers', reasons: ['concept:Customer'] },
      ]);
    });

    it('adds at most MAX_CONCEPT_DATASETS datasets beyond the cap; selected ones only gain the reason', () => {
      const known = new Set(['a', 'b', 'c', 'd', 'e', 'f']);
      const selected = selectCandidates({
        ranked: [{ name: 'a', score: 1, hitCount: 1, matchedFields: [] }],
        maxDatasets: 1,
        metricDatasets: [],
        lineageDatasets: [],
        conceptDatasets: ['a', 'b', 'c', 'd', 'e', 'f'].map((d) => ({ dataset: d, reasons: ['concept:X' as const] })),
        maxConceptDatasets: MAX_CONCEPT_DATASETS,
        known,
      });
      expect(selected[0]).toEqual({ name: 'a', reasons: ['retrieved', 'concept:X'] });
      expect(selected).toHaveLength(1 + MAX_CONCEPT_DATASETS);
    });

    it('cuts definitions and drops the lowest-ranked terms to fit the budget', () => {
      const long: BusinessTermsCatalog = {
        concepts: BUSINESS.concepts.map((c) => ({ ...c, description: `${c.description} ${'x'.repeat(2000)}` })),
        relationships: BUSINESS.relationships,
      };
      const m = matchBusinessTerms('client merchant shipper', long);
      const unlimited = buildBusinessTermsPack(m, long, 100000);
      expect(unlimited.concepts).toHaveLength(3);
      expect(unlimited.concepts.every((c) => c.descriptionTrimmed && c.description!.length <= 800)).toBe(true);

      const tight = buildBusinessTermsPack(m, long, 150);
      expect(tight.trimmed).toBe(true);
      expect(tight.estimatedTokens).toBeLessThanOrEqual(150);
      expect(tight.concepts.length).toBeLessThan(3);
    });
  });

  describe('GroundingService in Standard mode, default settings (#538)', () => {
    let reader: any;
    let resolver: JoinPathResolverService;
    let service: GroundingService;
    let neoVector: any;

    beforeEach(() => {
      const neoOntology: any = {
        getGroundingCatalog: jest.fn().mockResolvedValue({ datasets: CATALOG, fieldCount: 7, embeddedFieldCount: 7 }),
        getModelContext: jest.fn().mockResolvedValue({ name: 'Shop', description: '', aiContext: '', graphVersion: 2 }),
        listMetrics: jest.fn().mockResolvedValue([]),
        getDatasetsByNames: jest.fn().mockImplementation(async (_id: string, names: string[]) =>
          names.map((n) => ({ name: n, description: `${n} table`, source: `shop.${n}`, yaml: datasetYaml(n) })),
        ),
      };
      neoVector = { searchScoped: jest.fn().mockResolvedValue([]) };
      const embedding: any = { getProvider: () => ({ generateEmbedding: jest.fn().mockResolvedValue([0.1, 0.2]) }) };
      resolver = new JoinPathResolverService({} as any, unchangedGraphs);
      jest.spyOn(resolver, 'getTopology').mockResolvedValue(TOPOLOGY);
      // Nothing stored under dataAgent: every setting is its default
      const settings: any = { getSettings: jest.fn().mockResolvedValue({}) };
      reader = {
        loadCatalog: jest.fn().mockResolvedValue(BUSINESS),
        searchVector: jest.fn().mockResolvedValue({ concepts: [], relationships: [] }),
        loadRules: jest.fn().mockResolvedValue(new Map([['Supplier', ['Supplier.vendor_id is required']]])),
      };
      service = new GroundingService(neoOntology, neoVector, embedding, resolver, settings, undefined, undefined, reader);
    });

    it('a synonym that exists only on a concept brings its mapped dataset into the pack, with the reason', async () => {
      const pack = await service.buildContextPack(ONTOLOGY, 'How many merchants are there?');

      expect(reader.loadCatalog).toHaveBeenCalledWith(ONTOLOGY);
      expect(reader.searchVector).toHaveBeenCalledWith(ONTOLOGY, [0.1, 0.2], { concepts: 10, relationships: 10 });
      const vendor = pack.datasets.find((d) => d.name === 'vendor_master');
      expect(vendor).toBeDefined();
      expect(vendor!.role).toBe('candidate');
      expect(vendor!.reasons).toContain('concept:Supplier');
      expect(pack.concepts).toEqual([
        {
          name: 'Supplier',
          displayName: 'Supplier',
          description: 'A company we buy goods from.',
          synonyms: ['merchant', 'purveyor'],
          status: 'mapped',
          mapsTo: ['vendor_master'],
          matchedBy: 'lexical',
          rules: ['Supplier.vendor_id is required'],
        },
      ]);
      expect(pack.conceptRelationships).toEqual([]);
      expect(pack.timings.conceptsMs).toEqual(expect.any(Number));
    });

    it('without the business layer the same question finds no dataset (the synonym is on the concept only)', async () => {
      reader.loadCatalog.mockResolvedValue({ concepts: [], relationships: [] });
      const pack = await service.buildContextPack(ONTOLOGY, 'How many merchants are there?');
      expect(pack.datasets.find((d) => d.name === 'vendor_master')).toBeUndefined();
      expect(pack).not.toHaveProperty('concepts');
      expect(pack).not.toHaveProperty('conceptRelationships');
      expect(pack.timings).not.toHaveProperty('conceptsMs');
      expect(pack.warnings.filter((w) => w.startsWith('business_'))).toEqual([]);
    });

    it('a concept with no data yet is in the pack with status none and adds no dataset', async () => {
      const pack = await service.buildContextPack(ONTOLOGY, 'Which shipper delivers fastest?');
      expect(pack.concepts?.map((c) => [c.name, c.status, c.mapsTo])).toEqual([['Carrier', 'none', []]]);
      expect(pack.datasets.some((d) => d.reasons.some((r) => r.startsWith('concept:')))).toBe(false);
    });

    it('a business link with no declared join between the mapped datasets does not produce a join', async () => {
      const pack = await service.buildContextPack(ONTOLOGY, 'Which client buys from which merchant?');
      const names = pack.datasets.map((d) => d.name);
      expect(names).toEqual(expect.arrayContaining(['customers', 'vendor_master']));
      // The sentence is in the pack as meaning only ...
      expect(pack.conceptRelationships).toEqual([
        { key: 'Customer.buys_from', sentences: ['Customer buys from Supplier'], concepts: ['Customer', 'Supplier'] },
      ]);
      // ... and the joins come only from the resolver: nothing connects vendor_master
      expect(pack.joins.status).toBe('not_connected');
      expect(pack.joins.disconnected).toEqual(expect.arrayContaining([expect.arrayContaining(['vendor_master'])]));
      expect(pack.relationships.some((e) => e.fromDataset === 'vendor_master' || e.toDataset === 'vendor_master')).toBe(false);
      const treeEdges = [...(pack.joins.tree?.edges ?? []), ...(pack.joins.groups ?? []).flatMap((g) => g.resolution.tree?.edges ?? [])];
      expect(treeEdges.some((e) => e.fromDataset === 'vendor_master' || e.toDataset === 'vendor_master')).toBe(false);
    });

    it('business terms count against the schema budget; the dataset schemas get the rest', async () => {
      const pack = await service.buildContextPack(ONTOLOGY, 'How many merchants are there?', [], [], { schemaTokenBudget: 1000 });
      expect(pack.trimming.budgetTokens).toBe(1000);
      const termsTokens = Math.ceil(JSON.stringify(pack.concepts).length / 4);
      expect(termsTokens).toBeLessThanOrEqual(1000 * 0.1 + 50);
    });

    it('a failed read is a warning and the pack is built without concepts', async () => {
      reader.loadCatalog.mockRejectedValue(new Error('neo4j down'));
      const pack = await service.buildContextPack(ONTOLOGY, 'How many merchants are there?');
      expect(pack.warnings).toContain('business_terms_failed');
      expect(pack).not.toHaveProperty('concepts');
    });

    it('a failed vector search keeps the lexical matches and says so', async () => {
      reader.searchVector.mockRejectedValue(new Error('no index'));
      const pack = await service.buildContextPack(ONTOLOGY, 'How many merchants are there?');
      expect(pack.warnings).toContain('business_vector_search_failed');
      expect(pack.concepts?.map((c) => c.name)).toEqual(['Supplier']);
    });

    it('never asks Neo4j for physical nodes through the business reader (no model navigates the layer)', async () => {
      await service.buildContextPack(ONTOLOGY, 'How many merchants are there?');
      // Scoped searches over the physical graph are unchanged
      expect(neoVector.searchScoped.mock.calls.map((c: any[]) => c[1])).toEqual(['Dataset', 'Field']);
    });
  });
});
