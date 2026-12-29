// The provider types: their names and the fields of their settings.
import type { LLMProviderType } from '../../types';

export interface ProviderField {
  key: string;
  label: string;
  type: 'text' | 'password' | 'url';
  required: boolean;
  placeholder?: string;
  helperText?: string;
}

export interface ProviderTypeDef {
  /** The name on a chip and a card. */
  label: string;
  /** The name in the type list, when longer. */
  choiceLabel?: string;
  /** The name a new provider starts with; empty when the person must give one. */
  defaultName: string;
  fields: ProviderField[];
  /** What the provider calls the name of a model, and where to find it. */
  modelId: { label: string; helperText: string };
}

// The provider's own model still generates semantic models (epic #1373, decision 8).
const OWN_MODEL_HELP = 'Knecta generates semantic models with it. A new provider also starts with it in its list of models.';

const MODEL_ID = { label: 'Model ID', helperText: 'The exact name the provider uses' };

export const PROVIDER_TYPES: Record<LLMProviderType, ProviderTypeDef> = {
  openai: {
    label: 'OpenAI',
    defaultName: 'OpenAI',
    modelId: MODEL_ID,
    fields: [
      { key: 'apiKey', label: 'API key', type: 'password', required: true, placeholder: 'sk-...' },
      { key: 'model', label: 'Model for semantic models', type: 'text', required: false, helperText: OWN_MODEL_HELP },
    ],
  },
  anthropic: {
    label: 'Anthropic',
    defaultName: 'Anthropic',
    modelId: MODEL_ID,
    fields: [
      { key: 'apiKey', label: 'API key', type: 'password', required: true, placeholder: 'sk-ant-...' },
      { key: 'model', label: 'Model for semantic models', type: 'text', required: false, helperText: OWN_MODEL_HELP },
    ],
  },
  azure_openai: {
    label: 'Azure OpenAI',
    defaultName: 'Azure OpenAI',
    modelId: { label: 'Deployment name', helperText: 'The exact name of the deployment in Azure OpenAI' },
    fields: [
      { key: 'apiKey', label: 'API key', type: 'password', required: true },
      { key: 'endpoint', label: 'Endpoint URL', type: 'url', required: true, placeholder: 'https://myresource.openai.azure.com', helperText: 'Azure OpenAI resource endpoint' },
      { key: 'deployment', label: 'Deployment name', type: 'text', required: true, helperText: OWN_MODEL_HELP },
      { key: 'apiVersion', label: 'API version', type: 'text', required: false, placeholder: '2024-02-01', helperText: 'Leave blank for default (2024-02-01)' },
      { key: 'model', label: 'Model behind the deployment', type: 'text', required: false, helperText: 'Tells Knecta what the deployment can do. Leave blank when it has the name of its model.' },
    ],
  },
  snowflake_cortex: {
    label: 'Snowflake Cortex',
    defaultName: 'Snowflake Cortex',
    modelId: MODEL_ID,
    fields: [
      { key: 'account', label: 'Account identifier', type: 'text', required: true, placeholder: 'orgname-accountname', helperText: 'From Account Details → Account/Server URL (before .snowflakecomputing.com)' },
      { key: 'pat', label: 'Personal access token', type: 'password', required: true, helperText: 'Generated from Snowflake Settings - Authentication' },
      { key: 'model', label: 'Model for semantic models', type: 'text', required: false, helperText: OWN_MODEL_HELP },
    ],
  },
  databricks: {
    label: 'Databricks',
    defaultName: 'Databricks',
    modelId: { label: 'Serving endpoint', helperText: 'The exact name of the model serving endpoint' },
    fields: [
      { key: 'host', label: 'Workspace host', type: 'text', required: true, placeholder: 'my-workspace.cloud.databricks.com', helperText: 'Databricks workspace hostname (without https://)' },
      { key: 'token', label: 'Personal access token', type: 'password', required: true },
      { key: 'endpoint', label: 'Serving endpoint', type: 'text', required: true, helperText: OWN_MODEL_HELP },
    ],
  },
  openai_compatible: {
    label: 'OpenAI-compatible',
    choiceLabel: 'OpenAI-compatible (your own server)',
    defaultName: '',
    modelId: { label: 'Model ID', helperText: 'The exact name your server uses' },
    fields: [
      { key: 'baseUrl', label: 'Server address', type: 'url', required: true, placeholder: 'https://models.example.internal/v1', helperText: 'Usually ends in /v1' },
      { key: 'apiKey', label: 'API key', type: 'password', required: false },
    ],
  },
};

export const PROVIDER_TYPE_LIST = Object.keys(PROVIDER_TYPES) as LLMProviderType[];

/** The type in words; an unknown one as it is. */
export function providerTypeLabel(type: string): string {
  return PROVIDER_TYPES[type as LLMProviderType]?.label ?? type;
}

/** What stands in an answer for a secret, and in a request for the stored one. */
export const MASKED = '********';

/** The way a server gives a structured reply (`openai_compatible`). */
export const STRUCTURED_OUTPUT_WAYS = [
  { value: 'json_schema', label: 'JSON schema (recommended)' },
  { value: 'tool', label: 'Tool call' },
  { value: 'json_object', label: 'JSON object' },
] as const;

/** A way of structured output in words, without the hint of the list. */
export function structuredOutputLabel(way: string): string {
  return STRUCTURED_OUTPUT_WAYS.find(({ value }) => value === way)?.label.replace(' (recommended)', '') ?? way;
}

/** An address as the API compares it: a slash at the end makes no difference. */
export function sameAddress(a: string, b: string): boolean {
  const plain = (value: string) => value.trim().replace(/\/+$/, '');
  return plain(a) === plain(b);
}

/** Why an address cannot be used, or null. */
export function serverAddressProblem(value: string): string | null {
  let url: URL;
  try {
    url = new URL(value.trim());
  } catch {
    return 'Enter a full address, for example https://models.example.internal/v1';
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return 'The address must start with http:// or https://';
  if (url.username || url.password) return 'Leave the user name and password out of the address. Use the API key or a header.';
  if (url.search || url.hash) return 'Leave everything from "?" or "#" on out of the address.';
  return null;
}
