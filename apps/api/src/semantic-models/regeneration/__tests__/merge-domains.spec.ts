/**
 * SMQ.19 (#482): a regeneration never changes a domain or an assignment the
 * model already has; a new dataset gets a `suggested` one.
 */
import { Logger } from '@nestjs/common';
import { shopModel, field } from '../../elements/__tests__/fixtures';
import { definitionOf, extractElements } from '../../elements/element-document';
import { checkOssieDocument } from '../../agent/osi/ossie-document';
import { validateAndFixModel } from '../../agent/validation/structural-validator';
import { inlineKnectaDocument } from '../../agent/osi/knecta-extensions';
import { DomainEntry, readDomains, writeDomains } from '../../domains/domain-document';
import { mergeRegeneration } from '../merge-regeneration';
import { createSuggestDomainsNode } from '../../agent/nodes/suggest-domains';
import type { MergeRow } from '../regeneration-types';

const entry = (name: string, status: DomainEntry['status'] = 'suggested', origin: DomainEntry['origin'] = 'ai'): DomainEntry => ({
  name,
  description: `${name} desc`,
  origin,
  status,
});

/** The base of a regeneration: the stored document, Knecta values inline, domains kept. */
function base(): any {
  const raw = shopModel();
  validateAndFixModel(raw);
  const stored = writeDomains(checkOssieDocument(raw).document, [entry('Sales', 'accepted', 'user'), entry('Ops', 'edited')], {
    orders: { domain: 'Sales', reason: 'A person put it here.' },
    customers: { domain: 'Ops' },
  });
  return inlineKnectaDocument(stored, { keepDisplayOnly: true });
}

const rowsFor = (doc: unknown): MergeRow[] =>
  extractElements(doc).map((e, i) => ({ id: `r${i}`, kind: e.kind, key: e.key, origin: 'generated', reviewStatus: 'needs_review' as const, editedByUser: false, inModel: true }));

/** What a run of `orders` and a new `returns` table produced, with the domains the run suggested. */
function generated(domains: DomainEntry[], assignments: Record<string, { domain: string | null; reason?: string }>): any {
  const doc = {
    semantic_model: [
      {
        name: 'shop',
        datasets: [
          { name: 'orders', source: 'db.public.orders', label: 'Orders', description: 'Regenerated', primary_key: ['order_id'], ai_context: { synonyms: [] }, fields: [field('order_id')] },
          { name: 'returns', source: 'db.public.returns', label: 'Returns', primary_key: ['return_id'], ai_context: { synonyms: [] }, fields: [field('return_id')] },
        ],
        relationships: [],
        metrics: [],
      },
    ],
  };
  return writeDomains(doc, domains, assignments);
}

const scope = { datasets: ['orders', 'returns'], includeMetrics: false };

describe('regeneration keeps and adds domains (SMQ.19)', () => {
  it('keeps accepted and edited domain entries and the existing assignments unchanged', () => {
    const current = base();
    const gen = generated([entry('Other'), entry('Sales')], { orders: { domain: 'Other', reason: 'run says other' }, returns: { domain: 'Sales' } });
    const merge = mergeRegeneration({ current, rows: rowsFor(current), generated: gen, scope });
    const s = readDomains(merge.document);
    expect(s.domains.find((d) => d.name === 'Sales')).toEqual(entry('Sales', 'accepted', 'user'));
    expect(s.domains.find((d) => d.name === 'Ops')).toEqual(entry('Ops', 'edited'));
    // the run's suggestion for a dataset that had a domain is ignored
    expect(s.assignments.orders).toEqual({ domain: 'Sales', reason: 'A person put it here.' });
    expect(s.assignments.customers.domain).toBe('Ops');
    // and no domain of the run's list that nobody uses is added
    expect(s.domains.map((d) => d.name)).not.toContain('Other');
  });

  it('a replaced needs_review dataset keeps its domain', () => {
    const current = base();
    const merge = mergeRegeneration({ current, rows: rowsFor(current), generated: generated([], {}), scope });
    const orders = definitionOf(merge.document)!.datasets.find((d: any) => d.name === 'orders');
    expect(orders.description).toBe('Regenerated');
    expect(merge.replaced).toContain('dataset:orders');
    expect(readDomains(merge.document).assignments.orders).toEqual({ domain: 'Sales', reason: 'A person put it here.' });
  });

  it('gives a new dataset a suggested assignment, reusing an existing entry by name', () => {
    const current = base();
    const gen = generated([entry('sales', 'suggested')], { returns: { domain: 'sales', reason: 'Returns follow sales.' } });
    const merge = mergeRegeneration({ current, rows: rowsFor(current), generated: gen, scope });
    const s = readDomains(merge.document);
    expect(s.assignments.returns).toEqual({ domain: 'Sales', reason: 'Returns follow sales.' });
    expect(s.domains.filter((d) => d.name.toLowerCase() === 'sales')).toHaveLength(1);
    expect(s.domains.find((d) => d.name === 'Sales')!.status).toBe('accepted');
  });

  it('adds a new domain of the run as `suggested`', () => {
    const current = base();
    const gen = generated([entry('Fulfilment')], { returns: { domain: 'Fulfilment', reason: 'r' } });
    const s = readDomains(mergeRegeneration({ current, rows: rowsFor(current), generated: gen, scope }).document);
    expect(s.domains.find((d) => d.name === 'Fulfilment')).toMatchObject({ status: 'suggested', origin: 'ai' });
    expect(s.assignments.returns.domain).toBe('Fulfilment');
  });

  it('returns the document untouched when the run suggested no domain', () => {
    const raw = shopModel();
    validateAndFixModel(raw);
    const current = inlineKnectaDocument(checkOssieDocument(raw).document, { keepDisplayOnly: true });
    const merge = mergeRegeneration({ current, rows: rowsFor(current), generated: generated([], {}), scope });
    expect(readDomains(merge.document).domains).toEqual([]);
  });
});

describe('suggest_domains node in a regeneration (SMQ.19)', () => {
  const llm: any = { withStructuredOutput: jest.fn() };
  const service: any = { updateRunProgress: jest.fn().mockResolvedValue(undefined) };
  const node = () => createSuggestDomainsNode(llm, service, 'run-1', () => undefined, { enabled: true, max: 12 });
  const state = (datasets: any[], regeneration: any): any => ({
    datasets,
    relationships: [],
    selectedTables: [],
    failedTables: [],
    tokensUsed: { prompt: 0, completion: 0, total: 0 },
    sources: [{ key: 'shop', connectionId: 'c', databaseName: 'shop', dbType: 'postgresql' }],
    regeneration,
  });
  const ds = (name: string) => ({ name, source: `db.public.${name}`, label: name, fields: [] });

  beforeEach(() => {
    llm.withStructuredOutput.mockClear();
    jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
  });
  afterEach(() => jest.restoreAllMocks());

  it('skips with nothing_to_assign when every dataset in scope has a domain', async () => {
    const out: any = await node()(state([ds('orders'), ds('customers')], { base: base() }));
    expect(out.domainProposal.report).toMatchObject({ answer: 'skipped', skippedReason: 'nothing_to_assign' });
    expect(llm.withStructuredOutput).not.toHaveBeenCalled();
  });

  it('skips with model_has_no_domains when the model has none yet', async () => {
    const raw = shopModel();
    validateAndFixModel(raw);
    const plain = inlineKnectaDocument(checkOssieDocument(raw).document, { keepDisplayOnly: true });
    const out: any = await node()(state([ds('orders')], { base: plain }));
    expect(out.domainProposal.report).toMatchObject({ answer: 'skipped', skippedReason: 'model_has_no_domains' });
    expect(llm.withStructuredOutput).not.toHaveBeenCalled();
  });

  it('places only the dataset without a domain, into an existing domain by name', async () => {
    const invoke = jest.fn(async () => ({
      parsed: { domains: [{ name: 'ops', description: 'x', datasets: [{ name: 'notes', reason: 'Notes are operational.' }] }], unassigned: [] },
      raw: { content: '' },
    }));
    llm.withStructuredOutput.mockReturnValue({ invoke });
    const out: any = await node()(state([ds('orders'), ds('notes')], { base: base() }));
    expect(out.domainProposal.assignments).toEqual({ notes: { domain: 'Ops', reason: 'Notes are operational.' } });
    expect(out.domainProposal.domains).toEqual([]);
    expect(out.domainProposal.report).toMatchObject({ answer: 'suggested', suggested: 0 });
    // the prompt names the existing domains and lists only the dataset to place
    const messages = (invoke.mock.calls[0] as unknown as Array<Array<{ content: unknown }>>)[0];
    const prompt = messages.map((m) => String(m.content)).join('\n');
    expect(prompt).toContain('Domains the model already has');
    expect(prompt).toContain('## Datasets (1)');
  });

  it('is skipped with domains_disabled when the switch is off', async () => {
    const off = createSuggestDomainsNode(llm, service, 'run-1', () => undefined, { enabled: false, max: 12 });
    const out: any = await off(state([ds('orders')], null));
    expect(out.domainProposal.report).toMatchObject({ answer: 'skipped', skippedReason: 'domains_disabled' });
  });
});
