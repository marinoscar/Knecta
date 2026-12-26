import { BadRequestException, Logger } from '@nestjs/common';
import { buildOsiModel } from '../../benchmarks/packs/knecta-fixture/osi-model';
import type { PrismaService } from '../../prisma/prisma.service';
import type { BusinessOntologyReadService } from './business-ontology-read.service';
import type { BusinessOntologyService } from './business-ontology.service';
import type { BusinessProjectionService } from './business-projection.service';
import {
  DESCRIPTION_SKIP_REASONS,
  planDescriptionRefresh,
  seedBusinessModel,
  seedDescriptionHash,
  seededDescriptionState,
  type DescriptionRefreshConcept,
} from './business-seed';
import { BusinessSeedService } from './business-seed.service';
import type { ConceptMapping } from './business.types';
import { seedBusinessSchema } from './dto/business.dto';

/** #1139: the description of a seeded concept nobody edited follows the semantic model. */

const SEEDED = 'What the seed wrote.';
const WANTED = 'What the model says now.';
const EDITED = 'What a person wrote.';

const stored = (patch: Partial<DescriptionRefreshConcept> & { description?: string | null } = {}): DescriptionRefreshConcept => {
  const { description = SEEDED, ...rest } = patch;
  return {
    origin: 'seeded',
    reviewStatus: 'draft',
    version: 1,
    seedDescriptionHash: seedDescriptionHash(SEEDED),
    document: { name: 'Order', ...(description === null ? {} : { description }) },
    ...rest,
  };
};

describe('seedDescriptionHash', () => {
  it('is the SHA-256 of the text, the same for null, undefined and the empty text', () => {
    expect(seedDescriptionHash('abc')).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
    expect(seedDescriptionHash(null)).toBe(seedDescriptionHash(''));
    expect(seedDescriptionHash(undefined)).toBe(seedDescriptionHash(''));
    expect(seedDescriptionHash(' ')).not.toBe(seedDescriptionHash(''));
  });
});

describe('seededDescriptionState', () => {
  it.each(['user', 'import', undefined])('origin %s is not_seeded, whatever else holds', (origin) => {
    expect(seededDescriptionState(stored({ origin, reviewStatus: 'reviewed' }), SEEDED)).toBe('not_seeded');
    expect(seededDescriptionState(stored({ origin }), WANTED, true)).toBe('not_seeded');
  });

  it('a concept that is no longer a draft is reviewed, also with the same text', () => {
    expect(seededDescriptionState(stored({ reviewStatus: 'reviewed' }), WANTED)).toBe('reviewed');
    expect(seededDescriptionState(stored({ reviewStatus: 'reviewed' }), SEEDED)).toBe('reviewed');
  });

  it('unchanged comes before the hash checks', () => {
    expect(seededDescriptionState(stored({ seedDescriptionHash: seedDescriptionHash('other') }), SEEDED)).toBe('unchanged');
    expect(seededDescriptionState(stored({ seedDescriptionHash: null }), SEEDED)).toBe('unchanged');
    expect(seededDescriptionState(stored({ description: null, seedDescriptionHash: null }), undefined)).toBe('unchanged');
    expect(seededDescriptionState(stored({ description: null }), '')).toBe('unchanged');
  });

  it('a stored text that still has the seed hash is refreshed, whatever the version', () => {
    expect(seededDescriptionState(stored(), WANTED)).toBe('refresh');
    expect(seededDescriptionState(stored({ version: 7 }), WANTED)).toBe('refresh');
  });

  it('a stored text that no longer has the seed hash is edited, also with includeUnrecorded', () => {
    expect(seededDescriptionState(stored({ description: EDITED }), WANTED)).toBe('edited');
    expect(seededDescriptionState(stored({ description: EDITED }), WANTED, true)).toBe('edited');
    expect(seededDescriptionState(stored({ description: null }), WANTED)).toBe('edited');
  });

  it.each([null, undefined])('without a seed record (%s) it is no_seed_record', (hash) => {
    expect(seededDescriptionState(stored({ seedDescriptionHash: hash }), WANTED)).toBe('no_seed_record');
  });

  it('includeUnrecorded refreshes an unrecorded concept at version 1 only', () => {
    const unrecorded = (version?: number) => stored({ seedDescriptionHash: null, version });
    expect(seededDescriptionState(unrecorded(1), WANTED, true)).toBe('refresh');
    expect(seededDescriptionState(unrecorded(2), WANTED, true)).toBe('no_seed_record');
    expect(seededDescriptionState(unrecorded(undefined), WANTED, true)).toBe('no_seed_record');
  });

  it('a model element that lost its description clears the stored one', () => {
    expect(seededDescriptionState(stored(), undefined)).toBe('refresh');
    expect(seededDescriptionState(stored(), '')).toBe('refresh');
  });

  it('a concept seeded without a description takes a new one', () => {
    expect(seededDescriptionState(stored({ description: null, seedDescriptionHash: seedDescriptionHash('') }), WANTED)).toBe('refresh');
  });
});

// ---------------------------------------------------------------------------

const model = (): any => JSON.parse(JSON.stringify(buildOsiModel()));
const datasetOf = (m: any, name: string) => m.semantic_model[0].datasets.find((d: any) => d.name === name);
const fieldOf = (m: any, dataset: string, name: string) => datasetOf(m, dataset).fields.find((f: any) => f.name === name);
const names = { ontologyName: 'Retail', semanticModelName: 'knecta_benchmark_retail' };

type Stored = DescriptionRefreshConcept & { name: string; mapping: ConceptMapping | null; document: any };

/** The layer as the seed of `semanticModel` leaves it. */
function seededConcepts(semanticModel: unknown = buildOsiModel()): Stored[] {
  const seed = seedBusinessModel({ semanticModel, ...names });
  return seed.ontology.concepts.map((c) => ({
    name: c.name,
    origin: 'seeded',
    reviewStatus: 'draft',
    version: 1,
    seedDescriptionHash: seedDescriptionHash(c.description),
    document: JSON.parse(JSON.stringify(c)),
    mapping: JSON.parse(JSON.stringify(seed.mapping.concept_mappings.find((m) => m.concept === c.name) ?? null)),
  }));
}
const conceptOf = (concepts: Stored[], name: string) => {
  const c = concepts.find((x) => x.name === name);
  if (!c) throw new Error(`no concept ${name}`);
  return c;
};
const plan = (semanticModel: unknown, concepts: Stored[], includeUnrecorded?: boolean) =>
  planDescriptionRefresh({ semanticModel, ...names, concepts, includeUnrecorded });

/** The model after the description of one dataset and of one field changed. */
function correctedModel() {
  const m = model();
  datasetOf(m, 'products').description = 'Products, corrected.';
  fieldOf(m, 'orders', 'status').description = 'Order status, corrected.';
  return m;
}

describe('planDescriptionRefresh', () => {
  it('finds nothing to do right after the seed', () => {
    const concepts = seededConcepts();
    const result = plan(buildOsiModel(), concepts);
    expect(result.refresh).toEqual([]);
    expect(result.behind).toBe(0);
    expect(result.skipped).toEqual({ not_seeded: 0, reviewed: 0, edited: 0, no_seed_record: 0, unchanged: concepts.length });
    expect(Object.keys(result.skipped).sort()).toEqual([...DESCRIPTION_SKIP_REASONS].sort());
  });

  it('matches the entity concept of a dataset and the value type of a field', () => {
    const concepts = seededConcepts();
    const result = plan(correctedModel(), concepts);
    expect(result.refresh).toHaveLength(2);
    expect(result.refresh).toEqual(
      expect.arrayContaining([
        { concept: 'Product', description: 'Products, corrected.' },
        { concept: 'OrderStatus', description: 'Order status, corrected.' },
      ]),
    );
    expect(result.behind).toBe(2);
    expect(result.skipped.unchanged).toBe(concepts.length - 2);
  });

  it('asks to clear a description the model no longer has', () => {
    const m = model();
    delete datasetOf(m, 'products').description;
    expect(plan(m, seededConcepts()).refresh).toEqual([{ concept: 'Product' }]);
  });

  it('counts edited and unrecorded drafts as behind, but not reviewed or person-made ones', () => {
    const corrected = correctedModel();
    datasetOf(corrected, 'customers').description = 'Customers, corrected.';
    datasetOf(corrected, 'stores').description = 'Stores, corrected.';
    datasetOf(corrected, 'employees').description = 'Employees, corrected.';
    const concepts = seededConcepts();
    conceptOf(concepts, 'Customer').document.description = EDITED;
    conceptOf(concepts, 'Store').seedDescriptionHash = null;
    conceptOf(concepts, 'Store').version = 2;
    conceptOf(concepts, 'Employee').reviewStatus = 'reviewed';
    conceptOf(concepts, 'OrderStatus').origin = 'user';

    const result = plan(corrected, concepts, true);

    expect(result.refresh.map((r) => r.concept)).toEqual(['Product']);
    expect(result.skipped).toMatchObject({ edited: 1, no_seed_record: 1, reviewed: 1, not_seeded: 1 });
    expect(result.behind).toBe(3);
  });

  it('does not count an entity concept whose object mapping reads another dataset', () => {
    const concepts = seededConcepts();
    conceptOf(concepts, 'Product').mapping = {
      concept: 'Product',
      object_mappings: [{ referent_mappings: [{ relationship: 'product_id', expression: 'stores.store_id' }] }],
    };
    const result = plan(correctedModel(), concepts);
    expect(result.refresh.map((r) => r.concept)).toEqual(['OrderStatus']);
    expect(Object.values(result.skipped).reduce((a, b) => a + b, 0)).toBe(concepts.length - 2);
  });

  it('does not count a value type that the stored link mappings fill from another field', () => {
    const concepts = seededConcepts();
    let moved = 0;
    for (const c of concepts) {
      for (const link of c.mapping?.link_mappings ?? []) {
        for (const child of (link as any).children ?? []) {
          if (child.object_mapping?.concept !== 'OrderStatus') continue;
          child.object_mapping.expression = 'orders.order_id';
          moved += 1;
        }
      }
    }
    expect(moved).toBe(1);
    const result = plan(correctedModel(), concepts);
    expect(result.refresh.map((r) => r.concept)).toEqual(['Product']);
    expect(result.behind).toBe(1);
  });

  it('matches a dataset without fields, which has no mapping, by name', () => {
    const notes = { semantic_model: [{ name: 'm', datasets: [{ name: 'notes', source: 'db.public.notes', description: 'Old.', fields: [] }] }] };
    const concepts = seededConcepts(notes);
    expect(concepts).toHaveLength(1);
    expect(concepts[0].mapping).toBeNull();
    const changed = JSON.parse(JSON.stringify(notes));
    changed.semantic_model[0].datasets[0].description = 'New.';
    expect(plan(changed, concepts).refresh).toEqual([{ concept: concepts[0].name, description: 'New.' }]);
  });

  it('leaves the concept of a removed dataset alone and does not count it', () => {
    const concepts = seededConcepts();
    const removed = model();
    removed.semantic_model[0].datasets = removed.semantic_model[0].datasets.filter((d: any) => d.name !== 'inventory');
    removed.semantic_model[0].relationships = removed.semantic_model[0].relationships.filter((r: any) => r.from !== 'inventory');
    conceptOf(concepts, 'Inventory').document.description = EDITED;

    const result = plan(removed, concepts);

    expect(result.refresh.map((r) => r.concept)).not.toContain('Inventory');
    expect(result.skipped.edited).toBe(0);
    expect(result.behind).toBe(result.refresh.length);
    const counted = result.refresh.length + Object.values(result.skipped).reduce((a, b) => a + b, 0);
    expect(counted).toBeLessThan(concepts.length);
  });

  it('ignores a concept a person added under a name the seed does not give', () => {
    const concepts = seededConcepts();
    concepts.push({ name: 'Extra', origin: 'user', reviewStatus: 'draft', version: 1, document: { name: 'Extra' }, mapping: null });
    expect(plan(buildOsiModel(), concepts).skipped.not_seeded).toBe(0);
  });
});

// ---------------------------------------------------------------------------

const ONTOLOGY_ID = 'onto-1';

function serviceWith(concepts: Stored[], semanticModel: unknown, changed?: (asked: string[]) => string[]) {
  const layer = {
    model: { version: 4 },
    concepts,
    mappings: concepts.map((c) => c.mapping).filter(Boolean),
    document: { name: names.ontologyName, concepts: concepts.map((c) => c.document) },
    ontology: { semanticModel, semanticModelName: names.semanticModelName, description: null },
  };
  const reader = { loadLayer: jest.fn().mockResolvedValue(layer) };
  const writer = {
    seed: jest.fn(async (_id: string, documents: any) => {
      const asked = documents.ontology.concepts.map((c: any) => c.name);
      return { diff: { added: [], changed: changed ? changed(asked) : asked, removed: [] }, layerVersion: 5 };
    }),
    refreshProjection: jest.fn().mockResolvedValue(undefined),
  };
  const prisma = { ontology: { findMany: jest.fn().mockResolvedValue([{ id: 'a' }, { id: 'b' }]) } };
  const service = new BusinessSeedService(
    prisma as unknown as PrismaService,
    writer as unknown as BusinessOntologyService,
    reader as unknown as BusinessOntologyReadService,
    {} as BusinessProjectionService,
  );
  return { service, reader, writer, prisma };
}

describe('BusinessSeedService.refreshDescriptions', () => {
  let logs: jest.SpyInstance[];
  beforeEach(() => {
    logs = (['log', 'warn', 'error', 'debug'] as const).map((level) => jest.spyOn(Logger.prototype, level).mockImplementation(() => undefined));
  });
  afterEach(() => jest.restoreAllMocks());

  const logged = () => JSON.stringify(logs.flatMap((l) => l.mock.calls));

  const setup = () => {
    const concepts = seededConcepts();
    conceptOf(concepts, 'OrderStatus').document.description = EDITED;
    const corrected = correctedModel();
    datasetOf(corrected, 'customers').description = 'Customers, corrected.';
    return { concepts, corrected };
  };

  it('writes the descriptions only, projects the touched concepts and answers counts', async () => {
    const { concepts, corrected } = setup();
    const t = serviceWith(concepts, corrected);

    const outcome = await t.service.refreshDescriptions(ONTOLOGY_ID, 'user-1');

    expect(outcome).toMatchObject({ mode: 'refresh_descriptions', dryRun: false, refreshed: 2, layerVersion: 5 });
    expect(outcome.skipped).toMatchObject({ edited: 1, not_seeded: 0, reviewed: 0, no_seed_record: 0 });
    expect(t.writer.seed).toHaveBeenCalledTimes(1);
    const [id, documents, mode, userId, options] = t.writer.seed.mock.calls[0] as any[];
    expect([id, mode, userId, options]).toEqual([ONTOLOGY_ID, 'refresh_descriptions', 'user-1', { includeUnrecorded: false }]);
    expect(documents.mapping).toBeUndefined();
    expect(documents.ontology.concepts).toHaveLength(2);
    expect(documents.ontology.concepts).toEqual(
      expect.arrayContaining([
        { name: 'Customer', type: 'EntityType', description: 'Customers, corrected.' },
        { name: 'Product', type: 'EntityType', description: 'Products, corrected.' },
      ]),
    );
    expect(t.writer.refreshProjection).toHaveBeenCalledWith(ONTOLOGY_ID, expect.arrayContaining(['Customer', 'Product']));
    expect(t.writer.refreshProjection.mock.calls[0][1]).toHaveLength(2);
  });

  it('a dry run writes and projects nothing and answers the same counts', async () => {
    const { concepts, corrected } = setup();
    const dry = serviceWith(concepts, corrected);
    const real = serviceWith(concepts, corrected);

    const d = await dry.service.refreshDescriptions(ONTOLOGY_ID, 'user-1', { dryRun: true });
    const r = await real.service.refreshDescriptions(ONTOLOGY_ID, 'user-1');

    expect(d).toEqual({ ...r, dryRun: true, layerVersion: 4 });
    expect(dry.writer.seed).not.toHaveBeenCalled();
    expect(dry.writer.refreshProjection).not.toHaveBeenCalled();
  });

  it('writes nothing when nothing is refreshable', async () => {
    const t = serviceWith(seededConcepts(), buildOsiModel());

    const outcome = await t.service.refreshDescriptions(ONTOLOGY_ID, 'user-1');

    expect(outcome).toMatchObject({ refreshed: 0, layerVersion: 4, dryRun: false });
    expect(t.writer.seed).not.toHaveBeenCalled();
    expect(t.writer.refreshProjection).not.toHaveBeenCalled();
  });

  it('passes includeUnrecorded to the plan and to the write', async () => {
    const concepts = seededConcepts();
    conceptOf(concepts, 'Product').seedDescriptionHash = null;
    const t = serviceWith(concepts, correctedModel());

    const without = await t.service.refreshDescriptions(ONTOLOGY_ID, 'user-1', { dryRun: true });
    const withIt = await t.service.refreshDescriptions(ONTOLOGY_ID, 'user-1', { includeUnrecorded: true });

    expect([without.refreshed, without.skipped.no_seed_record]).toEqual([1, 1]);
    expect([withIt.refreshed, withIt.skipped.no_seed_record]).toEqual([2, 0]);
    expect(t.writer.seed.mock.calls[0].at(-1)).toEqual({ includeUnrecorded: true });
  });

  it('a concept changed between the read and the write moves to edited', async () => {
    const t = serviceWith(seededConcepts(), correctedModel(), (asked) => asked.slice(1));

    const outcome = await t.service.refreshDescriptions(ONTOLOGY_ID, 'user-1');

    expect(outcome.refreshed).toBe(1);
    expect(outcome.skipped.edited).toBe(1);
    expect(t.writer.refreshProjection.mock.calls[0][1]).toHaveLength(1);
  });

  it('is 400 without a semantic model', async () => {
    const t = serviceWith(seededConcepts(), null);
    await expect(t.service.refreshDescriptions(ONTOLOGY_ID, 'user-1')).rejects.toThrow(BadRequestException);
    expect(t.writer.seed).not.toHaveBeenCalled();
  });

  it('logs no description', async () => {
    const { concepts, corrected } = setup();
    await serviceWith(concepts, corrected).service.refreshDescriptions(ONTOLOGY_ID, 'user-1');

    expect(logged()).toContain('2 descriptions refreshed');
    for (const text of ['corrected', EDITED, 'Products sold by the stores.']) expect(logged()).not.toContain(text);
  });

  it('backfill: counts per ontology, goes on after a failure and logs the error class only', async () => {
    const t = serviceWith(seededConcepts(), correctedModel());
    t.writer.seed.mockRejectedValueOnce(new Error('the description Products, corrected. is not valid'));

    const result = await t.service.backfillDescriptions({ includeUnrecorded: true });

    expect(t.prisma.ontology.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { status: 'ready', businessModel: { isNot: null } } }),
    );
    expect(result).toMatchObject({ dryRun: false, includeUnrecorded: true });
    expect(result.failed.map((f) => f.ontologyId)).toEqual(['a']);
    expect(result.ontologies).toEqual([expect.objectContaining({ ontologyId: 'b', refreshed: 2 })]);
    expect(logged()).not.toContain('corrected.');
    expect(JSON.stringify(result.ontologies)).not.toContain('corrected.');
  });
});

describe('seedBusinessSchema and refresh_descriptions', () => {
  it('takes dryRun and includeUnrecorded with mode refresh_descriptions', () => {
    const body = { mode: 'refresh_descriptions', dryRun: true, includeUnrecorded: false };
    expect(seedBusinessSchema.parse(body)).toEqual(body);
    expect(seedBusinessSchema.parse({ mode: 'refresh_descriptions' })).toEqual({ mode: 'refresh_descriptions' });
  });

  it.each(['initial', 'add_missing', 'fill_domains', 'map_unmapped', undefined])('mode %s refuses both, also when false', (mode) => {
    for (const key of ['dryRun', 'includeUnrecorded']) {
      for (const value of [true, false]) {
        const result = seedBusinessSchema.safeParse({ ...(mode ? { mode } : {}), [key]: value });
        expect(result.success).toBe(false);
        expect(result.error!.issues.map((i) => i.path)).toEqual([[key]]);
      }
    }
  });

  it.each([{}, undefined, null])('%s still defaults to initial', (body) => {
    expect(seedBusinessSchema.parse(body)).toEqual({ mode: 'initial' });
  });
});
