import { openAccess } from '../../test/helpers/open-access';
import { NotFoundException } from '@nestjs/common';
import { mockDeep } from 'jest-mock-extended';
import { PrismaClient } from '@prisma/client';
import { McpToolsService, MCP_TOOL_DEFINITIONS } from './mcp-tools.service';
import { MCP_TOOL_SCOPES } from '../oauth/oauth.constants';
import {
  CONCEPT_DESCRIPTION_LIMIT,
  conceptStatusOf,
  decodeCursor,
  encodeCursor,
  renderSentence,
  summaryOf,
  trimDescription,
} from './mcp-concept-tools';
import {
  BusinessOntologyReadService,
  describeConcept,
  findConcept,
} from '../ontologies/business/business-ontology-read.service';
import { fillStore } from '../../test/helpers/business-concept-reads.fake';
import { installBusinessStore } from '../../test/helpers/business-store.fake';
import { makeMcpAuth } from '../../test/helpers/mcp-test-utils';
import { currentAiUsage } from '../ai-usage/ai-usage-context';
import {
  makeBusinessLayer,
  SAMPLE_CONCEPTS,
} from '../../test/fixtures/business-layer.fixture';

type Handler = { config: any; cb: (args: any, extra?: any) => Promise<any> };

const ONTOLOGY_ID = '0b5a7a2e-6f43-4a4c-9a39-6f4c7d6e8a11';

describe('MCP concept tools (BO.14)', () => {
  let prisma: any;
  let metrics: { toolCalled: jest.Mock };
  let businessRead: { loadLayer: jest.Mock; getConceptOverview: jest.Mock; listConcepts: jest.Mock; getConcept: jest.Mock };
  let service: McpToolsService;
  let layer = makeBusinessLayer(ONTOLOGY_ID);

  const register = (auth = makeMcpAuth()) => {
    const handlers: Record<string, Handler> = {};
    service.register(
      { registerTool: (name: string, cfg: any, cb: any) => (handlers[name] = { config: cfg, cb }) } as any,
      auth,
    );
    return handlers;
  };

  beforeEach(() => {
    layer = makeBusinessLayer(ONTOLOGY_ID);
    prisma = mockDeep<PrismaClient>();
    prisma.auditEvent.create.mockResolvedValue({});
    prisma.ontology.findUnique.mockResolvedValue({ id: ONTOLOGY_ID, name: 'Sales', description: 'Sales data', status: 'ready' });
    metrics = { toolCalled: jest.fn() };
    // Pages come from the real read service over the layer's rows.
    const stored = mockDeep<PrismaClient>() as any;
    fillStore(installBusinessStore(stored), layer);
    const reader = new BusinessOntologyReadService(stored);
    businessRead = {
      loadLayer: jest.fn(),
      getConceptOverview: jest.fn((id: string) => reader.getConceptOverview(id)),
      listConcepts: jest.fn((id: string, q: any) => reader.listConcepts(id, q)),
      getConcept: jest.fn(async (_id: string, name: string) => describeConcept(layer, findConcept(layer, name))),
    };
    service = new McpToolsService(
      prisma,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      metrics as any,
      { get: jest.fn().mockReturnValue('https://knecta.example.com') } as any,
      businessRead as any,
      openAccess(prisma),
    );
  });

  describe('tool listing', () => {
    it.each(['list_concepts', 'get_concept'] as const)(
      '%s is read-only with all three hints, a title and the ontologies:read scope',
      (name) => {
        const { config } = register()[name];
        expect(config.title).toBe(MCP_TOOL_DEFINITIONS[name].title);
        expect(config.annotations).toEqual({
          title: MCP_TOOL_DEFINITIONS[name].title,
          readOnlyHint: true,
          destructiveHint: false,
          openWorldHint: false,
          idempotentHint: true,
        });
        expect(config._meta.securitySchemes).toEqual([{ type: 'oauth2', scopes: ['ontologies:read'] }]);
        expect(MCP_TOOL_DEFINITIONS[name].scope).toBe('ontologies:read');
        expect(MCP_TOOL_SCOPES[name]).toBe('ontologies:read');
      },
    );

    it('every registered tool has a scope in MCP_TOOL_SCOPES that matches its definition', () => {
      const names = Object.keys(register()).sort();
      expect(Object.keys(MCP_TOOL_SCOPES).sort()).toEqual(names);
      for (const name of names) {
        expect(MCP_TOOL_SCOPES[name]).toBe(MCP_TOOL_DEFINITIONS[name as keyof typeof MCP_TOOL_DEFINITIONS].scope);
      }
    });
  });

  describe('scope and role', () => {
    it.each([
      ['list_concepts', { ontologyId: ONTOLOGY_ID }],
      ['get_concept', { ontologyId: ONTOLOGY_ID, name: 'Customer' }],
    ])('%s: a role without ontologies:read gets a final forbidden, no step-up', async (tool, args) => {
      const handlers = register(makeMcpAuth({ scopes: ['ontologies:read'], permissions: ['data_agent:read'] }));
      const result = await handlers[tool].cb(args, {});
      expect(result.isError).toBe(true);
      expect(result.content[0].text).toBe('forbidden: your Knecta role does not allow ontologies:read');
      expect(result._meta).toBeUndefined();
      expect(businessRead.listConcepts).not.toHaveBeenCalled();
      expect(businessRead.getConcept).not.toHaveBeenCalled();
      expect(prisma.auditEvent.create).toHaveBeenCalledTimes(1);
      expect(prisma.auditEvent.create.mock.calls[0][0].data.meta).toEqual({ tool, clientId: 'client-abc', outcome: 'forbidden' });
    });
  });

  describe('audit', () => {
    it.each([
      ['list_concepts', { ontologyId: ONTOLOGY_ID, query: 'cust' }],
      ['get_concept', { ontologyId: ONTOLOGY_ID, name: 'Customer' }],
    ])('%s writes exactly one mcp.tool_called entry with ids and the tool name only', async (tool, args) => {
      const result = await register()[tool].cb(args, {});
      expect(result.isError).toBeUndefined();
      expect(prisma.auditEvent.create).toHaveBeenCalledTimes(1);
      const { data } = prisma.auditEvent.create.mock.calls[0][0];
      expect(data).toEqual({
        actorUserId: 'user-1',
        action: 'mcp.tool_called',
        targetType: 'mcp_tool',
        targetId: tool,
        meta: { tool, clientId: 'client-abc', outcome: 'success' },
      });
      const audited = JSON.stringify(data);
      for (const concept of SAMPLE_CONCEPTS) {
        if (concept.description) expect(audited).not.toContain(concept.description);
      }
      expect(audited).not.toContain('Customer');
      expect(metrics.toolCalled).toHaveBeenCalledWith(tool, 'success');
    });
  });

  describe('list_concepts', () => {
    it('lists every concept with summary, status and counts', async () => {
      const result = await register().list_concepts.cb({ ontologyId: ONTOLOGY_ID }, {});
      expect(businessRead.listConcepts).toHaveBeenCalledWith(ONTOLOGY_ID, { offset: 0, limit: 50 });
      expect(businessRead.loadLayer).not.toHaveBeenCalled();
      expect(result.structuredContent.total).toBe(5);
      expect(result.structuredContent.nextCursor).toBeNull();
      expect(result.structuredContent.concepts[0]).toEqual({
        name: 'Customer',
        displayName: 'Customer',
        domain: 'Sales',
        summary: 'A person or company that buys from us.',
        status: 'none',
        linkCount: 0,
        attributeCount: 2,
      });
      expect(result.structuredContent.concepts.find((c: any) => c.name === 'Order')).toEqual(
        expect.objectContaining({ displayName: 'Sales order', linkCount: 1, attributeCount: 1 }),
      );
      // Real statuses from deriveStatus: Product is mapped, a value type has none.
      const statuses = Object.fromEntries(
        result.structuredContent.concepts.map((c: any) => [c.name, c.status]),
      );
      expect(statuses).toEqual({
        Customer: 'none',
        Order: 'none',
        Product: 'mapped',
        VipCustomer: 'none',
        EmailAddress: null,
      });
    });

    it('filters by domain (case-insensitive) and by a name or display name fragment', async () => {
      const h = register();
      let result = await h.list_concepts.cb({ ontologyId: ONTOLOGY_ID, domain: 'sales' }, {});
      expect(result.structuredContent.concepts.map((c: any) => c.name)).toEqual(['Customer', 'Order', 'VipCustomer']);
      result = await h.list_concepts.cb({ ontologyId: ONTOLOGY_ID, query: 'CUSTOMER' }, {});
      expect(result.structuredContent.concepts.map((c: any) => c.name)).toEqual(['Customer', 'VipCustomer']);
      result = await h.list_concepts.cb({ ontologyId: ONTOLOGY_ID, query: 'vip customer' }, {});
      expect(result.structuredContent.concepts.map((c: any) => c.name)).toEqual(['VipCustomer']);
      result = await h.list_concepts.cb({ ontologyId: ONTOLOGY_ID, domain: 'Nope' }, {});
      expect(result.structuredContent).toEqual(expect.objectContaining({ concepts: [], total: 0, nextCursor: null }));
      expect(result.content[0].text).toMatch(/^No concepts match\./);
    });

    it('pages with limit and nextCursor until the last page', async () => {
      const h = register();
      const seen: string[] = [];
      let cursor: string | undefined;
      let pages = 0;
      do {
        const result = await h.list_concepts.cb({ ontologyId: ONTOLOGY_ID, limit: 2, cursor }, {});
        expect(result.isError).toBeUndefined();
        expect(result.structuredContent.concepts.length).toBeLessThanOrEqual(2);
        expect(result.structuredContent.total).toBe(5);
        seen.push(...result.structuredContent.concepts.map((c: any) => c.name));
        cursor = result.structuredContent.nextCursor ?? undefined;
        pages += 1;
      } while (cursor && pages < 10);
      expect(pages).toBe(3);
      expect(seen).toEqual(SAMPLE_CONCEPTS.map((c) => c.name));
    });

    it('refuses a cursor it did not issue', async () => {
      const result = await register().list_concepts.cb({ ontologyId: ONTOLOGY_ID, cursor: 'not-a-cursor' }, {});
      expect(result.isError).toBe(true);
      expect(result.content[0].text).toMatch(/^invalid_cursor:/);
      expect(metrics.toolCalled).toHaveBeenCalledWith('list_concepts', 'error');
    });

    it('returns not_found and ontology_not_ready like the other tools', async () => {
      prisma.ontology.findUnique.mockResolvedValueOnce(null);
      let result = await register().list_concepts.cb({ ontologyId: ONTOLOGY_ID }, {});
      expect(result.content[0].text).toMatch(/^not_found:/);
      prisma.ontology.findUnique.mockResolvedValueOnce({ id: ONTOLOGY_ID, status: 'creating' });
      result = await register().list_concepts.cb({ ontologyId: ONTOLOGY_ID }, {});
      expect(result.content[0].text).toMatch(/^ontology_not_ready:/);
      expect(businessRead.listConcepts).not.toHaveBeenCalled();
    });
  });

  describe('get_concept', () => {
    it('runs as the person the client acts for: a stale layer is embedded again (#990)', async () => {
      let context: unknown;
      businessRead.getConcept.mockImplementationOnce(async (_id: string, name: string) => {
        context = currentAiUsage();
        return describeConcept(layer, findConcept(layer, name));
      });
      const auth = makeMcpAuth();
      await register(auth).get_concept.cb({ ontologyId: ONTOLOGY_ID, name: 'Order' }, {});
      expect(context).toEqual({ userId: auth.userId, feature: 'ontology_build', sourceType: 'ontology', sourceId: ONTOLOGY_ID, countOnly: true });
    });

    it('returns the concept with sentences, hierarchy, identifiers, rules and status', async () => {
      const result = await register().get_concept.cb({ ontologyId: ONTOLOGY_ID, name: 'Order' }, {});
      expect(businessRead.getConcept).toHaveBeenCalledWith(ONTOLOGY_ID, 'Order');
      expect(result.structuredContent).toEqual({
        ontologyId: ONTOLOGY_ID,
        name: 'Order',
        displayName: 'Sales order',
        description: 'A request to buy one or more products.',
        domain: 'Sales',
        kindOf: [],
        identifiedBy: [],
        synonyms: [],
        attributes: [{ name: 'total', sentence: 'Order has total Decimal', valueType: 'Decimal' }],
        relationships: [
          {
            key: 'Order.placedBy',
            sentences: ['Order is placed by Customer', 'Customer places Order'],
            concepts: ['Customer'],
            multiplicity: 'ManyToOne',
            calculated: false,
          },
        ],
        rules: [],
        status: 'none',
        statusReason: 'no_object_mapping',
      });
    });

    it('returns status mapped with no reason for a mapped concept', async () => {
      const result = await register().get_concept.cb({ ontologyId: ONTOLOGY_ID, name: 'Product' }, {});
      expect(result.structuredContent.status).toBe('mapped');
      expect(result.structuredContent.statusReason).toBeNull();
    });

    it('includes flags with the relationships, and kinds, identifiers, synonyms and rules', async () => {
      let result = await register().get_concept.cb({ ontologyId: ONTOLOGY_ID, name: 'Customer' }, {});
      const c = result.structuredContent;
      expect(c.identifiedBy).toEqual(['Customer.customerId']);
      expect(c.synonyms).toEqual(['client', 'buyer']);
      expect(c.rules).toEqual(['Every Customer has exactly one email address.']);
      expect(c.attributes.map((a: any) => a.valueType)).toEqual(['Integer', 'EmailAddress']);
      expect(c.relationships).toEqual([
        { key: 'Customer.isActive', sentences: ['Customer is active'], concepts: [], multiplicity: null, calculated: false },
      ]);
      result = await register().get_concept.cb({ ontologyId: ONTOLOGY_ID, name: 'VipCustomer' }, {});
      expect(result.structuredContent.kindOf).toEqual(['Customer']);
    });

    it('trims a long description to 2,000 characters and sets truncated', async () => {
      const long = 'x'.repeat(5000);
      layer = makeBusinessLayer(ONTOLOGY_ID, [{ ...SAMPLE_CONCEPTS[2], description: long }]);
      const result = await register().get_concept.cb({ ontologyId: ONTOLOGY_ID, name: 'Product' }, {});
      expect(result.structuredContent.description).toHaveLength(CONCEPT_DESCRIPTION_LIMIT);
      expect(result.structuredContent.truncated).toBe(true);
      expect(prisma.auditEvent.create.mock.calls[0][0].data.meta).toEqual({
        tool: 'get_concept',
        clientId: 'client-abc',
        outcome: 'success',
      });
    });

    it('passes the derived status and reason through, and names the status in the text', async () => {
      const result = await register().get_concept.cb({ ontologyId: ONTOLOGY_ID, name: 'Order' }, {});
      expect(result.structuredContent.status).toBe('none');
      expect(result.structuredContent.statusReason).toBe('no_object_mapping');
      expect(result.content[0].text).toContain('status none');
    });

    it('returns not_found for an unknown concept', async () => {
      businessRead.getConcept.mockRejectedValueOnce(new NotFoundException('Concept "Nope" not found'));
      const result = await register().get_concept.cb({ ontologyId: ONTOLOGY_ID, name: 'Nope' }, {});
      expect(result.isError).toBe(true);
      expect(result.content[0].text).toBe('not_found: No concept has this name in the ontology. Use list_concepts.');
      expect(metrics.toolCalled).toHaveBeenCalledWith('get_concept', 'not_found');
    });
  });

  describe('helpers', () => {
    it('renders verbalization patterns as sentences', () => {
      expect(renderSentence('{Order} is placed by {Customer:buyer}')).toBe('Order is placed by Customer');
      expect(renderSentence('no placeholders')).toBe('no placeholders');
    });

    it('summarises to the first sentence, capped', () => {
      expect(summaryOf('First one. Second one.')).toBe('First one.');
      expect(summaryOf('')).toBe('');
      expect(summaryOf('y'.repeat(500))).toHaveLength(200);
    });

    it('trims descriptions only when longer than the limit', () => {
      expect(trimDescription('short')).toEqual({ text: 'short', truncated: false });
      expect(trimDescription(undefined)).toEqual({ text: '', truncated: false });
      expect(trimDescription('z'.repeat(2001))).toEqual({ text: `${'z'.repeat(1999)}…`, truncated: true });
    });

    it('round-trips cursors and rejects foreign ones', () => {
      expect(decodeCursor(encodeCursor(40))).toBe(40);
      expect(decodeCursor('abc')).toBeNull();
      expect(decodeCursor(Buffer.from('o:-1').toString('base64url'))).toBeNull();
    });

    it('conceptStatusOf reads the derived status (null for a value type)', () => {
      expect(conceptStatusOf(describeConcept(layer, findConcept(layer, 'Customer')))).toEqual({
        status: 'none',
        statusReason: 'no_object_mapping',
      });
      expect(conceptStatusOf(describeConcept(layer, findConcept(layer, 'Product')))).toEqual({
        status: 'mapped',
        statusReason: null,
      });
      expect(conceptStatusOf(describeConcept(layer, findConcept(layer, 'EmailAddress')))).toEqual({
        status: null,
        statusReason: null,
      });
    });
  });
});
