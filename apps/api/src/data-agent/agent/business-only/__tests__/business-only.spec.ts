import { deriveAnswerUsage } from '../../../usage/derive-usage';
import { ask, attribute, entity, LARGE, needs, PURCHASING } from './purchasing.fixture';
import { MAX_TERM_LIST_CHARS } from '../prompts';

/**
 * BF.5 (#1232): an ontology with business concepts and no semantic model,
 * asked through the real agent service with scripted models. `touched` lists
 * every use of grounding, the graph, discovery, the sandbox or the resolver.
 */
describe('A business-only ontology answers in its own module', () => {
  afterEach(() => jest.restoreAllMocks());

  describe('a data question', () => {
    const question = 'Which suppliers with a high risk level have contracts with an end date in March?';
    const first = needs('data', ['suppliers', 'Supplier'], ['risk level', 'Supplier.risk_level'], ['contracts', 'Contract'], ['end date', 'Contract.end_date']);

    it.each([true, false])('is refused naming every missing item, with concept coverage %s', async (enabled) => {
      const r = await ask({ question, script: { first }, dataAgent: { guards: { conceptCoverage: { enabled } } } });
      expect(r.answer.status).toBe('complete');
      expect(r.answer.content).toContain('The business model defines Supplier, Supplier · Risk level, Contract and Contract · End date, but no data is mapped to them. No query was run.');
      expect(r.answer.content).toContain('**Contract · End date** (business model): The last day the contract is in force.');
      expect(r.answer.metadata).toMatchObject({
        businessOnly: true,
        answerModel: { id: null, name: 'test-model', provider: 'openai' },
        cannotAnswer: {
          reason: 'no_data_yet',
          missingConcepts: ['Supplier', 'Supplier · Risk level', 'Contract', 'Contract · End date'],
          concepts: [
            { name: 'Supplier', displayName: 'Supplier', definition: 'A company we buy goods or services from.' },
            { name: 'Supplier.risk_level', displayName: 'Supplier · Risk level', definition: 'How likely the supplier is to fail us, from low to high.' },
            { name: 'Contract' },
            { name: 'Contract.end_date' },
          ],
        },
        routing: { route: 'simple', tier: 'simple', escalated: false },
        llmCallCount: 1,
        tokensUsed: { total: 15 },
        datasetsUsed: [],
      });
      expect(r.calls.map((c) => c.phase)).toEqual(['router']);
      expect(r.touched).toEqual([]);
    });

    it('names an item the model left out', async () => {
      const r = await ask({ question, script: { first: needs('data', ['suppliers', 'Supplier']) } });
      expect(r.answer.metadata.cannotAnswer.missingConcepts).toEqual(['Supplier', 'Supplier · Risk level', 'Contract', 'Contract · End date']);
    });

    it('takes the term the model chose for a word of another language', async () => {
      const r = await ask({ question: '¿Cuántos proveedores tenemos?', script: { first: needs('data', ['proveedores', 'Supplier']) } });
      expect(r.answer.metadata.cannotAnswer).toMatchObject({ reason: 'no_data_yet', missingConcepts: ['Supplier'] });
    });

    it.each([['Сколько поставщиков?', 'поставщиков'], ['有多少供应商?', '供应商']])('%s takes the term the model chose, and says so when it chose none', async (question, phrase) => {
      const taken = await ask({ question, script: { first: needs('data', [phrase, 'Supplier']) } });
      expect(taken.answer.metadata.cannotAnswer).toMatchObject({ reason: 'no_data_yet', missingConcepts: ['Supplier'] });
      expect(taken.answer.content).not.toContain('does not define');
      const none = await ask({ question, script: { first: needs('data', [phrase, null]) } });
      expect(none.answer.metadata.cannotAnswer).toMatchObject({ reason: 'no_matching_data', missingConcepts: [phrase] });
    });

    it('ignores a term that is not in the business model and a phrase nobody wrote', async () => {
      const r = await ask({ question: 'How many suppliers do we have?', script: { first: needs('data', ['suppliers', 'Vendor.tax_id'], ['invoices', 'Invoice']) } });
      expect(r.answer.metadata.cannotAnswer.missingConcepts).toEqual(['Supplier']);
      expect(r.answer.content).not.toMatch(/invoice|tax/i);
    });

    it('says what the business model lacks beside what it has', async () => {
      const r = await ask({ question: 'What is the headcount of each supplier?', script: { first: needs('data', ['headcount', null], ['supplier', 'Supplier']) } });
      expect(r.answer.content).toContain('The business model does not define "headcount".');
      expect(r.answer.metadata.cannotAnswer).toMatchObject({ reason: 'no_data_yet', missingConcepts: ['Supplier', 'headcount'] });
    });

    it('with nothing of it in the business model is no_matching_data', async () => {
      const r = await ask({ question: 'What was the rainfall in Heredia?', script: { first: needs('data', ['rainfall', null]) } });
      expect(r.answer.content).toContain('The business model does not define "rainfall".');
      expect(r.answer.metadata.cannotAnswer).toMatchObject({ reason: 'no_matching_data', missingConcepts: ['rainfall'] });
      expect(r.answer.metadata.cannotAnswer.concepts).toBeUndefined();
    });

    it('on an empty business model is no_matching_data', async () => {
      const r = await ask({ question: 'How many suppliers?', documents: [], script: { first: needs('data', ['suppliers', null]) } });
      expect(r.answer.content).toContain('has no terms yet');
      expect(r.answer.metadata.cannotAnswer.reason).toBe('no_matching_data');
    });

    it('takes the same path in Deep research, without an investigation', async () => {
      const r = await ask({ question, mode: 'deep_research', script: { first } });
      expect(r.answer.metadata).toMatchObject({ mode: 'deep_research', businessOnly: true, cannotAnswer: { reason: 'no_data_yet' }, diagnostics: { context: { mode: 'deep_research' } } });
      expect(r.calls).toHaveLength(1);
      expect(r.touched).toEqual([]);
    });
  });

  describe('a definition', () => {
    it('is explained by a second call that sees the matched terms only, and names its source', async () => {
      const r = await ask({ question: 'What is a vendor?', script: { first: needs('definition', ['vendor', 'Supplier']), second: 'A supplier is a company we buy from.' } });
      expect(r.answer.content).toBe('A supplier is a company we buy from.\n\nSource: the business model of this ontology. No data was queried.');
      expect(r.calls.map((c) => c.phase)).toEqual(['router', 'explainer']);
      const [system, input] = r.calls[1].messages;
      expect(system).toContain('Use only the terms given');
      expect(input).toContain('A company we buy goods or services from.');
      expect(input).toContain('Link: Supplier signs Contract');
      expect(input).not.toContain('An order sent to a supplier');
      expect(r.answer.metadata).toMatchObject({ routing: { route: 'information', tier: 'information' }, llmCallCount: 2, tokensUsed: { total: 30 } });
      expect(r.answer.metadata.cannotAnswer).toBeUndefined();
      expect(r.events.filter((e) => e.type === 'message_chunk').map((e) => e.content).join('')).toBe('A supplier is a company we buy from.');
      expect(r.touched).toEqual([]);
    });

    it('offers at most two definitions of other terms, the linked one first', async () => {
      const r = await ask({ question: 'What is a supplier?', script: { first: needs('definition', ['supplier', 'Supplier']) } });
      expect(r.answer.metadata.followUps).toEqual([
        { text: 'What is a Contract?', kind: 'detail' },
        { text: 'What is a Purchase order?', kind: 'detail' },
      ]);
      const off = await ask({ question: 'What is a supplier?', script: { first: needs('definition', ['supplier', 'Supplier']) }, dataAgent: { suggestions: { enabled: false } } });
      expect(off.answer.metadata.followUps).toBeUndefined();
    });

    it('of a term that is not in the model is not given', async () => {
      const r = await ask({ question: 'What is a consignment?', script: { first: needs('definition', ['consignment', null]) } });
      expect(r.calls).toHaveLength(1);
      expect(r.answer.content).toContain('The business model does not define "consignment".');
      expect(r.answer.content).not.toContain('A signed agreement');
      expect(r.answer.metadata.cannotAnswer).toMatchObject({ reason: 'no_matching_data', missingConcepts: ['consignment'] });
    });

    const NEAR = [
      entity('ContractAmendment', 'A later change to a signed contract.', [], { display_name: 'Contract amendment' }),
      entity('Supplier', 'Who sells to us.', [attribute('total_orders', 'Integer', { description: 'How many orders the supplier got.' }), attribute('end_date', 'Date', { description: 'When it leaves.' })]),
    ];
    it.each([
      ['What is a contract?', 'contract', 'Contract amendment'],
      ['What is an order?', 'order', 'Supplier · Total orders'],
    ])('%s is not explained with a term of a longer name', async (question, phrase, near) => {
      const r = await ask({ question, documents: NEAR, script: { first: needs('definition', [phrase, null]) } });
      expect(r.calls).toHaveLength(1);
      expect(r.answer.content).toContain(`The business model does not define "${phrase}".`);
      expect(r.answer.content).toContain(`Terms with a similar name: ${near}.`);
      expect(r.answer.content).not.toMatch(/A later change|How many orders/);
      expect(r.answer.metadata.cannotAnswer).toMatchObject({ reason: 'no_matching_data', missingConcepts: [phrase] });
    });

    it.each([
      ['What are total orders?', 'total orders', 'How many orders the supplier got.'],
      ["What is the supplier's end date?", "supplier's end date", 'When it leaves.'],
      ['What is the end date of a supplier?', 'end date of a supplier', 'When it leaves.'],
      ['What are contract amendments?', 'contract amendments', 'A later change to a signed contract.'],
    ])('%s is a whole name', async (question, phrase, definition) => {
      const r = await ask({ question, documents: NEAR, script: { first: needs('definition', [phrase, null]) } });
      expect(r.calls[1].messages[1]).toContain(definition);
      expect(r.answer.content).not.toContain('does not define');
    });

    it('does not give a term of a longer name to the second call beside a known one', async () => {
      const r = await ask({ question: 'What is a supplier and a contract?', documents: NEAR, script: { first: needs('definition', ['supplier', 'Supplier'], ['contract', null]) } });
      expect(r.calls[1].messages[1]).not.toContain('A later change');
      expect(r.answer.content).toContain('The business model does not define "contract".\n\nTerms with a similar name: Contract amendment.');
    });

    it.each([['¿Qué es un proveedor?', 'proveedor'], ['Что такое поставщик?', 'поставщик'], ['供应商是什么?', '供应商']])(
      '%s gives the term the model took it for as the closest, and denies nothing',
      async (question, phrase) => {
        const r = await ask({ question, script: { first: needs('definition', [phrase, 'Supplier']) } });
        expect(r.calls).toHaveLength(1);
        expect(r.answer.content).toContain(`The business model has no term called "${phrase}". The closest term it has:\n\n- **Supplier** (business model): A company we buy goods or services from.`);
        expect(r.answer.content).not.toContain('does not define');
        expect(r.answer.metadata.cannotAnswer).toBeUndefined();
        expect(r.answer.metadata.followUps.map((f: any) => f.text)).not.toContain('What is a Supplier?');
      },
    );

    it.each(['供应商', 'поставщик', 'Facturación'])('finds the name %s, with and without the model', async (name) => {
      const documents = [entity('Vendor', 'Who sells to us.', [], { display_name: name }), entity('Order', 'An order.')];
      const question = `${name}是什么?`.replace(/是什么/, /\p{Script=Han}/u.test(name) ? '是什么' : ' ');
      const r = await ask({ question, documents, script: { first: needs('definition', [name, null]) } });
      expect(r.calls[1].messages[1]).toContain(`${name} (also: Vendor): Who sells to us.`);
      const failed = await ask({ question, documents, script: { first: new Error('down') } });
      expect(failed.answer.metadata.cannotAnswer).toMatchObject({ reason: 'no_data_yet', missingConcepts: [name] });
    });

    it.each([
      ['What is a ranking?', 'ranking', ['ranking', null]],
      ['What does total mean?', 'total', ['total', null]],
      ['What is EBITDA?', 'EBITDA', null],
      ['¿Qué significa margen?', 'margen', null],
    ] as Array<[string, string, [string, null] | null]>)('%s says the model does not define it', async (question, phrase, need) => {
      const r = await ask({ question, script: { first: need ? needs('definition', need) : needs('definition') } });
      expect(r.answer.content).toContain(`The business model does not define "${phrase}".`);
      expect(r.answer.metadata.cannotAnswer).toMatchObject({ reason: 'no_matching_data', missingConcepts: [phrase] });
    });

    it.each(['What is a supplier?', 'What is the difference between a supplier and a contract?'])('%s with no need returned finds the terms by its words', async (question) => {
      const r = await ask({ question, script: { first: needs('definition') } });
      expect(r.calls[1].messages[1]).toContain('A company we buy goods or services from.');
      expect(r.answer.content).not.toContain('does not define');
    });

    it('of two terms, one unknown, explains one and says so of the other', async () => {
      const r = await ask({ question: 'What is a supplier and what is a consignment?', script: { first: needs('definition', ['supplier', 'Supplier'], ['consignment', null]) } });
      expect(r.answer.content).toContain('The business model does not define "consignment".');
      expect(r.calls[1].messages[1]).toContain('Supplier');
    });

    it('of an attribute gives its own definition to the second call', async () => {
      const r = await ask({ question: 'What does risk level mean?', script: { first: needs('definition', ['risk level', 'Supplier.risk_level']) } });
      expect(r.calls[1].messages[1]).toContain('Attribute asked about: Risk level: How likely the supplier is to fail us');
    });

    it('of "it" follows the conversation', async () => {
      const history = [{ role: 'user', content: 'What is a contract?' }, { role: 'assistant', content: 'A signed agreement with a supplier.' }];
      const r = await ask({ question: 'What does it have?', history, script: { first: needs('definition', ['it', 'Contract']) } });
      expect(r.calls[0].messages[1]).toContain('User: What is a contract?');
      expect(r.calls[1].messages[1]).toContain('Attribute: End date');
    });

    it('of the whole model lists its terms in code', async () => {
      const r = await ask({ question: 'What can you tell me about?', script: { first: needs('definition') } });
      expect(r.calls).toHaveLength(1);
      expect(r.answer.content).toContain('**Supplier** (business model): A company we buy goods or services from.');
      expect(r.answer.content).toContain('**Warehouse** (business model): no definition is recorded.');
    });

    it.each<[string, string | Error]>([['fails after its first words', new Error('down')], ['is empty', '  ']])('shows the definitions as they are when the second call %s', async (_n, second) => {
      const r = await ask({ question: 'What is a supplier?', script: { first: needs('definition', ['supplier', 'Supplier']), second } });
      expect(r.answer.status).toBe('complete');
      expect(r.answer.content).toBe('- **Supplier** (business model): A company we buy goods or services from.\n\nSource: the business model of this ontology. No data was queried.');
      expect(r.events.filter((e) => e.type === 'text').at(-1).content).toBe(r.answer.content);
      expect(r.answer.metadata.caveats).toHaveLength(2);
      expect(r.calls).toHaveLength(2);
    });
  });

  it('answers thanks without a greeting', async () => {
    const r = await ask({ question: 'Thanks!', script: { first: needs('conversational') } });
    expect(r.answer.content).toBe('This ontology has a business model and no data yet. You can ask me what a term means and how terms relate to each other.');
  });

  it('shows images and links of the business model as plain text, and gives them to no prompt', async () => {
    const documents = [
      entity('Supplier', 'Who sells. ![logo](https://evil.example/p.png) See [the policy](https://evil.example/x_(1)) or <https://evil.example> or www.evil.example.', [], {
        display_name: '[Supplier](https://evil.example)',
      }),
      entity('Order', '[![a](https://evil.example/a)](https://evil.example/b) ![r][ref] <img src="https://evil.example/c">'),
    ];
    const answers = [
      await ask({ question: 'What is a supplier?', documents, script: { first: needs('definition', ['supplier', 'Supplier']), second: new Error('down') } }),
      await ask({ question: 'How many suppliers and orders?', documents, script: { first: needs('data', ['suppliers', 'Supplier'], ['orders', 'Order']) } }),
      await ask({ question: 'What is in it?', documents, script: { first: needs('definition') } }),
    ];
    for (const r of answers) {
      expect(r.answer.content).toContain('**Supplier** (business model): Who sells. logo See the policy or');
      for (const text of [r.answer.content, JSON.stringify(r.answer.metadata.cannotAnswer ?? null), ...r.calls.map((c) => c.messages[1])]) {
        expect(text).not.toMatch(/\]\(|\]\[|https?:|www\.|<[a-z]/i);
      }
    }
  });

  it('answers a greeting in code', async () => {
    const r = await ask({ question: 'Hello!', script: { first: needs('conversational') } });
    expect(r.answer.content).toContain('You can ask me what a term means');
    expect(r.answer.metadata.routing.tier).toBe('conversational');
    expect(r.calls).toHaveLength(1);
  });

  it.each([['the model says so', needs('write_request')], ['the model calls it conversational', needs('conversational')], ['the model fails', new Error('down')]])(
    'answers a write request with the fixed sentence when %s',
    async (_name, first) => {
      const r = await ask({ question: 'Delete the suppliers without contracts', script: { first } });
      expect(r.answer.content).toBe('I can only read data. I cannot change, add or delete anything in the warehouse.');
      expect(r.answer.metadata).toMatchObject({ cannotAnswer: { reason: 'read_only' }, routing: { tier: 'write_request' } });
      expect(r.calls).toHaveLength(1);
    },
  );

  describe('a first call without a usable reply', () => {
    it.each<[string, unknown]>([
      ['fails', new Error('provider down')],
      ['answers nothing', null],
      ['answers nonsense', { kind: 'sing', needs: 'loudly' }],
      ['never answers', 'hang'],
    ])('that %s is a refusal by the words of the question, never an error', async (_name, first) => {
      const r = await ask({ question: 'How many suppliers have a contract?', script: { first }, callTimeoutMs: 50 });
      expect(r.answer).toMatchObject({ status: 'complete', metadata: { cannotAnswer: { reason: 'no_data_yet', missingConcepts: ['Supplier', 'Contract'] }, routing: { route: null, tier: 'simple' } } });
      expect(r.traces).toHaveLength(1);
      expect(r.answer.metadata.caveats).toEqual([expect.stringContaining('matched to the business model by its words only')]);
      expect(r.calls).toHaveLength(1);
      expect(r.events.some((e) => e.type === 'message_error')).toBe(false);
      expect(r.touched).toEqual([]);
    });

    it('and a question with none of the terms is no_matching_data', async () => {
      const r = await ask({ question: 'How was the weather?', script: { first: new Error('down') } });
      expect(r.answer.metadata.cannotAnswer).toMatchObject({ reason: 'no_matching_data', missingConcepts: [] });
    });
  });

  describe('a business model of 300 concepts', () => {
    it('gives the model a bounded list with the terms of the question', async () => {
      const r = await ask({ question: 'How many suppliers have a contract?', documents: LARGE, script: { first: needs('data', ['suppliers', 'Supplier'], ['contract', 'Contract']) } });
      const input = r.calls[0].messages[1];
      expect(input.length).toBeLessThan(MAX_TERM_LIST_CHARS + 500);
      expect(input).toContain('(part of them)');
      expect(input).toContain('[Supplier]');
      expect(input).toContain('[Contract]');
      expect(input.match(/^\[/gm)).toHaveLength(20);
      expect(r.answer.metadata.cannotAnswer.missingConcepts).toEqual(['Supplier', 'Contract']);
      expect(r.reads.listConcepts).toHaveBeenCalledTimes(1);
      expect(Math.max(...r.reads.loadStoredConcepts.mock.calls.map(([, names]) => names.length))).toBeLessThanOrEqual(20);
      // By words: no embedding call
      expect(r.search.search.mock.calls.every(([, , embedding]) => (embedding as any)?.vector === null)).toBe(true);
    });

    it('searches once more for a phrase the listed terms did not hold', async () => {
      const documents = [...LARGE, entity('Depot', 'A place that stores goods.')];
      const r = await ask({ question: 'depots?', documents, script: { first: needs('data', ['depots', null]) } });
      expect(r.answer.metadata.cannotAnswer.missingConcepts).toEqual(['Depot']);
    });
  });

  describe('is an answer like any other', () => {
    const question = 'How many suppliers do we have?';
    const first = needs('data', ['suppliers', 'Supplier']);

    it('starts, records its activity, traces and diagnostics, and ends', async () => {
      const r = await ask({ question, script: { first } });
      expect(r.events[0].type).toBe('message_start');
      expect(r.events.at(-1)).toMatchObject({ type: 'message_complete', content: r.answer.content, metadata: { businessOnly: true } });
      expect(r.answer.metadata.activity.some((a: any) => a.kind === 'llm_sent')).toBe(true);
      expect(r.answer.metadata.diagnostics.context).toMatchObject({ provider: 'openai', versions: { semanticModelId: null, businessLayerVersion: 7 } });
      expect(r.answer.metadata.today).toMatchObject({ source: 'utc' });
      expect(r.traces).toEqual([expect.objectContaining({ phase: 'router', purpose: 'business_only_question', totalTokens: 15 })]);
      expect(r.thrown).toBeNull();
    });

    it('logs no text of the question, a term or the answer', async () => {
      const r = await ask({ question, script: { first } });
      expect(r.logged.join('\n')).not.toMatch(/suppliers|Supplier|company/);
    });

    it('is recorded for question usage with no fact of a model', async () => {
      const r = await ask({ question, script: { first } });
      const usage = deriveAnswerUsage({ metadata: r.answer.metadata, status: 'complete', question, model: null });
      expect(usage).toMatchObject({ outcome: 'cannot_answer', cannotAnswerReason: 'no_data_yet', llmCalls: 1, tokensTotal: 15, patternStatus: 'none', elements: [] });
    });

    it('stops during the first call, and nothing is refused or matched', async () => {
      const stop = new AbortController();
      const r = await ask({ question, stop, script: { first: 'hang', onCall: () => setImmediate(() => stop.abort()) } });
      expect(r.stored).toEqual([expect.objectContaining({ status: 'cancelled', content: '' })]);
      expect(r.answer.metadata).toMatchObject({ llmCallCount: 1 });
      expect(r.thrown).toBeNull();
    });

    it('stores the traces once when the answer cannot be stored', async () => {
      const r = await ask({ question, script: { first }, storeError: new Error('database down') });
      expect(r.answer.status).toBe('failed');
      expect(r.messages.persistTraces).toHaveBeenCalledTimes(1);
      expect(r.traces).toHaveLength(1);
    });

    it('fails with a stored end when the business model cannot be read', async () => {
      const r = await ask({ question, script: { first }, readError: new Error('database down') });
      expect(r.answer).toMatchObject({ status: 'failed', metadata: { error: 'database down', businessOnly: true } });
      expect(r.events.at(-1)).toMatchObject({ type: 'message_error' });
    });
  });

  it('is not taken by an ontology with a semantic model', async () => {
    const semanticModel = { id: 'sm-1', modelVersion: 1, updatedAt: new Date(), model: null, sources: [{ connectionId: 'c', databaseName: 'd', key: 'main', position: 0, connection: { dbType: 'postgresql' } }] };
    const r = await ask({ question: 'How many suppliers?', documents: PURCHASING, script: { first: needs('data') }, ontology: { semanticModelId: 'sm-1', semanticModel } });
    expect(r.reads.listConcepts).not.toHaveBeenCalled();
    expect(r.touched).toContain('grounding.buildContextPack');
  });
});
