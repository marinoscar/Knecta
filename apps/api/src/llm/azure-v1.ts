import { OpenAIClient } from '@langchain/openai';

/**
 * Azure OpenAI at its v1 address (#1554, #1563): `<endpoint>/openai/v1`, with
 * no `api-version` and the deployment in the body as `model` (Microsoft Learn,
 * "Azure OpenAI v1 API" and "Use the Azure OpenAI Responses API").
 */

/** A resource host of Azure followed by `/openai`: a gateway of one's own may really have that path. */
const AZURE_HOST_WITH_PATH = /^(https?:\/\/[^/]+\.azure\.(?:com|us|cn)(?::\d+)?)\/openai$/i;

/** The v1 address of a saved endpoint, also of one saved with a trailing slash, `/openai/v1` or, on a host of Azure, `/openai`. */
export function azureV1Address(endpoint: string): string {
  const base = endpoint
    .replace(/\/+$/, '')
    .replace(/\/openai\/v1$/i, '')
    .replace(AZURE_HOST_WITH_PATH, '$1')
    .replace(/\/+$/, '');
  return `${base}/openai/v1`;
}

/** The client fields that differ at the v1 address from those of a deployment address. */
export function azureV1Fields(
  fields: Record<string, any>,
  azure: { endpoint: string; deployment: string },
): Record<string, any> {
  const { defaultQuery: _apiVersion, ...configuration } = fields.configuration ?? {};
  return { modelName: azure.deployment, configuration: { ...configuration, baseURL: azureV1Address(azure.endpoint) } };
}

export const AZURE_V1_ADVICE =
  'The endpoint did not answer at its v1 address (/openai/v1/responses): if it does not have one, an administrator can switch off the Responses API for Azure OpenAI under Administration > LLM providers.';

/**
 * Whether a refused call says that nothing answers at the v1 address: a 404,
 * or no connection. A 404 about the deployment is an answer of the v1 API.
 */
export function isAzureV1Unanswered(error: unknown): boolean {
  if (error instanceof OpenAIClient.APIConnectionError) return true;
  const { status, code, message } = (error ?? {}) as { status?: unknown; code?: unknown; message?: unknown };
  // The client adds a link about models to the message of every 404, so that word says nothing
  return status === 404 && code !== 'model_not_found' && !/deployment/i.test(`${code ?? ''} ${message ?? ''}`);
}
