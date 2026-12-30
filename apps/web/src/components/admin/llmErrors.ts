import { ApiError } from '../../services/http';

/** What an error sentence can name. */
export interface LlmErrorSubject {
  /** Display name of the model. */
  model?: string;
  provider?: string;
  /** The exact name at the provider. */
  modelId?: string;
}

const quoted = (name: string | undefined, otherwise: string) => (name ? `"${name}"` : otherwise);

/** The sentence for a refused change of a provider or a model (docs/specs/LLM-PROVIDERS.md, "Codes on the page"). */
export function llmErrorText(err: unknown, subject: LlmErrorSubject = {}): string {
  const { model, provider, modelId } = subject;
  const details = (err instanceof ApiError ? err.details : undefined) as { models?: { name: string }[]; retryAfterSeconds?: number; fields?: { message: string }[] } | undefined;
  switch (err instanceof ApiError ? err.code : undefined) {
    case 'PROVIDER_NAME_TAKEN':
      return `Another provider is already called ${quoted(provider, 'that')}. Choose another name.`;
    case 'MODEL_EXISTS':
      return `${quoted(modelId, 'This model')} is already in the list of ${provider ?? 'this provider'}.`;
    case 'MODEL_NOT_TESTED':
      return `${quoted(model, 'This model')} must pass its test first. Test it, then try again.`;
    case 'MODEL_IS_DEFAULT':
      return model
        ? `"${model}" is the default model. Choose another default model first.`
        : `${quoted(provider, 'This provider')} has the default model. Choose a default model of another provider first.`;
    case 'MODEL_USED_BY_STEPS': {
      const usedBy = details?.models?.map(({ name }) => `"${name}"`).join(', ');
      return `The step settings of ${usedBy || 'another model'} use ${quoted(model, 'this model')}. Change them first.`;
    }
    case 'RATE_LIMITED':
      return `Too many model tests in a short time. Try again in ${details?.retryAfterSeconds ? `${Math.ceil(details.retryAfterSeconds)} seconds` : 'a minute'}.`;
    case 'STEP_MODEL_UNKNOWN':
      return 'A step uses a model that is no longer in the list of this provider. Choose another model for it.';
    default:
      // A refused setting: the sentence alone, without the path of the field.
      if (details?.fields?.length) return details.fields.map(({ message }) => message).join('. ');
      return err instanceof Error && err.message ? err.message : 'Knecta could not complete the request. Try again in a moment.';
  }
}
