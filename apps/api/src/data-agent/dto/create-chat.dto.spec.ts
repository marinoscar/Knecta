import { createChatSchema } from './create-chat.dto';

describe('createChatSchema', () => {
  const valid = {
    name: 'Revenue questions',
    ontologyId: '6f1c2a5e-8b3d-4f7a-9c2e-1d4b5a6c7e8f',
  };

  it.each([
    ['llmProvider absent', valid],
    ['llmProvider null', { ...valid, llmProvider: null }],
    ['llmProvider a string', { ...valid, llmProvider: 'anthropic' }],
    ['llmProvider of 50 characters', { ...valid, llmProvider: 'p'.repeat(50) }],
  ])('accepts %s', (_label, body) => {
    expect(createChatSchema.safeParse(body).success).toBe(true);
  });

  it('keeps a null llmProvider as null', () => {
    const r = createChatSchema.safeParse({ ...valid, llmProvider: null });
    expect(r.success && r.data.llmProvider).toBeNull();
  });

  it.each([
    ['llmProvider over 50 characters', { ...valid, llmProvider: 'p'.repeat(51) }],
    ['a non-uuid ontologyId', { ...valid, ontologyId: 'not-a-uuid' }],
  ])('rejects %s', (_label, body) => {
    expect(createChatSchema.safeParse(body).success).toBe(false);
  });
});
