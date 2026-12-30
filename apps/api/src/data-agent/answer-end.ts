/** The statuses an answer can end with. `cancelled`: the owner stopped it (#817); it keeps what was written. */
export type AnswerEndStatus = 'complete' | 'failed' | 'clarification_needed' | 'cancelled';

/** `metadata.error` of an answer that ended before the agent could start on it (#817), and what the chat shows. */
export const SETUP_FAILURE_MESSAGE = {
  setup_failed: 'The answer could not be started. No data was queried. Please try again.',
  budget_exceeded: "You reached today's AI budget before this question was answered. You can ask it again at 12:00 AM UTC.",
  provider_not_available:
    'The AI provider of this chat is switched off or has no model that is on. No data was queried. Choose another provider, or ask an administrator.',
  ontology_access_removed: 'You no longer have access to the ontology of this chat. No data was queried.',
  no_user_message: 'The question of this answer could not be found. Please ask it again.',
} as const;
export type SetupFailureCode = keyof typeof SETUP_FAILURE_MESSAGE;

/** The chat holds no question to answer. */
export class NoUserMessageError extends Error {
  constructor() {
    super(SETUP_FAILURE_MESSAGE.no_user_message);
    this.name = 'NoUserMessageError';
  }
}

/** The owner stopped the answer: the work on it ends, and what was written is kept. */
export class AnswerStoppedError extends Error {
  constructor() {
    super('The answer was stopped.');
    this.name = 'AnswerStoppedError';
  }
}

export function throwIfStopped(signal: AbortSignal): void {
  if (signal.aborted) throw new AnswerStoppedError();
}

/** The result of `work`, or `AnswerStoppedError` as soon as the answer is stopped, whatever `work` still does. */
export function untilStopped<T>(signal: AbortSignal, work: Promise<T> | T): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const stop = () => reject(new AnswerStoppedError());
    signal.addEventListener('abort', stop, { once: true });
    Promise.resolve(work)
      .then((value) => (signal.aborted ? stop() : resolve(value)), reject)
      .finally(() => signal.removeEventListener('abort', stop));
    if (signal.aborted) stop();
  });
}

/** `service` whose calls are refused once the answer is stopped, so a step still under way sends no further statement. */
export function refuseWhenStopped<T extends object>(service: T, signal: AbortSignal): T {
  return new Proxy(service, {
    get(target, prop) {
      const value = Reflect.get(target, prop, target);
      if (typeof value !== 'function') return value;
      return (...args: unknown[]) => {
        throwIfStopped(signal);
        return value.apply(target, args);
      };
    },
  });
}
