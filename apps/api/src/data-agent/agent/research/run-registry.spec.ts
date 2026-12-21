/**
 * The in-process registry of Deep research runs behind "Answer now" (DA4.15, #348).
 */
import { ResearchRunRegistry } from './run-registry';

describe('ResearchRunRegistry', () => {
  const ids = { messageId: 'm-1', chatId: 'c-1', userId: 'u-1' };

  it('aborts the signal of a running run on answer-now, once', () => {
    const registry = new ResearchRunRegistry();
    const signal = registry.register(ids);
    expect(registry.isRunning('m-1', 'c-1', 'u-1')).toBe(true);
    expect(signal.aborted).toBe(false);

    expect(registry.answerNow('m-1', 'c-1', 'u-1')).toBe('stopping');
    expect(signal.aborted).toBe(true);
    expect(registry.answerNow('m-1', 'c-1', 'u-1')).toBe('already_stopping');
  });

  it('is not_running for an unknown message, another chat or another user', () => {
    const registry = new ResearchRunRegistry();
    const signal = registry.register(ids);
    expect(registry.answerNow('m-2', 'c-1', 'u-1')).toBe('not_running');
    expect(registry.answerNow('m-1', 'c-2', 'u-1')).toBe('not_running');
    expect(registry.answerNow('m-1', 'c-1', 'u-2')).toBe('not_running');
    expect(signal.aborted).toBe(false);
  });

  it('forgets a run once it is unregistered', () => {
    const registry = new ResearchRunRegistry();
    registry.register(ids);
    expect(registry.size).toBe(1);
    registry.unregister('m-1');
    expect(registry.size).toBe(0);
    expect(registry.isRunning('m-1', 'c-1', 'u-1')).toBe(false);
    expect(registry.answerNow('m-1', 'c-1', 'u-1')).toBe('not_running');
  });
});
