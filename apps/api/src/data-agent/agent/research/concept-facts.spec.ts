import { randomUUID } from 'crypto';
import { PrismaClient } from '@prisma/client';
import { mockDeep } from 'jest-mock-extended';
import { BusinessOntologyReadService } from '../../../ontologies/business/business-ontology-read.service';
import type { ConceptDocument, ConceptMapping } from '../../../ontologies/business/business.types';
import { fillStore } from '../../../../test/helpers/business-concept-reads.fake';
import { installBusinessStore } from '../../../../test/helpers/business-store.fake';
import { ConceptFactsUnavailableError, createConceptFactsReader } from './concept-facts';

const ID = randomUUID();
/** More entity concepts than one page of users holds. */
const USERS = 450;

const attribute = (name: string, concept: string, derived = false) => ({
  name,
  roles: [{ concept }],
  verbalizes: [`{${concept}}`],
  ...(derived ? { derived_by: ['1'] } : {}),
});

/**
 * `Money` is the attribute of 450 entities. Three have it mapped, one of them
 * to a field its dataset lacks (partial); one has a calculated relationship.
 * The mapped ones are late in the layer.
 */
const MAPPED = [260, 449];
const PARTIAL = 320;
const CALCULATED = 5;
const entity = (i: number): ConceptDocument => ({
  name: `Entity${i}`,
  type: 'EntityType',
  annotations: { 'knecta:domain': 'Sales' },
  relationships: [attribute('amount', 'Money', i === CALCULATED)],
});
const column = (concept: string, i: number, field: string) => ({
  object_mapping: { concept, expression: `t${i}.${field}` },
});
const mapping = (i: number): ConceptMapping => ({
  concept: `Entity${i}`,
  object_mappings: [{ expression: `t${i}.id` }],
  link_mappings: [{ ...column(`Entity${i}`, i, 'id'), children: [{ relationship: 'amount', ...column('Money', i, 'amount') }] }],
});

function setup() {
  const prisma = mockDeep<PrismaClient>() as any;
  const datasets = [...MAPPED, PARTIAL, CALCULATED].map((i) => ({
    name: `t${i}`,
    fields: i === PARTIAL ? [{ name: 'id' }] : [{ name: 'id' }, { name: 'amount' }],
  }));
  fillStore(installBusinessStore(prisma), {
    ontology: { id: ID, name: 'shared', description: null, semanticModelName: 'shared', semanticModel: { semantic_model: [{ name: 'shared', datasets }] } as never },
    document: {
      name: 'shared',
      concepts: [
        { name: 'Money', type: 'ValueType', description: 'An amount.', annotations: { 'knecta:display_name': 'Money amount' } },
        { name: 'Unused', type: 'ValueType' },
        ...Array.from({ length: USERS }, (_, i) => entity(i)),
        { name: 'Total', type: 'EntityType', derived_by: ['1'] },
      ],
    } as never,
    mappings: [...MAPPED, PARTIAL, CALCULATED].map(mapping),
  });
  const service = new BusinessOntologyReadService(prisma);
  const readService = {
    getSemanticModelIndex: jest.fn((id: string) => service.getSemanticModelIndex(id)),
    getConceptStatuses: jest.fn((...args: Parameters<BusinessOntologyReadService['getConceptStatuses']>) => service.getConceptStatuses(...args)),
  };
  return { prisma, readService, facts: createConceptFactsReader(readService, ID) };
}

describe('concept facts of a research run (#732)', () => {
  it('orders the owners of a value type shared by more than one page: best mapped first, then layer order', async () => {
    const { facts, prisma } = setup();
    await facts.load(['Money']);
    const money = facts.get('Money')!;
    const rest = Array.from({ length: USERS }, (_, i) => i).filter((i) => !MAPPED.includes(i) && i !== PARTIAL);
    expect(money.owners).toEqual([...MAPPED, PARTIAL, ...rest].map((i) => `Entity${i}`));
    expect(money).toMatchObject({ type: 'value', status: 'full', displayName: 'Money amount', definition: 'An amount.', domain: null });
    // The users are read in pages of at most 200, never all at once
    const pages = prisma.ontologyConcept.findMany.mock.calls.map((c: any[]) => c[0].where.name?.in.length ?? 0);
    expect(Math.max(...pages)).toBeLessThanOrEqual(200);
  });

  it('a calculated owner gives a value type no data, and a calculated concept is partial', async () => {
    const { facts } = setup();
    await facts.load([`Entity${CALCULATED}`, 'Total', 'Unused', 'Money']);
    // Its amount is calculated, so it ranks with the owners that have no data, in layer order
    expect(facts.get('Money')!.owners.indexOf(`Entity${CALCULATED}`)).toBe(MAPPED.length + 1 + CALCULATED);
    expect(facts.get('Total')).toMatchObject({ type: 'entity', status: 'partial', owners: [] });
    expect(facts.get('Unused')).toMatchObject({ type: 'value', status: 'none', owners: [] });
  });

  it('throws for a name nobody loaded and answers null for an unknown one', async () => {
    const { facts } = setup();
    expect(() => facts.get('Money')).toThrow('before they were loaded');
    await facts.load(['Nowhere', 'No\0where']);
    expect(facts.get('Nowhere')).toBeNull();
    expect(facts.get('No\0where')).toBeNull();
    expect(() => facts.get('Money')).toThrow('before they were loaded');
  });

  it('reads the semantic model once and each concept once', async () => {
    const { facts, readService } = setup();
    await facts.load([]);
    expect(readService.getSemanticModelIndex).not.toHaveBeenCalled();
    await facts.load(['Entity1', 'Entity1', 'Nowhere']);
    await facts.load(['Entity1', 'Entity2', 'Nowhere']);
    await facts.load(['Entity2', 'Entity1']);
    expect(readService.getSemanticModelIndex).toHaveBeenCalledTimes(1);
    expect(readService.getConceptStatuses.mock.calls.map((c) => c[1])).toEqual([['Entity1', 'Nowhere'], ['Entity2']]);
  });

  it('says that the layer could not be read, keeping the reason', async () => {
    const { facts, readService } = setup();
    const reason = new Error('connection lost');
    readService.getConceptStatuses.mockRejectedValueOnce(reason);
    await expect(facts.load(['Money'])).rejects.toEqual(expect.objectContaining({ constructor: ConceptFactsUnavailableError, reason }));
    expect(() => facts.get('Money')).toThrow('before they were loaded');
  });
});
