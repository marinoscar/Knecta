import {
  OPENAI_MODEL_CAPABILITIES,
  UNKNOWN_OPENAI_MODEL,
  clampEffort,
  getOpenAiCapability,
  lowestEffort,
  resolveOpenAiRequest,
} from './model-capabilities';

/** One example model name per capability row. */
const EXAMPLES: Record<string, string> = {
  'gpt-5-chat': 'gpt-5-chat-latest',
  'gpt-5-pro': 'gpt-5-pro',
  'gpt-5.x-pro': 'gpt-5.2-pro',
  'gpt-6.3': 'gpt-6.3-astra',
  'gpt-6': 'gpt-6.2-sol',
  'gpt-5.2': 'gpt-5.2',
  'gpt-5.3+': 'gpt-5.5',
  'gpt-5.1': 'gpt-5.1',
  'gpt-5': 'gpt-5-mini',
  'o-series': 'o4-mini',
  'gpt-4 / gpt-3.5': 'gpt-4o',
  'gpt-future': 'gpt-7',
};

describe('OpenAI capability table', () => {
  it('has an example for every row, and each example resolves to its row', () => {
    for (const row of OPENAI_MODEL_CAPABILITIES) {
      const example = EXAMPLES[row.family];
      expect(example).toBeDefined();
      expect(getOpenAiCapability(example).family).toBe(row.family);
    }
  });

  describe.each(OPENAI_MODEL_CAPABILITIES.map((row) => [row.family, row] as const))(
    'row %s',
    (family, row) => {
      const model = EXAMPLES[family];

      it('never sends a temperature the row rejects, at any effort', () => {
        for (const effort of [undefined, 'none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max']) {
          const req = resolveOpenAiRequest(model, effort, 0.2);
          if (row.temperature === 'always') {
            expect(req.temperature).toBe(0.2);
          } else if (row.temperature === 'effort_none') {
            expect(req.temperature === undefined || req.effort === 'none').toBe(true);
          } else {
            expect(req.temperature).toBeUndefined();
          }
        }
      });

      it('sends an explicit effort the row accepts (reasoning rows), or none', () => {
        const req = resolveOpenAiRequest(model, undefined, undefined);
        if (row.reasoning) {
          expect(req.effort).toBeDefined();
          expect(row.efforts).toContain(req.effort);
        } else {
          expect(req.effort).toBeUndefined();
        }
      });
    },
  );

  it('normalises fine-tune and provider prefixes', () => {
    expect(getOpenAiCapability('ft:gpt-4o-2024-08-06:org::abc').family).toBe('gpt-4 / gpt-3.5');
    expect(getOpenAiCapability('openai/GPT-5.2').family).toBe('gpt-5.2');
  });

  it('treats unknown names and empty names as unknown', () => {
    expect(getOpenAiCapability('my-deployment')).toBe(UNKNOWN_OPENAI_MODEL);
    expect(getOpenAiCapability('')).toBe(UNKNOWN_OPENAI_MODEL);
    expect(getOpenAiCapability(undefined)).toBe(UNKNOWN_OPENAI_MODEL);
  });

  it('clamps to the next higher accepted effort, else the highest', () => {
    const gpt5 = getOpenAiCapability('gpt-5');
    expect(clampEffort(gpt5, 'none')).toBe('minimal');
    expect(clampEffort(gpt5, 'xhigh')).toBe('high');
    expect(clampEffort(getOpenAiCapability('gpt-5-pro'), 'low')).toBe('high');
    expect(clampEffort(getOpenAiCapability('gpt-4o'), 'low')).toBeUndefined();
  });

  it('reports the lowest accepted effort per family', () => {
    expect(lowestEffort(getOpenAiCapability('gpt-5'))).toBe('minimal');
    expect(lowestEffort(getOpenAiCapability('gpt-5.2'))).toBe('none');
    expect(lowestEffort(getOpenAiCapability('gpt-6.3-astra'))).toBe('low');
    expect(lowestEffort(getOpenAiCapability('gpt-4o'))).toBeUndefined();
  });

  it('ignores a non-OpenAI reasoning level (an Anthropic budget) and uses the model default', () => {
    expect(resolveOpenAiRequest('gpt-5.5', '4096', undefined).effort).toBe('medium');
  });
});
