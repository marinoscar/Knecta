import type { ConversationMessage } from '../conversation-context';
import { resolveQuestion } from '../resolve-question';

/** #850: the question of a clarification reply, worked out in code. */
const user = (content: string): ConversationMessage => ({ role: 'user', content, status: 'complete' });
const answer = (content = 'An answer'): ConversationMessage => ({ role: 'assistant', content, status: 'complete' });
const asks = (...assumptions: string[]): ConversationMessage => ({
  role: 'assistant',
  content: 'I have a question',
  status: 'clarification_needed',
  metadata: { clarificationQuestions: assumptions.map((assumption, i) => ({ question: `Question ${i + 1}?`, assumption })) },
});

const Q = 'Which projects are over budget on actual cost?';

describe('resolveQuestion', () => {
  it('leaves a message that is not a reply unchanged', () => {
    const expected = { question: Q, original: null, reply: null, assumptions: [], rounds: 0, choice: null, shownOptions: [] };
    expect(resolveQuestion(Q, [])).toEqual(expected);
    expect(resolveQuestion(Q, [user(Q)])).toEqual(expected);
    expect(resolveQuestion(Q, [user('Earlier'), answer(), user(Q)])).toEqual(expected);
  });

  it('one round, answered: the original question and the reply', () => {
    const r = resolveQuestion('ship date', [user(Q), asks('order date'), user('ship date')]);
    expect(r).toEqual({
      question: `${Q}\n\nClarification: ship date`,
      original: Q,
      reply: { kind: 'answered', answer: 'ship date' },
      assumptions: [],
      rounds: 1,
      choice: null,
      shownOptions: [],
    });
  });

  it('F1: "Use your assumptions." keeps the original question and names the assumptions', () => {
    const r = resolveQuestion('Use your assumptions.', [
      user(Q),
      asks('Actual cost is posted cost', 'All open projects'),
      user('Use your assumptions.'),
    ]);
    expect(r).toEqual({
      question: `${Q}\n\nAssumptions to use: Actual cost is posted cost; All open projects`,
      original: Q,
      reply: { kind: 'proceeded', answer: '' },
      assumptions: ['Actual cost is posted cost', 'All open projects'],
      rounds: 1,
      choice: null,
      shownOptions: [],
    });
  });

  it('a bare "yes" to a yes or no question is the answer, never the opposite assumption', () => {
    const pending: ConversationMessage = {
      ...asks(),
      metadata: { clarificationQuestions: [{ question: 'Should cancelled orders be included?', assumption: 'They are left out' }] },
    };
    expect(resolveQuestion('Yes', [user(Q), pending, user('Yes')])).toMatchObject({
      question: `${Q}\n\nClarification: Yes`,
      reply: { kind: 'answered', answer: 'Yes' },
      assumptions: [],
    });
    expect(resolveQuestion('Yes, go ahead', [user(Q), pending, user('Yes, go ahead')])).toMatchObject({
      question: `${Q}\n\nAssumptions to use: They are left out`,
      reply: { kind: 'proceeded', answer: '' },
    });
  });

  it('reads the history the same with or without the latest message at its end', () => {
    const history = [user(Q), asks('order date')];
    expect(resolveQuestion('ship date', history)).toEqual(resolveQuestion('ship date', [...history, user('ship date')]));
  });

  it.each([
    ['the marker alone', 'Clarification: ship date'],
    ['the question and one marker', `${Q}\n\nClarification: ship date`],
  ])('an answer from the clarification card: %s', (_name, latest) => {
    expect(resolveQuestion(latest, [user(Q), asks('order date'), user(latest)]).question).toBe(`${Q}\n\nClarification: ship date`);
  });

  it.each([
    ['the marker alone', 'Proceed with these assumptions: order date'],
    ['the question and one marker', `${Q}\n\nProceed with these assumptions: order date`],
  ])('proceeding from the clarification card: %s', (_name, latest) => {
    const r = resolveQuestion(latest, [user(Q), asks('order date'), user(latest)]);
    expect(r.question).toBe(`${Q}\n\nAssumptions to use: order date`);
    expect(r.reply).toEqual({ kind: 'proceeded', answer: '' });
  });

  it('two rounds are one chain: the first question with the reply of every round', () => {
    const r = resolveQuestion('go ahead', [user(Q), asks('order date'), user('ship date'), asks('USD'), user('go ahead')]);
    expect(r).toEqual({
      question: `${Q}\n\nClarification: ship date\n\nAssumptions to use: USD`,
      original: Q,
      reply: { kind: 'proceeded', answer: '' },
      assumptions: ['USD'],
      rounds: 2,
      choice: null,
      shownOptions: [],
    });
  });

  it('the chain stops at an answer: an earlier clarification does not count', () => {
    const r = resolveQuestion('EUR', [user('Old'), asks('a'), user('b'), answer(), user(Q), asks('USD'), user('EUR')]);
    expect(r).toMatchObject({ original: Q, question: `${Q}\n\nClarification: EUR`, rounds: 1 });
  });

  it('strips the nested markers of an old chat', () => {
    const first = `${Q}\n\nClarification: ship date`;
    const second = `${first}\n\nProceed with these assumptions: USD`;
    const third = `${second}\n\nClarification: 2026`;
    const r = resolveQuestion(third, [user(Q), asks('order date'), user(first), asks('USD'), user(second), asks('2025'), user(third)]);
    expect(r).toMatchObject({
      question: `${Q}\n\nClarification: ship date\n\nAssumptions to use: USD\n\nClarification: 2026`,
      original: Q,
      reply: { kind: 'answered', answer: '2026' },
      rounds: 3,
      choice: null,
      shownOptions: [],
    });
    // The chain can also start at a message that already holds markers
    expect(resolveQuestion('EUR', [user(second), asks('USD'), user('EUR')])).toMatchObject({
      original: Q,
      question: `${Q}\n\nClarification: EUR`,
    });
  });

  it('takes the question from the reply when the history no longer holds it', () => {
    const latest = `${Q}\n\nClarification: ship date`;
    expect(resolveQuestion(latest, [asks('order date'), user(latest)])).toMatchObject({ original: Q, question: latest, rounds: 1 });
    expect(resolveQuestion('ship date', [asks('order date'), user('ship date')])).toEqual({
      question: 'ship date',
      original: null,
      reply: { kind: 'answered', answer: 'ship date' },
      assumptions: [],
      rounds: 1,
      choice: null,
      shownOptions: [],
    });
  });

  it('a clarification, then an unrelated question two turns later, is not a reply', () => {
    const latest = 'How many sites are there?';
    const r = resolveQuestion(latest, [user(Q), asks('order date'), user('ship date'), answer(), user(latest)]);
    expect(r).toEqual({ question: latest, original: null, reply: null, assumptions: [], rounds: 0, choice: null, shownOptions: [] });
  });

  it('a new question after a failed answer to a reply is not a reply', () => {
    // The failed answer is not in the history, so two user messages follow each other
    const latest = 'How many sites are there?';
    expect(resolveQuestion(latest, [user(Q), asks('order date'), user('ship date'), user(latest)]).reply).toBeNull();
  });

  it('a reply sent again after its answer failed is still the reply', () => {
    const question = `${Q}\n\nClarification: ship date`;
    expect(resolveQuestion('ship date', [user(Q), asks('order date'), user('ship date'), user('ship date')])).toMatchObject({ question, rounds: 1 });
    expect(resolveQuestion('Clarification: ship date', [user(Q), asks('order date'), user('due date'), user('Clarification: ship date')])).toMatchObject({
      question,
      rounds: 1,
      choice: null,
      shownOptions: [],
    });
  });

  it('"Investigate further" sends the text of an earlier reply again: every round counts', () => {
    const second = `${Q}\n\nClarification: EUR`;
    const r = resolveQuestion(second, [user(Q), asks('order date'), user('ship date'), asks('USD'), user(second), answer(), user(second)]);
    expect(r).toMatchObject({ original: Q, question: `${Q}\n\nClarification: ship date\n\nClarification: EUR`, rounds: 2 });
  });

  it('a marker with no clarification in the chat (a new MCP chat) changes nothing', () => {
    const latest = `${Q}\n\nClarification: ship date`;
    expect(resolveQuestion(latest, [user(latest)])).toMatchObject({ question: latest, reply: null, rounds: 0 });
  });
});

describe('resolveQuestion and the reading a reply picks (#961)', () => {
  const net = { label: 'Net revenue', interpretation: 'Revenue without cancelled orders' };
  const gross = { label: 'Gross revenue', interpretation: 'Revenue including cancelled orders' };
  const paid = { label: 'Paid revenue', interpretation: 'Revenue already paid' };
  const offers = (...options: Array<{ label: string; interpretation: string }>): ConversationMessage => ({
    role: 'assistant',
    content: 'I have a question',
    status: 'clarification_needed',
    metadata: { clarificationQuestions: [{ question: 'Which reading do you mean?', assumption: options[0].interpretation, options }] },
  });

  it('matches the card text to its option', () => {
    const latest = `${gross.label}: ${gross.interpretation}`;
    const r = resolveQuestion(latest, [user(Q), offers(net, gross), user(latest)]);
    expect(r.choice).toEqual({ option: gross, how: 'option' });
    expect(r.shownOptions).toEqual([net, gross]);
    expect(r.question).toBe(`${Q}\n\nClarification: ${latest}`);
  });

  it('rewrites a position as the reading it names', () => {
    const r = resolveQuestion('the second', [user(Q), offers(net, gross), user('the second')]);
    expect(r.choice).toEqual({ option: gross, how: 'ordinal' });
    expect(r.question).toBe(`${Q}\n\nClarification: ${gross.label}: ${gross.interpretation}`);
    expect(r.reply).toEqual({ kind: 'answered', answer: 'the second' });
  });

  it('takes the first option for "Use your assumptions."', () => {
    const r = resolveQuestion('Use your assumptions.', [user(Q), offers(net, gross), user('Use your assumptions.')]);
    expect(r.choice).toEqual({ option: net, how: 'proceed' });
    expect(r.question).toBe(`${Q}\n\nAssumptions to use: ${net.interpretation}`);
  });

  it('has no choice for free text, and keeps what was shown', () => {
    const r = resolveQuestion('only the north', [user(Q), offers(net, gross), user('only the north')]);
    expect(r.choice).toBeNull();
    expect(r.shownOptions).toEqual([net, gross]);
  });

  it('two rounds: the choice is that of the last reply, and every label shown is kept once', () => {
    const marked = { label: 'Net revenue (selected)', interpretation: 'again' };
    const r = resolveQuestion('2', [user(Q), offers(net, gross), user('only the north'), offers(marked, paid), user('2')]);
    expect(r.rounds).toBe(2);
    expect(r.choice).toEqual({ option: paid, how: 'ordinal' });
    expect(r.shownOptions).toEqual([net, gross, paid]);
    expect(r.question).toBe(`${Q}\n\nClarification: only the north\n\nClarification: ${paid.label}: ${paid.interpretation}`);
  });

  it('two rounds: a free last reply has no choice, whatever the first one picked', () => {
    const r = resolveQuestion('only the north', [user(Q), offers(net, gross), user('1'), offers(paid, gross), user('only the north')]);
    expect(r.choice).toBeNull();
    expect(r.shownOptions).toEqual([net, gross, paid]);
  });

  it('a Standard clarification has no options: nothing is chosen or shown', () => {
    for (const reply of ['1', 'the first', 'Use your assumptions.', 'ship date']) {
      const r = resolveQuestion(reply, [user(Q), asks('order date'), user(reply)]);
      expect(r).toMatchObject({ choice: null, shownOptions: [] });
    }
    expect(resolveQuestion('1', [user(Q), asks('order date'), user('1')]).question).toBe(`${Q}\n\nClarification: 1`);
  });
});

describe('resolveQuestion on a history longer than 10 messages (#1107)', () => {
  // Q, then six clarification rounds: 13 messages, the question first
  const chain: ConversationMessage[] = [user(Q)];
  for (let i = 1; i <= 6; i++) chain.push(asks(`assumption ${i}`), user(`reply ${i}`));
  const replies = [1, 2, 3, 4, 5, 6].map((i) => `Clarification: reply ${i}`);

  it('resolves a chain of 13 messages to its original question', () => {
    expect(chain).toHaveLength(13);
    expect(resolveQuestion('reply 6', chain)).toMatchObject({ original: Q, rounds: 6, question: [Q, ...replies].join('\n\n') });
  });

  it('loses the original question when only the last 10 messages are read', () => {
    const r = resolveQuestion('reply 6', chain.slice(-10));
    expect(r.original).toBeNull();
    expect(r.question).toBe('reply 6');
  });
});
