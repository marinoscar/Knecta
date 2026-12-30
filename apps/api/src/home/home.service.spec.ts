import { Logger } from '@nestjs/common';
import { openAccess } from '../../test/helpers/open-access';
import { hashSemanticModel } from '../semantic-models/utils/semantic-model-hash';
import { HomeService,
  HOME_MAX_ATTENTION,
  HOME_MAX_ONTOLOGIES,
  HOME_MAX_RECENT_CHATS,
  isOutOfDate,
  pickDefaultOntology,
  progressOf,
} from './home.service';

describe('home helpers', () => {
  describe('limit constants', () => {
    it('match the issue', () => {
      expect(HOME_MAX_ONTOLOGIES).toBe(20);
      expect(HOME_MAX_RECENT_CHATS).toBe(5);
      expect(HOME_MAX_ATTENTION).toBe(5);
    });
  });

  describe('isOutOfDate', () => {
    const model = { semantic_model: [{ name: 'm', datasets: [{ name: 'a' }] }] };

    it('is false when no hash was recorded', () => {
      expect(isOutOfDate(null, model)).toBe(false);
      expect(isOutOfDate('', model)).toBe(false);
    });

    it('is false when the hash matches the model now', () => {
      expect(isOutOfDate(hashSemanticModel(model), model)).toBe(false);
    });

    it('is true when the hash differs', () => {
      const changed = { semantic_model: [{ name: 'm', datasets: [{ name: 'a' }, { name: 'b' }] }] };
      expect(isOutOfDate(hashSemanticModel(model), changed)).toBe(true);
    });

    it('is true when the model is gone but a hash was recorded', () => {
      expect(isOutOfDate(hashSemanticModel(model), undefined)).toBe(true);
    });
  });

  describe('progressOf', () => {
    it('returns the stored counts', () => {
      expect(progressOf({ completedTables: 14, totalTables: 23 })).toEqual({ done: 14, total: 23 });
    });

    it('clamps done into 0..total', () => {
      expect(progressOf({ completedTables: 30, totalTables: 23 })).toEqual({ done: 23, total: 23 });
      expect(progressOf({ completedTables: -2, totalTables: 5 })).toEqual({ done: 0, total: 5 });
    });

    it.each([
      ['null', null],
      ['undefined', undefined],
      ['a string', 'x'],
      ['an empty object', {}],
      ['missing total', { completedTables: 1 }],
      ['zero total', { completedTables: 0, totalTables: 0 }],
      ['string counts', { completedTables: '1', totalTables: '2' }],
      ['NaN', { completedTables: NaN, totalTables: 3 }],
      ['Infinity', { completedTables: 1, totalTables: Infinity }],
    ])('returns null for %s (never a made-up percentage)', (_l, value) => {
      expect(progressOf(value)).toBeNull();
    });
  });

  describe('pickDefaultOntology', () => {
    const ontologies = [{ id: 'a' }, { id: 'b' }, { id: 'c' }];

    it('is null with no ontologies', () => {
      expect(pickDefaultOntology(null, [{ ontologyId: 'a' }])).toBeNull();
      expect(pickDefaultOntology([], [{ ontologyId: 'a' }])).toBeNull();
    });

    it('is the ontology of the most recent chat when still offered', () => {
      expect(pickDefaultOntology(ontologies, [{ ontologyId: 'c' }, { ontologyId: 'a' }])).toBe('c');
    });

    it('falls back on the first ontology when the chat ontology is not offered', () => {
      expect(pickDefaultOntology(ontologies, [{ ontologyId: 'gone' }])).toBe('a');
    });

    it('falls back on the first ontology without chats', () => {
      expect(pickDefaultOntology(ontologies, [])).toBe('a');
      expect(pickDefaultOntology(ontologies, null)).toBe('a');
    });
  });
});

describe('HomeService sections without permission', () => {
  const user = (permissions: string[]) => ({ id: 'u1', email: 'u@x.io', roles: [], permissions, isActive: true });
  const build = () => {
    const prisma: any = {
      dataConnection: { count: jest.fn().mockResolvedValue(1), findFirst: jest.fn().mockResolvedValue(null) },
      ontology: { count: jest.fn().mockResolvedValue(0), findMany: jest.fn().mockResolvedValue([]) },
      dataChat: { findMany: jest.fn().mockResolvedValue([]), groupBy: jest.fn().mockResolvedValue([]) },
      semanticModel: { count: jest.fn().mockResolvedValue(0), findMany: jest.fn().mockResolvedValue([]) },
      semanticModelRun: { findMany: jest.fn(), findFirst: jest.fn().mockResolvedValue(null) },
      ontologyConcept: { groupBy: jest.fn() },
    };
    const llm: any = { getEnabledProviders: jest.fn().mockResolvedValue([]) };
    const settings: any = {
      getSettings: jest.fn().mockResolvedValue({}),
      getAccessSettings: jest.fn().mockResolvedValue({ contributorsCreateConnections: false }),
    };
    return { prisma, llm, settings, service: new HomeService(prisma, llm, settings, { needingTreatment: jest.fn().mockResolvedValue([]) } as any, openAccess(prisma)) };
  };

  it('offers an ontology without data after those with data, and by default only when there is no other or it was used', async () => {
    const { prisma, service } = build();
    const row = (id: string, name: string, semanticModelId: string | null) => ({ id, name, description: null, semanticModelId, sourceModelHash: null });
    for (const [model, method] of [['ontologyBusinessModel', 'findMany'], ['dataAgentVerifiedQuery', 'groupBy'], ['ontologyFieldValueStat', 'groupBy']]) {
      prisma[model] = { [method]: jest.fn().mockResolvedValue([]) };
    }
    prisma.ontologyConcept.groupBy.mockResolvedValue([]);
    const summary = () => service.getSummary(user(['data_agent:read', 'ontologies:read']));

    prisma.ontology.findMany.mockResolvedValue([row('words', 'A glossary', null), row('data', 'Sales', 'sm-1')]);
    expect(await summary()).toMatchObject({ defaultOntologyId: 'data', ontologies: [{ id: 'data' }, { id: 'words' }], sectionErrors: [] });

    prisma.dataChat.groupBy.mockResolvedValue([{ ontologyId: 'words', _max: { updatedAt: new Date() } }]);
    expect((await summary()).defaultOntologyId).toBe('words');

    prisma.dataChat.groupBy.mockResolvedValue([]);
    prisma.ontology.findMany.mockResolvedValue([row('words', 'A glossary', null)]);
    expect((await summary()).defaultOntologyId).toBe('words');
  });

  it('a user with no permissions gets null sections, no attention and no queries on them', async () => {
    const { prisma, llm, service } = build();
    const res = await service.getSummary(user([]));
    expect(res.ontologies).toBeNull();
    expect(res.recentChats).toBeNull();
    expect(res.counts).toEqual({ connections: null, semanticModels: null, ontologies: null, dataImports: null });
    expect(res.canCreateConnections).toBe(false);
    expect(res.attention).toEqual([]);
    expect(res.defaultOntologyId).toBeNull();
    expect(res.sectionErrors).toEqual([]);
    expect(prisma.dataChat.findMany).not.toHaveBeenCalled();
    expect(llm.getEnabledProviders).not.toHaveBeenCalled();
  });

  it('data_agent:read alone gives recentChats but no ontologies', async () => {
    const { prisma, service } = build();
    const res = await service.getSummary(user(['data_agent:read']));
    expect(res.recentChats).toEqual([]);
    expect(res.ontologies).toBeNull();
    expect(prisma.dataChat.findMany).toHaveBeenCalledTimes(1);
  });

  it('llm_providers:write alone gives the no_llm_provider item', async () => {
    const { service } = build();
    const res = await service.getSummary(user(['llm_providers:write']));
    expect(res.attention).toEqual([{ kind: 'no_llm_provider', severity: 'error', entityId: null, entityName: null, at: null, count: null }]);
  });

  describe('who is offered to create a connection', () => {
    const may = async (service: HomeService, roles: string[], permissions: string[]) =>
      (await service.getSummary({ ...user(permissions), roles } as never)).canCreateConnections;

    it.each([
      ['a contributor, the switch off', false, ['contributor'], ['connections:write'], false],
      ['a contributor, the switch on', true, ['contributor'], ['connections:write'], true],
      ['a contributor without connections:write, the switch on', true, ['contributor'], ['connections:test'], false],
      ['a viewer, the switch off', false, ['viewer'], ['connections:write'], false],
      ['a viewer, the switch on', true, ['viewer'], ['connections:write'], false],
      ['an administrator, the switch off', false, ['admin'], ['connections:write'], true],
      ['an administrator, the switch on', true, ['admin'], ['connections:write'], true],
      ['an administrator without connections:write', true, ['admin'], [], false],
    ])('%s', async (_label, on, roles, permissions, expected) => {
      const { service, settings } = build();
      settings.getAccessSettings.mockResolvedValue({ contributorsCreateConnections: on });
      expect(await may(service, roles, permissions)).toBe(expected);
    });

    it('is false when the switch cannot be read, with the rest of the summary intact and no error text logged', async () => {
      const { prisma, service, settings } = build();
      settings.getAccessSettings.mockRejectedValue(new Error('connection to db.internal refused: secret detail'));
      const logged = ['log', 'warn', 'error', 'debug'].map((level) =>
        jest.spyOn(Logger.prototype, level as 'log').mockImplementation(() => undefined),
      );
      try {
        const res = await service.getSummary({ ...user(['connections:write', 'connections:read', 'data_agent:read']), roles: ['contributor'] } as never);

        expect(res.canCreateConnections).toBe(false);
        expect(res.sectionErrors).toEqual([]);
        expect(res.recentChats).toEqual([]);
        expect(res.counts?.connections).toBe(1);
        expect(prisma.dataChat.findMany).toHaveBeenCalledTimes(1);
        const lines = logged.flatMap((spy) => spy.mock.calls.map((call) => call.map(String).join(' ')));
        expect(lines.some((line) => line.includes('the connection switch could not be read (Error)'))).toBe(true);
        expect(lines.join('\n')).not.toContain('secret detail');
      } finally {
        logged.forEach((spy) => spy.mockRestore());
      }
    });

    it('does not ask the switch for an administrator', async () => {
      const { service, settings } = build();
      settings.getAccessSettings.mockRejectedValue(new Error('down'));
      expect(await may(service, ['admin'], ['connections:write'])).toBe(true);
      expect(settings.getAccessSettings).not.toHaveBeenCalled();
    });
  });
});
