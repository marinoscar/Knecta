import { openAccess } from '../../test/helpers/open-access';
import { PrismaClient } from '@prisma/client';
import { mockDeep } from 'jest-mock-extended';
import { BusinessOntologyReadService } from '../ontologies/business/business-ontology-read.service';
import { knectaAnnotations } from '../ontologies/business/business-validator';
import type { ConceptDocument } from '../ontologies/business/business.types';
import { fillStore } from '../../test/helpers/business-concept-reads.fake';
import { installBusinessStore } from '../../test/helpers/business-store.fake';
import { buildLargeBusinessOntology, LARGE_DOMAINS, LARGE_FIXTURE } from '../../test/fixtures/large-business-ontology';
import { makeMcpAuth } from '../../test/helpers/mcp-test-utils';
import { McpToolsService } from './mcp-tools.service';

const ID = '0b5a7a2e-6f43-4a4c-9a39-6f4c7d6e8a11';

/** `get_ontology` counts concepts in the database (#732): the same figures as the whole layer gave. */
describe('get_ontology on the 3,000-concept ontology (#732)', () => {
  const { document, mappings } = buildLargeBusinessOntology();
  // Domains that only normalisation or spacing tell apart, and one on a value type
  const inDomain = (name: string, domain: string, type: ConceptDocument['type'] = 'EntityType'): ConceptDocument => ({
    name,
    type,
    annotations: { 'knecta:domain': domain },
  });
  const extra = [
    inDomain('Spaced', ' Sales '),
    inDomain('Decomposed', 'Árbol'.normalize('NFD')),
    inDomain('Composed', 'Árbol'.normalize('NFC')),
    inDomain('Lower', 'sales'),
    inDomain('Typed', 'Zeta', 'ValueType'),
  ];
  const concepts = [...document.concepts, ...extra];

  it('answers the count with value types and the distinct domains, without loading the layer', async () => {
    const db = mockDeep<PrismaClient>() as any;
    fillStore(installBusinessStore(db), {
      ontology: { id: ID, name: 'Large', description: null, semanticModelName: 'large', semanticModel: {} as never },
      document: { ...document, concepts },
      mappings,
    });
    const reader = new BusinessOntologyReadService(db);

    // What `get_ontology` computed from the whole layer before
    const layer = await reader.loadLayer(ID);
    const before = new Set<string>();
    for (const c of layer.concepts) {
      const domain = knectaAnnotations(c.document).domain;
      if (domain) before.add(domain);
    }
    const domains = [...before].sort((a, b) => a.localeCompare(b));

    const loadLayer = jest.spyOn(reader, 'loadLayer');
    db.ontologyConcept.findMany.mockClear();

    const prisma = mockDeep<PrismaClient>() as any;
    prisma.auditEvent.create.mockResolvedValue({});
    prisma.ontology.findUnique.mockResolvedValue({ id: ID, name: 'Large', description: null, status: 'ready' });
    const neo = {
      listDatasets: jest.fn().mockResolvedValue([]),
      getAllRelationships: jest.fn().mockResolvedValue([]),
    };
    const service = new McpToolsService(
      prisma,
      neo as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      { get: jest.fn() } as any,
      { toolCalled: jest.fn() } as any,
      { get: () => 'https://knecta.example.com' } as any,
      reader,
      openAccess(prisma),
    );
    const handlers: Record<string, (args: any, extra?: any) => Promise<any>> = {};
    service.register({ registerTool: (name: string, _c: unknown, cb: any) => void (handlers[name] = cb) } as any, makeMcpAuth());

    const result = await handlers.get_ontology({ ontologyId: ID });

    expect(result.structuredContent.conceptCount).toBe(LARGE_FIXTURE.concepts + extra.length);
    expect(result.structuredContent.domains).toEqual(domains);
    expect(domains).toEqual(expect.arrayContaining([...LARGE_DOMAINS, 'sales', 'Zeta']));
    // Trimmed names are one domain; canonically equal spellings stay two, in layer order
    expect(domains).toHaveLength(LARGE_DOMAINS.length + 4);
    expect(domains.filter((d) => d.normalize('NFC') === 'Árbol'.normalize('NFC'))).toEqual([
      'Árbol'.normalize('NFD'),
      'Árbol'.normalize('NFC'),
    ]);
    expect(loadLayer).not.toHaveBeenCalled();
    // Counted, not read: no concept row is fetched
    expect(db.ontologyConcept.findMany).not.toHaveBeenCalled();
  });
});
