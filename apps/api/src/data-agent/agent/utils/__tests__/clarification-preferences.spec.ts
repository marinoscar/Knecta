import {
  clarificationOptionsOf,
  matchClarificationOption,
  normalizeOptionLabel,
  parseClarificationReply,
  preferencesFromClarification,
  sameOptionsAsShown,
} from '../clarification-preferences';

describe('parseClarificationReply', () => {
  it('classifies a "Proceed with these assumptions" reply as proceeded', () => {
    const r = parseClarificationReply(
      'Sales by month\n\nProceed with these assumptions: order date; USD',
    );
    expect(r).toEqual({ kind: 'proceeded', answer: '' });
  });

  it('matches the proceed marker case-insensitively and after whitespace', () => {
    const r = parseClarificationReply('Q\n  proceed with these assumptions: x');
    expect(r.kind).toBe('proceeded');
  });

  it('extracts the text after the Clarification marker', () => {
    const r = parseClarificationReply('Sales by month\n\nClarification: ship date');
    expect(r).toEqual({ kind: 'answered', answer: 'ship date' });
  });

  it('uses the text after the LAST Clarification marker', () => {
    const r = parseClarificationReply(
      'Q\n\nClarification: first\n\nClarification:   second  ',
    );
    expect(r).toEqual({ kind: 'answered', answer: 'second' });
  });

  it('treats a free reply without a marker as the answer', () => {
    const r = parseClarificationReply('  use ship date  ');
    expect(r).toEqual({ kind: 'answered', answer: 'use ship date' });
  });

  it('treats an empty answer after the marker as proceeded', () => {
    const r = parseClarificationReply('Q\n\nClarification:   ');
    expect(r).toEqual({ kind: 'proceeded', answer: '' });
  });

  it('treats an empty message as proceeded', () => {
    expect(parseClarificationReply('   ')).toEqual({ kind: 'proceeded', answer: '' });
  });

  // #850
  it('reads a marker with no question before it', () => {
    expect(parseClarificationReply('Clarification: ship date')).toEqual({ kind: 'answered', answer: 'ship date' });
    expect(parseClarificationReply('Proceed with these assumptions: x')).toEqual({ kind: 'proceeded', answer: '' });
  });

  it('the last of nested markers is the reply, whichever it is', () => {
    expect(parseClarificationReply('Q\n\nProceed with these assumptions: x\n\nClarification: y')).toEqual({ kind: 'answered', answer: 'y' });
    expect(parseClarificationReply('Q\n\nClarification: y\n\nProceed with these assumptions: x')).toEqual({ kind: 'proceeded', answer: '' });
  });

  it.each([
    'Use your assumptions.',
    'Q\n\nClarification: Use your assumptions.',
    'use the assumptions',
    'Go ahead!',
    'proceed',
    'Proceed with your assumptions',
    'your call',
    'Yes',
    'yes, please',
    'OK, go ahead',
    'Sí',
    'Sí, adelante',
    'Usa tus supuestos.',
    'continúa con esos supuestos, por favor',
    'Tú decides',
    'de acuerdo',
  ])('a short reply with no content of its own proceeds: %s', (message) => {
    expect(parseClarificationReply(message)).toEqual({ kind: 'proceeded', answer: '' });
  });

  it.each(['no', 'yes, the ship date', 'yes\nyes', '1. yes\n2. no', 'use your assumptions but in EUR', 'sites in Europe', 'sí, pero solo 2025', '2025'])(
    'a reply that says something is an answer: %s',
    (message) => {
      expect(parseClarificationReply(message)).toEqual({ kind: 'answered', answer: message });
    },
  );
});

describe('a bare agreement and the pending questions (#850)', () => {
  const ask = (...questions: string[]) => questions.map((question) => ({ question }));

  it.each([
    'Should cancelled orders be included?',
    'For revenue, should cancelled orders count?',
    'Do you mean gross revenue?',
    'Is "last year" the fiscal year?',
    '¿Debo incluir los pedidos cancelados?',
    '¿Es el año fiscal?',
    'Para los ingresos, ¿se deben incluir los pedidos cancelados?',
    '¿Los incluyo?',
  ])('answers a yes or no question: %s', (question) => {
    for (const reply of ['Yes', 'sí', 'OK', 'sure', 'Q\n\nClarification: yes']) {
      expect(parseClarificationReply(reply, ask(question)).kind).toBe('answered');
    }
    for (const reply of ['Use your assumptions.', 'go ahead', 'Yes, go ahead', 'Q\n\nProceed with these assumptions: x']) {
      expect(parseClarificationReply(reply, ask(question)).kind).toBe('proceeded');
    }
  });

  it.each(['Which date field?', 'What does "active" mean here?', '¿Qué fecha uso?', '¿Cuál es la moneda?', 'Issue date or due date?'])(
    'proceeds when no question takes yes or no: %s',
    (question) => {
      expect(parseClarificationReply('yes', ask(question))).toEqual({ kind: 'proceeded', answer: '' });
    },
  );

  it('one yes or no question among several is enough', () => {
    expect(parseClarificationReply('yes', ask('Which date field?', 'Are returns included?'))).toEqual({ kind: 'answered', answer: 'yes' });
  });
});

describe('preferencesFromClarification', () => {
  it('stores "yes", not the opposite assumption, for a yes or no question (#850)', () => {
    const questions = [{ question: 'Should cancelled orders be included?', assumption: 'They are left out' }];
    expect(preferencesFromClarification(questions, 'Yes')).toEqual([
      { key: 'Should cancelled orders be included?', value: 'Yes', source: 'auto_captured' },
    ]);
    expect(preferencesFromClarification(questions, 'Use your assumptions.')).toEqual([
      { key: 'Should cancelled orders be included?', value: 'They are left out', source: 'auto_assumed' },
    ]);
  });

  it('stores the assumptions for a bare "Use your assumptions." (#850)', () => {
    expect(preferencesFromClarification([{ question: 'Which date field?', assumption: 'order date' }], 'Use your assumptions.')).toEqual([
      { key: 'Which date field?', value: 'order date', source: 'auto_assumed' },
    ]);
  });

  const one = [{ question: 'Which date field?', assumption: 'order date' }];
  const many = [
    { question: 'Which date field?', assumption: 'order date' },
    { question: 'Which currency?', assumption: 'USD' },
    { question: 'Which region?', assumption: 'all' },
  ];

  it('stores the user answer, never the assumption, when they pick a different option', () => {
    const prefs = preferencesFromClarification(
      one,
      'Sales by month\n\nClarification: ship date',
    );
    expect(prefs).toEqual([
      { key: 'Which date field?', value: 'ship date', source: 'auto_captured' },
    ]);
    expect(prefs.some((p) => p.value === 'order date')).toBe(false);
  });

  it('stores the assumption with source auto_assumed when the user proceeds', () => {
    const prefs = preferencesFromClarification(
      many,
      'Q\n\nProceed with these assumptions: order date; USD; all',
    );
    expect(prefs).toEqual([
      { key: 'Which date field?', value: 'order date', source: 'auto_assumed' },
      { key: 'Which currency?', value: 'USD', source: 'auto_assumed' },
      { key: 'Which region?', value: 'all', source: 'auto_assumed' },
    ]);
  });

  it('skips questions with a blank assumption when proceeding', () => {
    const prefs = preferencesFromClarification(
      [
        { question: 'A?', assumption: '  ' },
        { question: 'B?', assumption: 'b' },
      ],
      'Q\n\nProceed with these assumptions: b',
    );
    expect(prefs).toEqual([{ key: 'B?', value: 'b', source: 'auto_assumed' }]);
  });

  it('captures a free reply without a marker for a single question', () => {
    expect(preferencesFromClarification(one, 'ship date')).toEqual([
      { key: 'Which date field?', value: 'ship date', source: 'auto_captured' },
    ]);
  });

  it('treats an empty answer as proceeded and stores assumptions', () => {
    const prefs = preferencesFromClarification(one, 'Q\n\nClarification: ');
    expect(prefs).toEqual([
      { key: 'Which date field?', value: 'order date', source: 'auto_assumed' },
    ]);
  });

  it('maps numbered answers by number to the questions', () => {
    const prefs = preferencesFromClarification(
      many,
      'Q\n\nClarification: 1. ship date\n2) EUR\n3. west',
    );
    expect(prefs).toEqual([
      { key: 'Which date field?', value: 'ship date', source: 'auto_captured' },
      { key: 'Which currency?', value: 'EUR', source: 'auto_captured' },
      { key: 'Which region?', value: 'west', source: 'auto_captured' },
    ]);
  });

  it('gives no preference to a question without a numbered line', () => {
    const prefs = preferencesFromClarification(many, 'Q\n\nClarification: 1. ship date\n3. west');
    expect(prefs).toEqual([
      { key: 'Which date field?', value: 'ship date', source: 'auto_captured' },
      { key: 'Which region?', value: 'west', source: 'auto_captured' },
    ]);
  });

  it('maps lines in order when the line count equals the question count', () => {
    const prefs = preferencesFromClarification(
      many,
      'Q\n\nClarification: ship date\nEUR\nwest',
    );
    expect(prefs.map((p) => p.value)).toEqual(['ship date', 'EUR', 'west']);
    expect(prefs.every((p) => p.source === 'auto_captured')).toBe(true);
  });

  it('ignores blank lines when counting lines', () => {
    const prefs = preferencesFromClarification(
      many,
      'Q\n\nClarification: ship date\n\nEUR\n\nwest',
    );
    expect(prefs.map((p) => p.value)).toEqual(['ship date', 'EUR', 'west']);
  });

  it('falls back to the whole answer for every question', () => {
    const prefs = preferencesFromClarification(many, 'Q\n\nClarification: ship date and EUR');
    expect(prefs).toEqual(
      many.map((q) => ({
        key: q.question,
        value: 'ship date and EUR',
        source: 'auto_captured',
      })),
    );
  });

  it('skips questions with a blank question text', () => {
    const prefs = preferencesFromClarification(
      [
        { question: '  ', assumption: 'x' },
        { question: 'Which currency?', assumption: 'USD' },
      ],
      'Q\n\nProceed with these assumptions: x; USD',
    );
    expect(prefs).toEqual([
      { key: 'Which currency?', value: 'USD', source: 'auto_assumed' },
    ]);
  });

  describe('a question that offers readings (#961)', () => {
    const options = [
      { label: 'Net revenue', interpretation: 'Revenue without cancelled orders' },
      { label: 'Gross revenue', interpretation: 'Revenue including cancelled orders' },
    ];
    const reading = { question: 'Which reading do you mean?', assumption: options[0].interpretation, options };

    it.each([
      'Use the first option.',
      'Gross revenue: Revenue including cancelled orders',
      'Q\n\nClarification: Gross revenue: Revenue including cancelled orders',
      'only the north region',
      'Use your assumptions.',
      'Q\n\nProceed with these assumptions: Revenue without cancelled orders',
    ])('stores nothing for the reply %j', (reply) => {
      expect(preferencesFromClarification([reading], reply)).toEqual([]);
    });

    it('still captures a question without options, or with an empty list', () => {
      const plain = { question: 'Which date field?', assumption: 'order date' };
      expect(preferencesFromClarification([plain], 'ship date')).toEqual([
        { key: 'Which date field?', value: 'ship date', source: 'auto_captured' },
      ]);
      expect(preferencesFromClarification([{ ...plain, options: [] } as typeof plain], 'ship date')).toEqual([
        { key: 'Which date field?', value: 'ship date', source: 'auto_captured' },
      ]);
    });

    it('keeps the other questions in their place', () => {
      const date = { question: 'Which date field?', assumption: 'order date' };
      const currency = { question: 'Which currency?', assumption: 'USD' };
      expect(preferencesFromClarification([date, reading, currency], '1. ship date\n2. the second\n3. EUR')).toEqual([
        { key: 'Which date field?', value: 'ship date', source: 'auto_captured' },
        { key: 'Which currency?', value: 'EUR', source: 'auto_captured' },
      ]);
      expect(preferencesFromClarification([date, reading, currency], 'ship date\nthe second\nEUR')).toEqual([
        { key: 'Which date field?', value: 'ship date', source: 'auto_captured' },
        { key: 'Which currency?', value: 'EUR', source: 'auto_captured' },
      ]);
      expect(preferencesFromClarification([date, reading], 'ship date and gross')).toEqual([
        { key: 'Which date field?', value: 'ship date and gross', source: 'auto_captured' },
      ]);
      expect(preferencesFromClarification([date, reading], 'go ahead')).toEqual([
        { key: 'Which date field?', value: 'order date', source: 'auto_assumed' },
      ]);
    });
  });

  it('returns an empty list for no questions', () => {
    expect(preferencesFromClarification([], 'Q\n\nClarification: x')).toEqual([]);
    expect(preferencesFromClarification([], 'Q\n\nProceed with these assumptions: x')).toEqual([]);
  });
});

describe('matchClarificationOption (#961)', () => {
  const net = { label: 'Net revenue', interpretation: 'Revenue without cancelled orders' };
  const gross = { label: 'Gross revenue', interpretation: 'Revenue including cancelled orders' };
  const paid = { label: 'Paid revenue', interpretation: 'Revenue already paid' };
  const options = [net, gross, paid];
  const questions = [{ question: 'Your question can be read in more than one way. Which reading do you mean?' }];
  const match = (reply: string, from = options) => matchClarificationOption(reply, from, questions);

  it.each([
    'Gross revenue: Revenue including cancelled orders',
    'Clarification: Gross revenue: Revenue including cancelled orders',
    'What was revenue per region?\n\nClarification: Gross revenue: Revenue including cancelled orders',
    'Revenue including cancelled orders',
    'revenue including cancelled orders.',
  ])('takes the text of the clarification card: %j', (reply) => {
    expect(match(reply)).toEqual({ option: gross, how: 'option' });
  });

  it.each([
    ['first', net],
    ['1', net],
    ['Use the first option.', net],
    ['option 2', gross],
    ['the second', gross],
    ['Second one, please', gross],
    ['Yes, the second', gross],
    ['Clarification: #3', paid],
    ['number 3', paid],
    ['number 2', gross],
    ['option no. 2', gross],
    ['option no 2', gross],
    ['Option No. 2, please', gross],
    ['opcion n 2', gross],
    ['no. 2', gross],
    ['No.2', gross],
    ['n° 2', gross],
    ['nº 2', gross],
    ['numero 3', paid],
    ['the last one', paid],
    ['la segunda', gross],
    ['usa la primera opcion', net],
  ])('takes a position: %j', (reply, option) => {
    expect(match(reply)).toEqual({ option, how: 'ordinal' });
  });

  it.each(['4', '0', 'option 9', 'the fourth', '#12', '2025'])('gives null for a position out of range: %j', (reply) => {
    expect(match(reply)).toBeNull();
  });

  it.each([
    'Gross revenue',
    'gross REVENUE',
    'Gross revenue.',
    'Gross revenue (selected)',
    'Gross revenue (chosen).',
  ])('takes a label: %j', (reply) => {
    expect(match(reply)).toEqual({ option: gross, how: 'option' });
  });

  it('takes a label the option marks as selected', () => {
    const marked = { label: 'Gross revenue (selected)', interpretation: 'x' };
    expect(match('gross revenue', [net, marked])).toEqual({ option: marked, how: 'option' });
  });

  it('gives null for a label two options share', () => {
    expect(match('Net revenue', [net, { label: 'net revenue', interpretation: 'another reading' }])).toBeNull();
  });

  it.each([
    'Use your assumptions.',
    'go ahead',
    'Yes',
    'Usa tus supuestos.',
    'Proceed with these assumptions: Revenue without cancelled orders',
    'What was revenue?\n\nProceed with these assumptions: Revenue without cancelled orders',
    '',
  ])('takes the first option for a reply that proceeds: %j', (reply) => {
    expect(match(reply)).toEqual({ option: net, how: 'proceed' });
  });

  it.each([
    'Only the stores of the north',
    'revenue in euros',
    'no',
    'not the first',
    'compare the first and the second',
    'the second quarter',
    'for 1 region only',
    'Show the numbers\nfor region 1',
    '1\n2',
    'Clarification: use your assumptions but in EUR',
  ])('gives null for free text: %j', (reply) => {
    expect(match(reply)).toBeNull();
  });

  // A rejection is not a pick: "no" and "n" count as "number" only with a mark or after the noun, before a digit
  it.each(['no one', 'No one.', 'no 2', 'none', 'no', 'no first', 'no, the second', 'n 2', 'no. second', 'option no one', 'no the 2'])(
    'does not read a rejection as a position: %j',
    (reply) => {
      expect(match(reply)).toBeNull();
    },
  );

  it('gives null without options', () => {
    for (const reply of ['1', 'Use your assumptions.', 'Net revenue']) {
      expect(match(reply, [])).toBeNull();
      expect(match(reply, [{ label: ' ', interpretation: 'x' }])).toBeNull();
    }
  });
});

describe('clarification options (#961)', () => {
  it('reads the options of the first question that has any, trimmed, and leaves out blank ones', () => {
    expect(
      clarificationOptionsOf([
        { question: 'a?' },
        { question: 'b?', options: [] },
        { question: 'c?', options: [{ label: ' Net ', interpretation: ' x ' }, { label: 'Gross', interpretation: '' }, null, { label: 3 }] },
        { question: 'd?', options: [{ label: 'Other', interpretation: 'y' }] },
      ]),
    ).toEqual([{ label: 'Net', interpretation: 'x' }]);
    expect(clarificationOptionsOf([{ question: 'Which date field?', assumption: 'order date' }])).toEqual([]);
  });

  it('compares labels without case, punctuation, accents and a selected mark', () => {
    expect(normalizeOptionLabel('  Net  Revenue (Selected): ')).toBe('net revenue');
    expect(normalizeOptionLabel('Ingreso n\u00e9to [elegido]')).toBe('ingreso neto');
    expect(normalizeOptionLabel('Revenue (paid)')).toBe('revenue paid');
  });

  it('says whether every reading was already shown', () => {
    const shown = [{ label: 'Net revenue' }, { label: 'Gross revenue' }];
    expect(sameOptionsAsShown([{ label: 'gross revenue (chosen)' }, { label: 'NET REVENUE' }], shown)).toBe(true);
    expect(sameOptionsAsShown([{ label: 'Net revenue' }], shown)).toBe(true);
    expect(sameOptionsAsShown([{ label: 'Net revenue' }, { label: 'Paid revenue' }], shown)).toBe(false);
    expect(sameOptionsAsShown([], shown)).toBe(false);
    expect(sameOptionsAsShown(shown, [])).toBe(false);
  });
});
