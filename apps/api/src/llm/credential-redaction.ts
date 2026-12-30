/**
 * Takes credentials out of the error text of a provider before it is kept in
 * a trace, a message or a run, logged or sent (#1370). Providers quote the key they refused, or part of it. The
 * status, the error name and the words of the message stay: people need them.
 */
import type { ProviderType } from './types/provider-config.types';
import { SENSITIVE_FIELDS } from './types/provider-config.types';

const HIDDEN = '[hidden]';

/** Every credential a model of this process was built with. In memory only, as in the clients themselves. */
const inUse = new Set<string>();

/** A shorter value is no credential, and would take ordinary words out of the text. */
const MIN_LENGTH = 6;

/** Called where a model is built, so that no tracer has to be given the credentials. */
export function rememberCredentials(...values: unknown[]): void {
  for (const value of values) if (typeof value === 'string' && value.trim().length >= MIN_LENGTH) inUse.add(value);
}

/** Every credential in the settings of a provider, each value of a list of headers (`openai_compatible`) included. */
export const credentialsOf = (type: ProviderType, config: Record<string, unknown>): string[] =>
  (SENSITIVE_FIELDS[type] ?? [])
    .map((field) => config?.[field])
    .flatMap((value) => (typeof value === 'object' && value !== null ? Object.values(value) : [value]))
    .filter((value): value is string => typeof value === 'string' && value.trim() !== '');

/** Hides each secret, as stored, trimmed or URL-encoded, and the shortened key some providers quote back (`sk-ab***wxyz`). */
export function hideSecrets(text: string, secrets: Iterable<string>): string {
  return (
    [...secrets]
      .flatMap((value) => [value, value.trim(), encodeURIComponent(value.trim())])
      // Longest first, so that no part of a longer form is left
      .sort((a, b) => b.length - a.length)
      .reduce((hidden, secret) => hidden.split(secret).join(HIDDEN), text)
      .replace(/[\w*-]+/g, (part) => (part.includes('***') ? HIDDEN : part))
  );
}

/** What names a credential in a header, a JSON body, a query string or a sentence ("API key provided: ..."). */
const NAMED =
  /((?:authorization|(?:api|access|subscription|private|account)[-_ ]?key|x-goog-api-key|(?:access|auth|refresh|id)[-_ ]?token|client[-_ ]?secret|secret|password|credential)s?(?: (?:provided|used|supplied|given|received|is|was))*["'\\]*\s*[:=]\s*["'\\]*)(?:(?:bearer|basic|token|snowflake token="?)\s+)?(?!\[hidden\])[^\s"'\\,;&<>)}\]]+/gi;
const QUERY = /([?&](?:key|token|sig|signature|code)=)[^\s&"'<>]+/gi;
const SCHEME = /\b(bearer|basic)\s+[^\s"'\\,;<>)}\]]{6,}/gi;
const USER_INFO = /(:\/\/)[^\s/@"']+@/g;
/** Keys that tell what they are by how they start, also when cut short with dots. */
const SHAPES = /\b(?:(?:sk|pk|rk|gsk|pat|ghp|gho|ghs|glpat|hf|xox[a-z])[-_]|dapi(?=[0-9a-f])|AKIA|ASIA|AIza|eyJ)[\w.…~+/=-]*[\w=]/g;

/** Long enough to be a key or a good part of one. */
const LONG_TOKEN = /[\w+/=~-]{16,}/g;
const WORD = /^(?:[A-Za-z]{0,32}\d{0,3}|\d{1,8}|\d{1,3}[A-Za-z]{1,2})$/;
/** Names of models, paths and errors are words and numbers with marks between them; a random token is not. */
const looksRandom = (token: string): boolean => token.split(/[-_+/=~]/).some((part) => !WORD.test(part) || mixedCase(part));
/** `DeploymentNotFound` changes case at its words, a random token every few letters. */
const mixedCase = (part: string): boolean => part.length >= 6 && (part.match(/[a-z](?=[A-Z])/g)?.length ?? 0) * 4 >= part.length;

/** The message of `error` with everything that is or may be a credential hidden. */
export function traceErrorText(error: unknown): string {
  const text = error instanceof Error ? error.message : String(error);
  return hideSecrets(text, inUse)
    .replace(NAMED, `$1${HIDDEN}`)
    .replace(QUERY, `$1${HIDDEN}`)
    .replace(SCHEME, `$1 ${HIDDEN}`)
    .replace(USER_INFO, `$1${HIDDEN}@`)
    .replace(SHAPES, HIDDEN)
    .replace(LONG_TOKEN, (token) => (looksRandom(token) ? HIDDEN : token));
}
