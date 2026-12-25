/** The question behind an answer to a bare clarification reply (#860): "Investigate further" and "Save as verified query". */
import { describe, it, expect } from 'vitest';
import { askedQuestion } from '../../../components/data-agent/clarificationReply';
import type { DataChatMessage } from '../../../types';

const user = (content: string) => ({ role: 'user', content, status: 'complete' }) as DataChatMessage;
const asks = { role: 'assistant', content: 'Which date?', status: 'clarification_needed' } as DataChatMessage;
const answer = (isReply?: boolean) =>
  ({ role: 'assistant', content: 'Here it is', status: 'complete', metadata: isReply === undefined ? {} : { resolvedQuestion: { isReply, rounds: 1 } } }) as DataChatMessage;

describe('askedQuestion', () => {
  it('is the message before the answer when it is no reply', () => {
    expect(askedQuestion([user('Orders by month?'), answer(false)], 1)).toBe('Orders by month?');
    expect(askedQuestion([user('Orders by month?'), answer()], 1)).toBe('Orders by month?');
    expect(askedQuestion([answer()], 0)).toBeNull();
  });

  it('puts the original question before a bare reply', () => {
    expect(askedQuestion([user('Orders by month?'), asks, user('ship date'), answer(true)], 3)).toBe('Orders by month?\n\nClarification: ship date');
  });

  it('keeps the replies of every round', () => {
    const messages = [user('Orders by month?'), asks, user('ship date'), asks, user('2026 only'), answer(true)];
    expect(askedQuestion(messages, 5)).toBe('Orders by month?\n\nClarification: ship date\n\nClarification: 2026 only');
  });

  it('adds nothing to a reply sent from the card, which carries its question', () => {
    const sent = 'Orders by month?\n\nClarification: ship date';
    expect(askedQuestion([user('Orders by month?'), asks, user(sent), answer(true)], 3)).toBe(sent);
  });

  it('is the reply as it is when its question is not at hand', () => {
    expect(askedQuestion([user('ship date'), answer(true)], 1)).toBe('ship date');
  });
});
