import {
  FIXED_INTERPRETATION_SENTENCE,
  NO_PERIOD_SCOPE_RULE,
  buildResearchBriefPrompt,
  buildResearchScopePrompt,
  type ScopePromptInput,
} from './scope.prompt';

const input: ScopePromptInput = {
  summary: { concepts: 1, valueTypes: 0, domains: [{ name: 'Sales', concepts: 1 }] },
  startingConcepts: [],
  conversation: '',
  clarificationReply: 'the second',
  preferences: [],
  maxConceptToolCalls: 15,
  maxSubQuestions: 8,
  today: '2026-12-25',
};

const chosenReading = { label: 'Gross revenue', interpretation: 'Revenue including\ncancelled orders' };
const FIXED_RULE = '- The reading of the question is fixed (see "Fixed interpretation"): leave alternatives empty, whatever other readings exist.';
const ALTERNATIVES_RULE = '- When the question has two or more readings the ontology supports';

describe.each([
  ['tool loop', buildResearchScopePrompt],
  ['brief', buildResearchBriefPrompt],
])('the %s prompt and a chosen reading (#961)', (_name, build) => {
  it('states the fixed interpretation first and asks for no alternatives', () => {
    const prompt = build({ ...input, chosenReading });

    const at = prompt.indexOf('## Fixed interpretation');
    expect(at).toBeGreaterThan(0);
    // Its section is the first one of the prompt
    expect(prompt.indexOf('## ')).toBe(at);
    expect(prompt.slice(at)).toContain(`## Fixed interpretation\n\n${FIXED_INTERPRETATION_SENTENCE}`);
    expect(prompt).toContain('Gross revenue: Revenue including cancelled orders');
    expect(prompt).toContain(FIXED_RULE);
    expect(prompt).not.toContain(ALTERNATIVES_RULE);
    expect(prompt).toContain('- Scope the original question; the reply only settles the reading.');
    // The raw reply ("the second") says nothing: the reading replaces it
    expect(prompt).not.toContain('The user answered a clarification');
  });

  it('is unchanged without one', () => {
    const without = build(input);

    expect(build({ ...input, chosenReading: undefined })).toBe(without);
    expect(without).not.toContain('Fixed interpretation');
    expect(without).not.toContain(FIXED_INTERPRETATION_SENTENCE);
    expect(without).not.toContain(FIXED_RULE);
    expect(without).toContain(ALTERNATIVES_RULE);
    expect(without).toContain('The user answered a clarification: the second');
  });
});

describe.each([
  ['tool loop', buildResearchScopePrompt],
  ['brief', buildResearchBriefPrompt],
])('the %s prompt and periods (#962)', (_name, build) => {
  it('asks for a period only when the question states one', () => {
    const prompt = build(input);
    expect(prompt).toContain(NO_PERIOD_SCOPE_RULE);
    expect(prompt).toContain('When the question names no period, do not add one');
    expect(prompt).toContain('Never move a period to match the data.');
  });
});
