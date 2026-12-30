/**
 * SMQ.19 (#482): the domains service (read, replace in one validated write,
 * suggest without writing) over the in-memory Prisma of the element specs.
 */
import { HttpException } from '@nestjs/common';
import { SemanticModelDomainsService, planDomainChange, domainsView } from '../semantic-model-domains.service';
import { createFakePrisma } from '../../elements/__tests__/fake-prisma';
import { shopModel } from '../../elements/__tests__/fixtures';
import { checkOssieDocument } from '../../agent/osi/ossie-document';
import { validateAndFixModel } from '../../agent/validation/structural-validator';
import { validateOssieDocument } from '../../agent/osi/ossie-schema-validator';
import { hashSemanticModel } from '../../utils/semantic-model-hash';
import { DomainEntry, readDomains, writeDomains } from '../domain-document';
import type { PutDomainsBody } from '../../dto/domains.dto';
import { asAdmin } from '../../../../test/helpers/people';

const USER = '00000000-0000-4000-8000-000000000001';
const entry = (name: string, extra: Partial<DomainEntry> = {}): DomainEntry => ({ name, description: `${name} desc`, origin: 'ai', status: 'suggested', ...extra });
const put = (domains: PutDomainsBody['domains'], assignments: PutDomainsBody['assignments'] = []): PutDomainsBody => ({ domains, assignments });

async function setup(withDomains = true, settings: unknown = {}) {
  const raw = shopModel();
  validateAndFixModel(raw);
  let doc: any = checkOssieDocument(raw).document;
  if (withDomains) {
    doc = writeDomains(doc, [entry('Sales'), entry('Ops', { origin: 'schema' })], {
      orders: { domain: 'Sales', reason: 'SECRET-REASON-TEXT' },
      customers: { domain: 'Sales' },
      notes: { domain: 'Ops' },
    });
  }
  const prisma = createFakePrisma();
  const model = await prisma.semanticModel.create({ data: { name: 'shop', model: doc, modelVersion: 1 } });
  const llmService: any = { resolveSemanticModelPhaseConfig: jest.fn(async () => ({ config: {} })), getChatModel: jest.fn() };
  const agentService: any = { resolveAgentConfig: jest.fn(async () => ({ provider: 'openai', agentConfig: {} })) };
  const settingsService: any = { getSettings: jest.fn(async () => ({ semanticModel: settings })) };
  const service = new SemanticModelDomainsService(prisma, llmService, settingsService, agentService);
  const id = model.id as string;
  return { prisma, service, id, llmService, agentService, settingsService, doc: () => prisma.models[0].model, version: () => prisma.models[0].modelVersion as number };
}

async function failure(p: Promise<unknown>) {
  try {
    await p;
  } catch (e) {
    if (e instanceof HttpException) return { status: e.getStatus(), body: e.getResponse() as any };
    throw e;
  }
  throw new Error('expected an HTTP error');
}

/** The model had no element rows: its first version gives it those of an older model (#1164), and the change of the domains touches none. */
function expectFirstRowsOnly(elements: any[]) {
  expect(elements.length).toBeGreaterThan(0);
  for (const e of elements) expect(e).toMatchObject({ origin: 'imported', reviewStatus: 'needs_review', checkStatus: 'not_checked', editedByUser: false, inModel: true });
}

describe('SemanticModelDomainsService (SMQ.19)', () => {
  describe('GET', () => {
    it('returns domains with dataset counts, the unassigned count and the version', async () => {
      const { service, id } = await setup();
      const v = await service.get(id);
      expect(v.modelVersion).toBe(1);
      expect(v.domains).toEqual([
        { ...entry('Sales'), datasetCount: 2 },
        { ...entry('Ops', { origin: 'schema' }), datasetCount: 1 },
      ]);
      expect(v.unassignedCount).toBe(0);
      expect(v.datasets.find((d) => d.name === 'orders')).toMatchObject({ domain: 'Sales', reason: 'SECRET-REASON-TEXT', schema: 'public', label: 'Orders' });
    });

    it('counts unassigned datasets and 404s for an unknown model', async () => {
      const { service, id } = await setup(false);
      expect(await service.get(id)).toMatchObject({ domains: [], unassignedCount: 3 });
      expect((await failure(service.get('00000000-0000-4000-8000-0000000000ff'))).status).toBe(404);
    });
  });

  describe('PUT', () => {
    it('428 without If-Match, 409 MODEL_VERSION_STALE for a stale one, and nothing changes', async () => {
      const { service, id, prisma, version } = await setup();
      const body = put([{ name: 'Sales' }, { name: 'Ops' }, { name: 'New' }]);
      expect((await failure(service.replace(id, body, undefined, asAdmin(USER)))).status).toBe(428);
      const stale = await failure(service.replace(id, body, 9, asAdmin(USER)));
      expect(stale.status).toBe(409);
      expect(stale.body.code).toBe('MODEL_VERSION_STALE');
      expect(version()).toBe(1);
      expect(prisma.audits).toHaveLength(0);
    });

    it('renames a domain with previousName and moves its datasets, bumping the version', async () => {
      const { service, id, doc, version } = await setup();
      const view = await service.replace(id, put([{ name: 'Revenue', previousName: 'Sales' }, { name: 'Ops' }]), 1, asAdmin(USER));
      expect(view.modelVersion).toBe(2);
      expect(version()).toBe(2);
      const s = readDomains(doc());
      expect(s.domains.map((d) => d.name)).toEqual(['Revenue', 'Ops']);
      expect(s.domains[0]).toMatchObject({ origin: 'ai', status: 'edited' });
      expect(s.assignments.orders).toEqual({ domain: 'Revenue', reason: 'SECRET-REASON-TEXT' });
      expect(s.assignments.customers.domain).toBe('Revenue');
      expect(view.domains.find((d) => d.name === 'Revenue')!.datasetCount).toBe(2);
    });

    it('removing a domain unassigns its datasets', async () => {
      const { service, id, doc } = await setup();
      await service.replace(id, put([{ name: 'Sales' }]), 1, asAdmin(USER));
      const s = readDomains(doc());
      expect(s.domains.map((d) => d.name)).toEqual(['Sales']);
      expect(s.assignments.notes).toEqual({ domain: null });
      expect(s.assignments.orders.domain).toBe('Sales');
    });

    it('merges: removes a domain and reassigns its datasets in the same body', async () => {
      const { service, id, doc } = await setup();
      const view = await service.replace(id, put([{ name: 'Sales' }], [{ dataset: 'notes', domain: 'Sales' }]), 1, asAdmin(USER));
      const s = readDomains(doc());
      expect(s.domains.map((d) => d.name)).toEqual(['Sales']);
      expect(s.assignments.notes).toEqual({ domain: 'Sales' });
      expect(view.domains[0].datasetCount).toBe(3);
    });

    it('moves a dataset and drops its old reason', async () => {
      const { service, id, doc } = await setup();
      await service.replace(id, put([{ name: 'Sales' }, { name: 'Ops' }], [{ dataset: 'orders', domain: 'ops' }]), 1, asAdmin(USER));
      expect(readDomains(doc()).assignments.orders).toEqual({ domain: 'Ops' });
    });

    it('stores the reason of an assignment, trimmed, and keeps none on a dataset set to no domain', async () => {
      const { service, id, doc, prisma } = await setup();
      const hash = hashSemanticModel(doc());
      await service.replace(
        id,
        put(
          [{ name: 'Sales' }, { name: 'Ops' }],
          [
            { dataset: 'orders', domain: 'Ops', reason: '  APPLIED-REASON-TEXT  ' },
            { dataset: 'customers', domain: 'Sales', reason: 'Same domain, new reason.' },
            { dataset: 'notes', domain: null, reason: 'ignored' },
          ],
        ),
        1,
        asAdmin(USER),
      );
      const s = readDomains(doc());
      expect(s.assignments.orders).toEqual({ domain: 'Ops', reason: 'APPLIED-REASON-TEXT' });
      expect(s.assignments.customers).toEqual({ domain: 'Sales', reason: 'Same domain, new reason.' });
      expect(s.assignments.notes).toEqual({ domain: null });
      // display-only: no hash change, no element changed; the audit holds no reason
      expect(hashSemanticModel(doc())).toBe(hash);
      expectFirstRowsOnly(prisma.elements);
      expect(prisma.audits).toHaveLength(1);
      expect(prisma.audits[0].meta).toMatchObject({ datasetsMoved: 2 });
      expect(JSON.stringify(prisma.audits[0])).not.toMatch(/APPLIED-REASON-TEXT|new reason|ignored/);
    });

    it('accepts a reason of 200 characters; a blank one counts as absent (the old reason stays on an unmoved dataset)', async () => {
      const { service, id, doc } = await setup();
      const long = 'r'.repeat(200);
      await service.replace(id, put([{ name: 'Sales' }, { name: 'Ops' }], [{ dataset: 'notes', domain: 'Ops', reason: long }, { dataset: 'orders', domain: 'Sales', reason: '   ' }]), 1, asAdmin(USER));
      const s = readDomains(doc());
      expect(s.assignments.notes).toEqual({ domain: 'Ops', reason: long });
      expect(s.assignments.orders).toEqual({ domain: 'Sales', reason: 'SECRET-REASON-TEXT' });
    });

    it("a new domain with `origin: 'ai'` is stored as origin `ai`, status `accepted`; an equal origin on an existing domain is ignored", async () => {
      const { service, id, doc, prisma } = await setup();
      const hash = hashSemanticModel(doc());
      await service.replace(
        id,
        put([{ name: 'Sales', origin: 'ai' }, { name: 'Ops', origin: 'schema' }, { name: 'Support', description: 'Help desk', origin: 'ai' }], [{ dataset: 'notes', domain: 'Support', reason: 'Notes are support cases.' }]),
        1,
        asAdmin(USER),
      );
      const s = readDomains(doc());
      expect(s.domains.find((d) => d.name === 'Support')).toEqual({ name: 'Support', description: 'Help desk', origin: 'ai', status: 'accepted' });
      expect(s.domains.find((d) => d.name === 'Sales')).toMatchObject({ origin: 'ai', status: 'suggested' });
      expect(s.domains.find((d) => d.name === 'Ops')).toMatchObject({ origin: 'schema', status: 'suggested' });
      expect(s.assignments.notes).toEqual({ domain: 'Support', reason: 'Notes are support cases.' });
      expect(hashSemanticModel(doc())).toBe(hash);
      expect(prisma.audits[0].meta).toMatchObject({ added: 1, accepted: 0, edited: 0, datasetsMoved: 1 });
      expect(Object.keys(prisma.audits[0].meta).sort()).toEqual(
        ['accepted', 'added', 'datasetsMoved', 'domains', 'edited', 'modelVersion', 'removed', 'renamed', 'semanticModelId'].sort(),
      );
    });

    it("`status: 'accepted'` accepts an unchanged suggested domain", async () => {
      const { service, id, doc } = await setup();
      await service.replace(id, put([{ name: 'Sales', status: 'accepted' }, { name: 'Ops' }]), 1, asAdmin(USER));
      const s = readDomains(doc());
      expect(s.domains.find((d) => d.name === 'Sales')).toMatchObject({ status: 'accepted', origin: 'ai' });
      expect(s.domains.find((d) => d.name === 'Ops')!.status).toBe('suggested');
    });

    it('a changed description makes the domain `edited`; a new domain is origin `user`, status `edited`', async () => {
      const { service, id, doc } = await setup();
      await service.replace(id, put([{ name: 'Sales', description: 'Changed' }, { name: 'Ops' }, { name: 'Brand new', description: 'N' }]), 1, asAdmin(USER));
      const s = readDomains(doc());
      expect(s.domains.find((d) => d.name === 'Sales')).toMatchObject({ status: 'edited', description: 'Changed' });
      expect(s.domains.find((d) => d.name === 'Brand new')).toMatchObject({ origin: 'user', status: 'edited', description: 'N' });
    });

    it('answers 422 DOMAINS_INVALID with problems and writes nothing', async () => {
      const { service, id, version, prisma } = await setup();
      const cases: PutDomainsBody[] = [
        put([{ name: 'A' }, { name: 'a' }]),
        put([{ name: '' }]),
        put([{ name: 'Sales' }, { name: 'Ops' }], [{ dataset: 'ghost', domain: 'Sales' }]),
        put([{ name: 'Sales' }], [{ dataset: 'orders', domain: 'Missing' }]),
        put([{ name: 'X', previousName: 'Nope' }]),
        put([{ name: 'Sales' }], [{ dataset: 'orders', domain: 'Sales' }, { dataset: 'orders', domain: null }]),
        // a reason over 200 characters
        put([{ name: 'Sales' }, { name: 'Ops' }], [{ dataset: 'orders', domain: 'Ops', reason: 'r'.repeat(201) }]),
        // a client may only give origin `ai`, and only to a new domain
        put([{ name: 'Sales' }, { name: 'Ops' }, { name: 'New', origin: 'user' }]),
        put([{ name: 'Sales' }, { name: 'Ops' }, { name: 'New', origin: 'schema' }]),
        put([{ name: 'Sales' }, { name: 'Ops' }, { name: 'New', origin: 'nonsense' }]),
        put([{ name: 'Sales' }, { name: 'Ops', origin: 'ai' }]),
        put([{ name: 'Revenue', previousName: 'Sales', origin: 'user' }, { name: 'Ops' }]),
      ];
      for (const body of cases) {
        const r = await failure(service.replace(id, body, 1, asAdmin(USER)));
        expect(r.status).toBe(422);
        expect(r.body.code).toBe('DOMAINS_INVALID');
        expect(r.body.problems.length).toBeGreaterThan(0);
        expect(r.body.problems[0]).toEqual({ pointer: expect.any(String), message: expect.any(String) });
      }
      expect(version()).toBe(1);
      expect(prisma.audits).toHaveLength(0);
    });

    it('a no-op PUT bumps no version and writes no audit', async () => {
      const { service, id, version, prisma } = await setup();
      const view = await service.replace(id, put([{ name: 'Sales' }, { name: 'Ops' }]), 1, asAdmin(USER));
      expect(view.modelVersion).toBe(1);
      expect(version()).toBe(1);
      expect(prisma.audits).toHaveLength(0);
    });

    it('audits semantic_model.domains_changed with ids and counts only', async () => {
      const { service, id, prisma } = await setup();
      await service.replace(id, put([{ name: 'Revenue', previousName: 'Sales', description: 'PRIVATE-DESCRIPTION' }], [{ dataset: 'notes', domain: 'Revenue' }]), 1, asAdmin(USER));
      expect(prisma.audits).toHaveLength(1);
      const a = prisma.audits[0];
      expect(a).toMatchObject({ action: 'semantic_model.domains_changed', targetType: 'semantic_model', targetId: id, actorUserId: USER });
      expect(a.meta).toMatchObject({ semanticModelId: id, modelVersion: 2, domains: 1, renamed: 1, removed: 1, datasetsMoved: 1 });
      for (const v of Object.values(a.meta)) expect(['string', 'number']).toContain(typeof v);
      expect(JSON.stringify(a)).not.toMatch(/PRIVATE-DESCRIPTION|SECRET-REASON-TEXT|Revenue/);
    });

    it('changes no hash and no element row, and the stored document still validates', async () => {
      const { service, id, doc, prisma } = await setup(false);
      const hash = hashSemanticModel(doc());
      await service.replace(id, put([{ name: 'Sales' }], [{ dataset: 'orders', domain: 'Sales' }]), 1, asAdmin(USER));
      expect(hashSemanticModel(doc())).toBe(hash);
      expectFirstRowsOnly(prisma.elements);
      expect(validateOssieDocument(doc()).valid).toBe(true);
      expect(prisma.models[0]).toMatchObject({ specValid: true });
    });
  });

  describe('POST suggest', () => {
    it('answers 409 LLM_NOT_CONFIGURED when no chat model can be built, and writes nothing', async () => {
      const { service, id, llmService, prisma, version } = await setup();
      llmService.getChatModel.mockRejectedValue(new Error('no provider'));
      const r = await failure(service.suggest(id, {}, asAdmin(USER)));
      expect(r.status).toBe(409);
      expect(r.body.code).toBe('LLM_NOT_CONFIGURED');
      expect(version()).toBe(1);
      expect(prisma.audits).toHaveLength(0);
    });

    it('is skipped (no model call) when domains.enabled is off', async () => {
      const { service, id, llmService } = await setup(true, { domains: { enabled: false } });
      const r = await service.suggest(id, {}, asAdmin(USER));
      expect(r.report).toMatchObject({ answer: 'skipped', skippedReason: 'domains_disabled' });
      expect(llmService.getChatModel).not.toHaveBeenCalled();
    });

    it('returns a suggestion with currentDomain and writes nothing to the model row', async () => {
      const { service, id, llmService, prisma, version } = await setup();
      const before = JSON.stringify(prisma.models[0]);
      const answer = {
        domains: [
          { name: 'sales', description: 'x', datasets: [{ name: 'orders', reason: 'r1' }, { name: 'customers', reason: 'r2' }] },
          { name: 'Support', description: 'y', datasets: [{ name: 'notes', reason: 'r3' }] },
        ],
        unassigned: [],
      };
      llmService.getChatModel.mockResolvedValue({ withStructuredOutput: () => ({ invoke: async () => ({ parsed: answer, raw: { content: '' } }) }) });
      const r: any = await service.suggest(id, {}, asAdmin(USER));
      expect(r.report).toMatchObject({ answer: 'suggested' });
      // an existing name is returned as that domain
      expect(r.domains.find((d: any) => d.name === 'Sales')).toMatchObject({ existing: true, datasetCount: 2 });
      expect(r.domains.find((d: any) => d.name === 'Support')).toMatchObject({ existing: false, origin: 'ai' });
      expect(r.datasets.find((d: any) => d.name === 'notes')).toMatchObject({ domain: 'Support', currentDomain: 'Ops', reason: 'r3' });
      expect(r.assignments).toHaveLength(3);
      // nothing was saved
      expect(JSON.stringify(prisma.models[0])).toBe(before);
      expect(version()).toBe(1);
      // the call itself is audited with counts only
      expect(prisma.audits).toHaveLength(1);
      expect(prisma.audits[0].action).toBe('semantic_model.domains_suggested');
      expect(JSON.stringify(prisma.audits[0])).not.toMatch(/r1|r3|SECRET-REASON-TEXT/);
    });

    it('rate limits to 10 per user per minute with 429 and retryAfterSeconds', async () => {
      const { service } = await setup();
      for (let i = 0; i < 10; i++) service.checkSuggestRateLimit(USER);
      const r = await failure(Promise.resolve().then(() => service.checkSuggestRateLimit(USER)));
      expect(r.status).toBe(429);
      expect(r.body.details.retryAfterSeconds).toBeGreaterThan(0);
      // another user is not limited
      expect(() => service.checkSuggestRateLimit('another-user')).not.toThrow();
    });
  });
});

describe('planDomainChange (SMQ.19)', () => {
  it('counts what changed', () => {
    const doc: any = writeDomains(
      (() => {
        const raw = shopModel();
        validateAndFixModel(raw);
        return checkOssieDocument(raw).document;
      })(),
      [entry('A'), entry('B'), entry('C')],
      { orders: { domain: 'A' }, customers: { domain: 'B' }, notes: { domain: 'C' } },
    );
    const change = planDomainChange(readDomains(doc), ['customers', 'orders', 'notes'], put([{ name: 'A2', previousName: 'A' }, { name: 'B', status: 'accepted' }, { name: 'D' }]));
    expect(change.problems).toEqual([]);
    expect(change.counts).toEqual({ domains: 3, added: 1, renamed: 1, removed: 1, accepted: 1, edited: 1, datasetsMoved: 0 });
    // a dataset unassigned only because its domain was removed is not counted as moved
    expect(change.assignments.notes).toEqual({ domain: null });
    expect(domainsView(doc, 3).domains).toHaveLength(3);
  });
});
