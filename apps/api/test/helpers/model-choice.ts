import type { ModelChoice, ModelChoiceService } from '../../src/llm/model-choice.service';

/** What a question runs on when no model is registered: the environment. */
export const ENVIRONMENT_CHOICE: ModelChoice = { model: null, ref: null };

/**
 * `ModelChoiceService` for the specs of another subject, whose database is a
 * mock: every question gets `choice`. The order itself is tested in
 * `src/llm/model-choice.service.spec.ts` and on a real database.
 */
export function fixedModelChoice(choice: ModelChoice = ENVIRONMENT_CHOICE) {
  const fake = {
    decide: jest.fn().mockResolvedValue(choice),
    confirm: jest.fn().mockResolvedValue(choice),
    noteDefault: jest.fn().mockResolvedValue(undefined),
    named: jest.fn().mockResolvedValue({ problem: 'unknown', names: [] }),
    usableModel: jest.fn().mockResolvedValue(null),
    defaultModelIdOf: jest.fn(async (_person: unknown, settings: { defaultModelId?: string | null }) => settings.defaultModelId ?? null),
  };
  return fake as typeof fake & ModelChoiceService;
}
