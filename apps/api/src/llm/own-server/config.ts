/** The settings of a model server of one's own (#1389), stored encrypted. They name no model. */
import { z } from 'zod';
import { readBaseUrl, type BaseUrlProblem } from './address';

export const STRUCTURED_OUTPUT_WAYS = ['json_schema', 'tool', 'json_object'] as const;
export type StructuredOutputWay = (typeof STRUCTURED_OUTPUT_WAYS)[number];

export const MAX_TOKENS_FIELDS = ['max_tokens', 'max_completion_tokens'] as const;
export type MaxTokensField = (typeof MAX_TOKENS_FIELDS)[number];

export const MAX_HEADERS = 10;

export interface OpenAICompatibleProviderConfig {
  baseUrl: string;
  apiKey?: string;
  headers?: Record<string, string>;
  structuredOutput?: StructuredOutputWay;
  sendsReasoningEffort?: boolean;
  maxTokensField?: MaxTokensField;
}

const BASE_URL_PROBLEMS: Record<BaseUrlProblem, string> = {
  not_a_url: 'Enter the full address, for example https://models.example.internal/v1',
  not_http: 'The address must start with http:// or https://',
  has_credentials: 'The address must not hold a user name or password; use the API key or a header',
  has_query: 'The address must not hold a question mark or a #',
  link_local: 'Link-local addresses (169.254.0.0/16, fe80::/10) are not allowed',
};

/** Headers of the connection itself, which Knecta sets. */
const RESERVED_HEADERS = new Set([
  'accept-encoding',
  'connection',
  'content-length',
  'content-type',
  'expect',
  'host',
  'keep-alive',
  'te',
  'trailer',
  'transfer-encoding',
  'upgrade',
]);

const secretText = (what: string) =>
  z
    .string()
    .trim()
    .min(1, `${what} must not be empty`)
    .max(8_000)
    .regex(/^[\x20-\x7e]*$/, `${what} can hold letters, digits and signs of the ASCII alphabet only`);

export const openaiCompatibleConfigSchema = z.object({
  baseUrl: z
    .string()
    .max(2_000)
    .transform((value, ctx) => {
      const read = readBaseUrl(value);
      if ('baseUrl' in read) return read.baseUrl;
      ctx.addIssue({ code: 'custom', message: BASE_URL_PROBLEMS[read.problem] });
      return z.NEVER;
    }),
  apiKey: secretText('The API key').optional(),
  headers: z
    .record(
      z.string().max(200).regex(/^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/, 'A header name can hold letters, digits and hyphens'),
      secretText('The value of a header'),
    )
    .superRefine((headers, ctx) => {
      const names = Object.keys(headers).map((name) => name.toLowerCase());
      if (names.length > MAX_HEADERS) ctx.addIssue({ code: 'custom', message: `At most ${MAX_HEADERS} headers` });
      if (new Set(names).size < names.length) ctx.addIssue({ code: 'custom', message: 'A header is given twice (upper and lower case are the same)' });
      const reserved = names.filter((name) => RESERVED_HEADERS.has(name));
      if (reserved.length > 0) ctx.addIssue({ code: 'custom', message: `Knecta sets this header itself: ${reserved.join(', ')}` });
    })
    .optional(),
  structuredOutput: z.enum(STRUCTURED_OUTPUT_WAYS).optional(),
  sendsReasoningEffort: z.boolean().optional(),
  maxTokensField: z.enum(MAX_TOKENS_FIELDS).optional(),
});
