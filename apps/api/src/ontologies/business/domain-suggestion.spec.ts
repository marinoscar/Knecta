import { buildConceptDomainsPrompt, sanitiseConceptDomainSuggestion, suggestConceptDomains } from './domain-suggestion';

const NAMES = ['Order', 'Customer', 'Product', 'Region'];
const out = (domains: any[], unassigned: string[] = []) => ({ domains, unassigned });
const d = (name: string, ...concepts: string[]) => ({ name, concepts: concepts.map((c) => ({ name: c, reason: `why ${c}` })) });

describe('sanitiseConceptDomainSuggestion (SMQ.20)', () => {
  it('keeps known concepts in the order of the concept list and flags new domains', () => {
    const r = sanitiseConceptDomainSuggestion(out([d('Sales', 'Customer', 'Order')]), NAMES, ['Catalog'], 12);
    expect(r).toEqual({
      ok: true,
      dropped: 0,
      suggestions: [
        { concept: 'Order', domain: 'Sales', reason: 'why Order', newDomain: true },
        { concept: 'Customer', domain: 'Sales', reason: 'why Customer', newDomain: true },
      ],
    });
  });

  it('forgives letter case in concept names and uses the spelling of an existing domain', () => {
    const r = sanitiseConceptDomainSuggestion(out([d('catalog', 'product')]), NAMES, ['Catalog'], 12);
    expect(r).toMatchObject({ ok: true, suggestions: [{ concept: 'Product', domain: 'Catalog', newDomain: false }] });
  });

  it('drops unknown names and repeats, in a domain or in unassigned, and counts each', () => {
    const r = sanitiseConceptDomainSuggestion(out([d('A', 'Order', 'Ghost'), d('B', 'Order', 'Region')], ['Nope', 'Customer']), NAMES, [], 12) as any;
    expect(r.suggestions.map((s: any) => [s.concept, s.domain])).toEqual([['Order', 'A'], ['Region', 'B']]);
    expect(r.dropped).toBe(3);
  });

  it('a domain named "Unassigned" or empty places nothing (its concepts count as dropped); a name over 60 characters is cut to 60', () => {
    const r = sanitiseConceptDomainSuggestion(out([d('unassigned', 'Order'), d('  ', 'Customer'), d('x'.repeat(61).replace(/x/g, 'y'), 'Product')]), NAMES, [], 12) as any;
    // a 61 character name is cut to 60 first, so that one places its concept
    expect(r.suggestions.map((s: any) => s.concept)).toEqual(['Product']);
    expect(r.suggestions[0].domain).toHaveLength(60);
    expect(r.dropped).toBe(2);
  });

  it('two new names that differ only by letter case are one domain', () => {
    const r = sanitiseConceptDomainSuggestion(out([d('Sales', 'Order'), d('SALES', 'Customer')]), NAMES, [], 12) as any;
    expect(new Set(r.suggestions.map((s: any) => s.domain))).toEqual(new Set(['Sales']));
  });

  it('dissolves the smallest new domains beyond max minus the existing ones, and counts their concepts', () => {
    const r = sanitiseConceptDomainSuggestion(out([d('Small', 'Region'), d('Big', 'Order', 'Customer')]), NAMES, ['Catalog'], 2) as any;
    expect(r.suggestions.map((s: any) => s.domain)).toEqual(['Big', 'Big']);
    expect(r.dropped).toBe(1);
    const none = sanitiseConceptDomainSuggestion(out([d('New', 'Order')]), NAMES, ['A', 'B', 'C'], 2) as any;
    expect(none.suggestions).toEqual([]);
    expect(none.dropped).toBe(1);
  });

  it('cuts a reason to 200 characters and puts it on one line', () => {
    const r = sanitiseConceptDomainSuggestion(out([{ name: 'A', concepts: [{ name: 'Order', reason: `line one\n${'z'.repeat(400)}` }] }]), NAMES, [], 12) as any;
    expect(r.suggestions[0].reason).toHaveLength(200);
    expect(r.suggestions[0].reason).not.toContain('\n');
  });

  it('is not ok for an answer that does not match the schema', () => {
    expect(sanitiseConceptDomainSuggestion({ domains: 'x' }, NAMES, [], 12)).toMatchObject({ ok: false });
    expect(sanitiseConceptDomainSuggestion(null, NAMES, [], 12)).toMatchObject({ ok: false });
  });
});

describe('buildConceptDomainsPrompt', () => {
  it('lists names, display names, first sentences, parents and links, and the retry error', () => {
    const p = buildConceptDomainsPrompt({
      ontologyName: 'Retail',
      concepts: [{ name: 'Order', displayName: 'Customer order', description: `${'A'.repeat(200)}`, parent: 'Document' }],
      links: [{ from: 'Order', to: 'Customer' }],
      existingDomains: [{ name: 'Sales', members: ['a', 'b', 'c', 'd', 'e', 'f', 'g'] }],
      max: 6,
      previousError: 'domains.0.name: Required',
    });
    expect(p).toContain('- Order | "Customer order" | kind of: Document');
    expect(p).toContain('- Order -> Customer');
    expect(p).toContain('- Sales (a, b, c, d, e)'); // five members at most
    expect(p).not.toContain('f, g');
    expect(p).toContain('at most 6 domains in total');
    expect(p).toContain('domains.0.name: Required');
    expect(p.split('\n').find((l) => l.startsWith('  A'))!.trim()).toHaveLength(160);
  });
});

describe('suggestConceptDomains', () => {
  const params = { ontologyName: 'R', concepts: [{ name: 'Order' }], links: [], existingDomains: [], max: 6 };
  const llm = (...results: Array<unknown>) => {
    const invoke = jest.fn();
    for (const r of results) r instanceof Error ? invoke.mockRejectedValueOnce(r) : invoke.mockResolvedValueOnce(r);
    return { model: { withStructuredOutput: () => ({ invoke }) } as any, invoke };
  };

  it('never throws: an empty answer object is retried, then a fallback', async () => {
    const { model, invoke } = llm({ parsed: null, raw: { content: 'not json' } }, { parsed: null, raw: { content: '' } });
    const r = await suggestConceptDomains(model, params);
    expect(r).toMatchObject({ suggestions: [], fallback: 'invalid_response', calls: 2 });
    expect(invoke).toHaveBeenCalledTimes(2);
  });

  it('a model without tool calling falls back to plain text with JSON', async () => {
    const invoke = jest.fn().mockResolvedValue({ content: JSON.stringify(out([d('Sales', 'Order')])), usage_metadata: { input_tokens: 5, output_tokens: 7 } });
    const r = await suggestConceptDomains({ withStructuredOutput: () => { throw new Error('unsupported'); }, invoke } as any, params);
    expect(r).toMatchObject({ calls: 1, usage: { prompt: 5, completion: 7 }, suggestions: [{ concept: 'Order', domain: 'Sales' }] });
  });

  it('a provider error on both tries is llm_error', async () => {
    const { model } = llm(new Error('x'), new Error('y'));
    expect(await suggestConceptDomains(model, params)).toMatchObject({ fallback: 'llm_error', calls: 2, suggestions: [] });
  });
});
