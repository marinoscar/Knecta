import type { UsableModel } from './model-access.service';
import { ModelChoiceService, ModelNotAvailableException, type ModelChoice } from './model-choice.service';

/**
 * Which model a question runs on (#1393). The order on a real database, with
 * two servers and all credentials, is in
 * `test/access-question-model.pg.integration.spec.ts`; here are the cases that
 * depend on how providers were stored before models could be chosen, and the
 * names of MCP.
 */
describe('ModelChoiceService', () => {
  const PERSON = { id: 'user-1', roles: ['contributor'] };
  const id = (n: number) => `00000000-0000-4000-8000-00000000000${n}`;
  const PROVIDER = '10000000-0000-4000-8000-000000000001';
  const usable = (n: number, name: string, over: Partial<UsableModel> = {}): UsableModel => ({
    id: id(n), name, description: null, provider: { id: PROVIDER, name: 'Main' }, isDefault: false, webSearch: false, ...over,
  });
  const STANDARD = usable(1, 'Standard', { isDefault: true });
  const FAST = usable(2, 'Fast');
  const chat = (over = {}) => ({ id: 'chat-1', llmModelId: null, lastModelName: null, llmProvider: null, ...over });
  const notice = (from: string, to: string) => ({ code: 'model_unavailable', from, to });

  interface World {
    models?: UsableModel[];
    settings?: object | null;
    providers?: { name: string; enabled?: boolean; modelsUpgradePending?: boolean; models?: string[] }[];
    lastAnswer?: object | null;
    environment?: Record<string, string>;
  }
  function service({ models = [STANDARD, FAST], settings = null, providers = [], lastAnswer = null, environment = {} }: World = {}) {
    const access = {
      usableModels: jest.fn().mockResolvedValue(models),
      mayUseModel: jest.fn(async (_person: unknown, wanted: string) => models.some((m) => m.id === wanted)),
    };
    const prisma = {
      userSettings: { findUnique: jest.fn().mockResolvedValue(settings) },
      llmProvider: {
        findMany: jest.fn().mockResolvedValue(
          providers.map(({ enabled = true, modelsUpgradePending = false, models: rows = [], name }) => ({ name, enabled, modelsUpgradePending, models: rows.map((r) => ({ id: r, enabled: true })) })),
        ),
      },
      dataChatMessage: { findFirst: jest.fn().mockResolvedValue(lastAnswer && { metadata: lastAnswer }) },
    };
    const config = { get: (key: string) => environment[key] };
    const choice = new ModelChoiceService(prisma as any, access as any, config as any);
    /** What a caller stores and returns. `lost`, for `noteDefault`, has its own tests. */
    const shown = ({ lost: _lost, ...rest }: ModelChoice): ModelChoice => rest;
    return {
      decide: async (...args: Parameters<ModelChoiceService['decide']>) => shown(await choice.decide(...args)),
      confirm: async (...args: Parameters<ModelChoiceService['confirm']>) => shown(await choice.confirm(...args)),
      named: choice.named.bind(choice),
      defaultModelIdOf: choice.defaultModelIdOf.bind(choice),
      usableModels: access.usableModels,
    };
  }

  describe('the order', () => {
    const everything = { settings: { value: {}, defaultModelId: FAST.id, defaultModelName: 'Fast' } };

    it('question, chat, person, platform', async () => {
      const s = service({ ...everything, models: [STANDARD, FAST, usable(3, 'Large'), usable(4, 'Small')] });
      const decided = async (over: object) => (await s.decide(PERSON, over)).model?.name;
      expect(await decided({ modelId: id(3), chat: chat({ llmModelId: id(4) }) })).toBe('Large');
      expect(await decided({ chat: chat({ llmModelId: id(4) }) })).toBe('Small');
      expect(await decided({ chat: chat() })).toBe('Fast');
      expect((await service().decide(PERSON)).model?.name).toBe('Standard');
    });

    it('a model that was named is never replaced', async () => {
      await expect(service(everything).decide(PERSON, { modelId: id(9), chat: chat({ llmModelId: FAST.id }) })).rejects.toBeInstanceOf(ModelNotAvailableException);
    });

    it('two that are lost: one notice, from the first', async () => {
      const s = service({ settings: { value: {}, defaultModelId: null, defaultModelName: 'Old default' } });
      expect(await s.decide(PERSON, { chat: chat({ lastModelName: 'Old last' }) })).toEqual({ model: { id: STANDARD.id, name: 'Standard' }, ref: null, notice: notice('Old last', 'Standard') });
    });

    it('nothing registered: the environment answers as before, without a notice', async () => {
      expect(await service({ models: [] }).decide(PERSON, { chat: chat() })).toEqual({ model: null, ref: null });
    });

    it('nothing registered any more: the notice names the model of the environment', async () => {
      const s = service({ models: [], environment: { 'llm.defaultProvider': 'openai', 'llm.openai.apiKey': 'k', 'llm.openai.model': 'env-model' } });
      expect(await s.decide(PERSON, { chat: chat({ lastModelName: 'Old' }) })).toEqual({ model: null, ref: null, notice: notice('Old', 'env-model') });
    });

    it('reads who may use what at every call', async () => {
      const s = service();
      await s.decide(PERSON);
      await s.decide(PERSON);
      expect(s.usableModels).toHaveBeenCalledTimes(2);
    });
  });

  describe('a provider stored before models could be chosen', () => {
    const legacy = (world: World, llmProvider = PROVIDER) => service(world).decide(PERSON, { chat: chat({ llmProvider }) });

    it('is its oldest model the person can use', async () => {
      expect(await legacy({ models: [STANDARD, usable(3, 'Third'), FAST], providers: [{ name: 'P', models: [id(8), FAST.id, id(3)] }] })).toEqual({ model: { id: FAST.id, name: 'Fast' }, ref: null });
    });

    it('has models, none of them for this person: the default, with the name of the provider or of the last answer', async () => {
      const providers = [{ name: 'Private account', models: [id(8)] }];
      expect((await legacy({ providers })).notice).toEqual(notice('Private account', 'Standard'));
      expect((await legacy({ providers, lastAnswer: { answerModel: { name: 'Its model' } } })).notice).toEqual(notice('Its model', 'Standard'));
    });

    it('waits for the upgrade, on a server that started before the other was done: it answers itself', async () => {
      expect(await legacy({ providers: [{ name: 'P', modelsUpgradePending: true }] })).toEqual({ model: null, ref: PROVIDER });
    });

    it('is on with no model at all: lost when a default is registered, itself when none is', async () => {
      expect((await legacy({ providers: [{ name: 'P' }] })).notice).toEqual(notice('P', 'Standard'));
      expect(await legacy({ models: [], providers: [{ name: 'P' }] })).toEqual({ model: null, ref: PROVIDER });
    });

    it('is off or deleted: lost; an id never falls back to a key in the environment', async () => {
      expect((await legacy({ providers: [{ name: 'P', enabled: false, modelsUpgradePending: true, models: [FAST.id] }] })).notice).toEqual(notice('P', 'Standard'));
      expect(await legacy({ models: [] })).toMatchObject({ model: null, ref: null, notice: { from: 'The earlier model' } });
    });

    it('is a type that only the environment has: the environment while nothing is registered', async () => {
      const environment = { 'llm.anthropic.apiKey': 'k' };
      expect(await legacy({ models: [], environment }, 'anthropic')).toEqual({ model: null, ref: 'anthropic' });
      expect(await legacy({ models: [] }, 'anthropic')).toMatchObject({ model: null, ref: null, notice: { from: 'The earlier model' } });
      expect((await legacy({}, 'anthropic')).model?.name).toBe('Standard');
    });

    it('as the default of a person: newer than the model beside it', async () => {
      const settings = { value: { defaultProvider: PROVIDER }, defaultModelId: id(3), defaultModelName: 'Third' };
      const s = service({ settings, models: [STANDARD, FAST, usable(3, 'Third')], providers: [{ name: 'P', models: [FAST.id] }] });
      expect((await s.decide(PERSON)).model?.name).toBe('Fast');
      expect(await s.defaultModelIdOf(PERSON, settings)).toBe(FAST.id);
    });
  });

  describe('before the answer starts', () => {
    it('keeps the stored one with its notice while the person can use it', async () => {
      const stored = { id: FAST.id, name: 'Fast then', notice: notice('Old', 'Fast then') as any };
      const s = service();
      expect(await s.confirm(PERSON, chat(), stored)).toEqual({ model: { id: FAST.id, name: 'Fast then' }, ref: null, notice: stored.notice });
      expect(s.usableModels).not.toHaveBeenCalled();
    });

    it('lost: decided without the chat, whose last model it is; the notice is about the lost one', async () => {
      const stored = { id: id(9), name: 'Gone', notice: notice('Older', 'Gone') as any };
      expect(await service().confirm(PERSON, chat({ llmModelId: id(9), lastModelName: 'Gone' }), stored)).toEqual({ model: { id: STANDARD.id, name: 'Standard' }, ref: null, notice: notice('Gone', 'Standard') });
    });

    it('taken with nothing registered: a notice stored with the question is not lost', async () => {
      const stored = { id: null, name: null, notice: notice('Gone', 'env-model') as any };
      expect(await service({ models: [] }).confirm(PERSON, chat(), stored)).toEqual({ model: null, ref: null, notice: notice('Gone', 'env-model') });
      expect((await service().confirm(PERSON, chat(), stored)).notice).toEqual(notice('Gone', 'Standard'));
    });

    it('nothing stored, by a server of the version before: decided now', async () => {
      expect((await service().confirm(PERSON, chat({ llmModelId: FAST.id }), null)).model?.name).toBe('Fast');
    });
  });

  describe('named by text', () => {
    const other = { provider: { id: id(7), name: 'Second' } };
    const named = (models: UsableModel[], text: string) => service({ models }).named(PERSON, text);

    it('an id, a name, a name in other letters, a name with its provider', async () => {
      for (const text of [FAST.id.toUpperCase(), 'Fast', ' fAST ', 'Fast (Main)']) expect(await named([STANDARD, FAST], text)).toEqual({ id: FAST.id });
    });

    it('the exact letters win over another case', async () => {
      expect(await named([FAST, usable(3, 'FAST', other)], 'FAST')).toEqual({ id: id(3) });
    });

    it('two of one name: never a guess, also when one is the default', async () => {
      const two = [{ ...FAST, isDefault: true }, usable(3, 'Fast', other)];
      expect(await named(two, 'fast')).toEqual({ problem: 'ambiguous', names: ['Fast (Main)', 'Fast (Second)'] });
      expect(await named(two, 'Fast (Second)')).toEqual({ id: id(3) });
      expect(await named([STANDARD, ...two], 'x')).toEqual({ problem: 'unknown', names: ['Standard', 'Fast (Main)', 'Fast (Second)'] });
    });

    it('names no part of a name', async () => {
      expect(await named([STANDARD, FAST], 'Stand')).toEqual({ problem: 'unknown', names: ['Standard', 'Fast'] });
      expect(await named([], 'Fast')).toEqual({ problem: 'unknown', names: [] });
    });
  });

  describe('a lost default is reported once', () => {
    interface Row { value: object; defaultModelId: string | null; defaultModelName: string | null; version: number }
    /** One person's settings, as the queries of the service change them; the conditions themselves run in the PostgreSQL spec. */
    function person(over: Partial<Row>, providers: { name: string; enabled?: boolean; models?: { id: string; enabled: boolean }[] }[] = []) {
      let row: Row = { value: {}, defaultModelId: null, defaultModelName: null, version: 3, ...over };
      const fits = (where: any): boolean =>
        Object.entries(where).every(([key, wanted]: [string, any]) =>
          key === 'userId' ? wanted === PERSON.id : key === 'OR' ? wanted.some(fits) : (row as any)[key] === wanted,
        );
      const updateMany = jest.fn(async ({ where, data }: any) => {
        if (fits(where)) row = { ...row, ...data };
      });
      const models = { usable: [STANDARD, FAST] };
      const prisma = {
        userSettings: { findUnique: jest.fn(async () => row), updateMany },
        llmProvider: { findMany: jest.fn(async () => providers.map((p) => ({ enabled: true, modelsUpgradePending: false, models: [], ...p }))) },
      };
      const access = { usableModels: async () => models.usable, mayUseModel: async (_p: unknown, wanted: string) => models.usable.some((m) => m.id === wanted) };
      const choice = new ModelChoiceService(prisma as any, access as any, { get: () => undefined } as any);
      const question = async (options: Parameters<ModelChoiceService['decide']>[1] = {}) => {
        const decided = await choice.decide(PERSON, options);
        await choice.noteDefault(PERSON.id, decided);
        return decided.notice?.from ?? null;
      };
      return { choice, question, models, updateMany, row: () => row, change: (next: Partial<Row>) => (row = { ...row, ...next }) };
    }

    it('then skipped silently, and reported again after it was back in use', async () => {
      const p = person({ defaultModelId: FAST.id, defaultModelName: 'Fast then' });
      p.models.usable = [STANDARD];
      expect([await p.question(), await p.question()]).toEqual(['Fast then', null]);
      expect(p.row()).toMatchObject({ defaultModelId: FAST.id, defaultModelName: null, version: 3 });
      p.models.usable = [STANDARD, FAST];
      expect((await p.choice.decide(PERSON)).model?.name).toBe('Fast');
      expect(await p.question()).toBeNull();
      expect(p.row().defaultModelName).toBe('Fast');
      p.models.usable = [STANDARD];
      expect([await p.question(), await p.question()]).toEqual(['Fast', null]);
    });

    it('comes back too when a question names it, as the web does', async () => {
      const p = person({ defaultModelId: FAST.id, defaultModelName: null });
      await p.question({ modelId: STANDARD.id });
      expect(p.row().defaultModelName).toBeNull();
      await p.question({ modelId: FAST.id });
      expect(p.row().defaultModelName).toBe('Fast');
    });

    it('deleted: nothing is left', async () => {
      const p = person({ defaultModelName: 'Gone' });
      expect([await p.question(), await p.question()]).toEqual(['Gone', null]);
      expect(p.row()).toMatchObject({ defaultModelId: null, defaultModelName: null });
    });

    it('a notice about another model of the chat does not count for it; one about the same model does', async () => {
      const p = person({ defaultModelId: id(8), defaultModelName: 'Mine' });
      expect(await p.question({ chat: chat({ llmModelId: id(9), lastModelName: 'Of the chat' }) })).toBe('Of the chat');
      expect(await p.question()).toBe('Mine');
      p.change({ defaultModelName: 'Mine' });
      expect(await p.question({ chat: chat({ llmModelId: id(8), lastModelName: 'Mine' }) })).toBe('Mine');
      expect(await p.question()).toBeNull();
    });

    it('lost between the question and its answer', async () => {
      const p = person({ defaultModelId: id(8), defaultModelName: 'Mine' });
      const choice = await p.choice.confirm(PERSON, chat(), { id: id(8), name: 'Mine' });
      expect(choice.notice).toEqual(notice('Mine', 'Standard'));
      await p.choice.noteDefault(PERSON.id, choice);
      expect(await p.question()).toBeNull();
    });

    it('a defaultProvider becomes the id of its model, and counts again when that is back', async () => {
      const providers = [{ name: 'Off', enabled: false, models: [{ id: id(8), enabled: false }, { id: id(5), enabled: true }] }];
      const p = person({ value: { theme: 'dark', defaultProvider: PROVIDER }, defaultModelId: FAST.id, defaultModelName: 'Fast' }, providers);
      expect([await p.question(), await p.question()]).toEqual(['Off', null]);
      expect(p.row()).toEqual({ value: { theme: 'dark' }, defaultModelId: id(5), defaultModelName: null, version: 3 });
      p.models.usable = [STANDARD, usable(5, 'Its model')];
      expect((await p.choice.decide(PERSON)).model?.name).toBe('Its model');
      // Written again by a server of the version before: read again
      p.change({ value: { defaultProvider: PROVIDER } });
      p.models.usable = [STANDARD];
      expect([await p.question(), await p.question()]).toEqual(['Off', null]);
    });

    it('a defaultProvider that was deleted leaves nothing; one changed meanwhile is kept', async () => {
      const p = person({ value: { defaultProvider: PROVIDER } });
      const decided = await p.choice.decide(PERSON);
      p.change({ value: { defaultProvider: 'openai' } });
      await p.choice.noteDefault(PERSON.id, decided);
      expect(p.row().value).toEqual({ defaultProvider: 'openai' });
      p.change({ value: { defaultProvider: PROVIDER } });
      expect([await p.question(), await p.question()]).toEqual(['The earlier model', null]);
      expect(p.row()).toMatchObject({ value: {}, defaultModelId: null, defaultModelName: null });
    });

    it('deciding alone writes nothing, and a write that fails does not fail the question', async () => {
      const p = person({ defaultModelId: id(8), defaultModelName: 'Mine' });
      await p.choice.decide(PERSON, { chat: chat() });
      expect(p.updateMany).not.toHaveBeenCalled();
      p.updateMany.mockRejectedValue(new Error('down'));
      expect(await p.question()).toBe('Mine');
    });
  });
});
