/** The send-message body (DA4.15): `mode` is optional and defaults to `standard`. */
import { sendMessageSchema } from './send-message.dto';

describe('sendMessageSchema', () => {
  it('defaults mode to standard', () => {
    expect(sendMessageSchema.parse({ content: 'Q' })).toEqual({ content: 'Q', mode: 'standard' });
  });

  it('accepts deep_research', () => {
    expect(sendMessageSchema.parse({ content: 'Q', mode: 'deep_research' }).mode).toBe('deep_research');
  });

  it('rejects an unknown mode', () => {
    expect(sendMessageSchema.safeParse({ content: 'Q', mode: 'fast' }).success).toBe(false);
  });
});
