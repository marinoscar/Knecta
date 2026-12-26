import { Logger } from '@nestjs/common';
import { WriteRefusedError } from '../../common/utils/write-refused-error';
import type { PrismaService } from '../../prisma/prisma.service';
import type { BusinessOntologyService } from './business-ontology.service';
import type { BusinessOntologyReadService } from './business-ontology-read.service';
import type { BusinessProjectionService } from './business-projection.service';
import { seedBusinessModel, seedDescriptionHash } from './business-seed';
import { BusinessSeedService } from './business-seed.service';

/** A rebuild re-projects an ontology without concepts too, so that nodes left behind are removed (#586). */
describe('BusinessSeedService.afterRebuild without concepts', () => {
  // A business model row without concepts: a person deleted them
  const layer = { model: { version: 3 }, concepts: [], mappings: [], ontology: { semanticModel: null } };

  function setup(refresh: jest.Mock) {
    const reader = { loadLayer: jest.fn().mockResolvedValue(layer) };
    return new BusinessSeedService(
      {} as PrismaService,
      {} as BusinessOntologyService,
      reader as unknown as BusinessOntologyReadService,
      { refresh } as unknown as BusinessProjectionService,
    );
  }

  it('refreshes the whole projection', async () => {
    const refresh = jest.fn().mockResolvedValue(null);

    const report = await setup(refresh).afterRebuild('onto-1', 'user-1');

    expect(report).toEqual({ checked: true, concepts: 0, mappings: 0, gaps: [] });
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(refresh).toHaveBeenCalledWith('onto-1');
  });

  it('leaves the projection to a caller that follows it (OB.4)', async () => {
    const refresh = jest.fn();
    await expect(setup(refresh).afterRebuild('onto-1', 'user-1', { project: false })).resolves.toMatchObject({ checked: true });
    expect(refresh).not.toHaveBeenCalled();
  });

  it('still reports when the refresh fails', async () => {
    const error = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    const refresh = jest.fn().mockRejectedValue(new Error('down'));

    await expect(setup(refresh).afterRebuild('onto-1', 'user-1')).resolves.toMatchObject({ checked: true, concepts: 0 });
    error.mockRestore();
  });
});

describe('BusinessSeedService: the seed of a build (#772)', () => {
  const semanticModel = { semantic_model: [{ name: 'm', datasets: [{ name: 'ventas', source: 'db.public.ventas', primary_key: ['id'], fields: [] }] }] };
  const layer = { model: null, concepts: [], mappings: [], document: { name: 'm', concepts: [] }, ontology: { semanticModel, semanticModelName: 'm', description: null } };

  it.each(['seedAtCreation', 'afterRebuild'] as const)('%s: `confirm` reaches the write, and its refusal is thrown, not reported as a failed seed', async (method) => {
    const error = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    const refusal = new WriteRefusedError('not yours');
    const confirm = jest.fn();
    const seed = jest.fn().mockRejectedValue(refusal);
    const refresh = jest.fn();
    const service = new BusinessSeedService(
      {} as PrismaService,
      { seed } as unknown as BusinessOntologyService,
      { loadLayer: jest.fn().mockResolvedValue(layer) } as unknown as BusinessOntologyReadService,
      { refresh } as unknown as BusinessProjectionService,
    );
    await expect(service[method]('onto-1', 'user-1', { project: false, confirm })).rejects.toBe(refusal);
    expect(seed.mock.calls[0].at(-1)).toEqual({ confirm });
    expect(error).not.toHaveBeenCalled();
    error.mockRestore();
  });
});

describe('BusinessSeedService.afterRebuild: descriptions behind the semantic model (#1139)', () => {
  const semanticModel = (description: string) => ({
    semantic_model: [{ name: 'm', datasets: [{ name: 'notes', source: 'db.public.notes', description, fields: [] }] }],
  });
  const [concept] = seedBusinessModel({ semanticModel: semanticModel('Old.'), ontologyName: 'm', semanticModelName: 'm' }).ontology.concepts;

  function setup(now: unknown, stored?: object) {
    const layer = {
      model: { version: 3 },
      concepts: [
        stored ?? { name: concept.name, origin: 'seeded', reviewStatus: 'draft', version: 1, seedDescriptionHash: seedDescriptionHash('Old.'), document: concept, mapping: null },
      ],
      mappings: [],
      document: { name: 'm', concepts: [concept] },
      ontology: { semanticModel: now, semanticModelName: 'm' },
    };
    const writer = { seed: jest.fn() };
    const service = new BusinessSeedService(
      {} as PrismaService,
      writer as unknown as BusinessOntologyService,
      { loadLayer: jest.fn().mockResolvedValue(layer) } as unknown as BusinessOntologyReadService,
      { refresh: jest.fn() } as unknown as BusinessProjectionService,
    );
    return { service, writer };
  }

  afterEach(() => jest.restoreAllMocks());

  it.each([
    ['Old.', 0],
    ['New.', 1],
  ])('counts them and changes no concept (model says %s)', async (description, behind) => {
    const t = setup(semanticModel(description));
    await expect(t.service.afterRebuild('onto-1', 'user-1')).resolves.toMatchObject({ checked: true, descriptionsBehind: behind });
    expect(t.writer.seed).not.toHaveBeenCalled();
  });

  it('leaves the count out without a semantic model', async () => {
    const report = await setup(null).service.afterRebuild('onto-1', 'user-1');
    expect(report.checked).toBe(true);
    expect(report).not.toHaveProperty('descriptionsBehind');
  });

  it('a plan that throws leaves the count out without failing the check', async () => {
    const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);

    // A stored concept the plan cannot read
    const broken = {
      get document(): never {
        throw new TypeError('the description New. broke the plan');
      },
    };

    const report = await setup(semanticModel('New.'), broken).service.afterRebuild('onto-1', 'user-1');

    expect(report).toEqual({ checked: true, concepts: 1, mappings: 0, gaps: [] });
    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0][0])).toContain('TypeError');
    expect(String(warn.mock.calls[0][0])).not.toContain('New.');
  });
});
