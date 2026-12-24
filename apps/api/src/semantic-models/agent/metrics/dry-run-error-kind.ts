/**
 * What a refused dry run says without its text (#673). The message of a
 * database can quote the statement it refused, and the statement of a metric
 * over a query dataset holds a person's query. For such a metric the repair
 * prompt gets this instead of the message: a kind from a fixed list, and the
 * code of the engine. Nothing of the message is copied. Pure.
 */
import { classifyWarehouseError } from '../../../connections/drivers/warehouse-error';

/** SQLSTATE codes a formula can cause, in plain words. */
const SQLSTATE_KIND: Readonly<Record<string, string>> = {
  '42601': 'syntax error',
  '42702': 'ambiguous column',
  '42703': 'undefined column',
  '42725': 'ambiguous function',
  '42803': 'grouping error',
  '42804': 'data type mismatch',
  '42846': 'cannot convert between the data types',
  '42883': 'undefined function',
  '42P01': 'undefined table',
  '42P20': 'window function not allowed here',
  '22003': 'numeric value out of range',
  '22007': 'invalid date or time format',
  '22008': 'date or time value out of range',
  '22012': 'division by zero',
  '22P02': 'invalid text for the data type',
  '0A000': 'feature not supported',
  '25006': 'a write in a read-only transaction',
};

/** SQLSTATE classes, for a code that is not listed above. */
const SQLSTATE_CLASS_KIND: Readonly<Record<string, string>> = {
  '22': 'data exception',
  '42': 'syntax error or access rule violation',
  '0A': 'feature not supported',
};

/** Kinds told from the words of a message; only the kind on the right is ever returned. First match wins. */
const MESSAGE_KIND: readonly (readonly [RegExp, string])[] = [
  [/read[- ]only (?:transaction|session|mode|database)/i, 'a write in a read-only transaction'],
  [/division by zero|divide by zero/i, 'division by zero'],
  [/function\b.*\b(?:does not exist|not found|unknown)|(?:unknown|undefined|no such|invalid) function|no function matches/i, 'undefined function'],
  [/ambiguous/i, 'ambiguous column'],
  [/column\b.*\b(?:does not exist|not found|cannot be resolved)|(?:unknown|undefined|no such) column|invalid identifier|referenced column|unresolved_column|does not have a column/i, 'undefined column'],
  [/(?:table|relation|object)\b.*\b(?:does not exist|not found)|(?:unknown|no such) table/i, 'undefined table'],
  [/group by|must appear in the group|not an aggregate|aggregate function/i, 'grouping error'],
  [/syntax error|parser error|parse error|unexpected (?:token|keyword|end)/i, 'syntax error'],
  [/cannot (?:cast|convert|coerce)|conversion (?:error|failed)|type mismatch|data ?type|invalid input syntax|operator does not exist|no operator matches/i, 'data type mismatch'],
  [/not supported|not implemented/i, 'feature not supported'],
];

const SQLSTATE = /^[0-9A-Z]{5}$/;
const ENGINE_NUMBER = /^\d{1,6}$/;
/** Quoted text is an identifier, a value or a piece of the statement: it tells no kind. */
const withoutQuoted = (message: string): string => message.replace(/"[^"]*"|'[^']*'|`[^`]*`/g, ' ');

/** The kind when nothing more can be told. */
export const STATEMENT_REFUSED = 'the statement was refused';

/**
 * The kind and the code of a refused dry run, as one line: `undefined column
 * (SQLSTATE 42703)`. Every word of the answer is from this file or is the
 * engine's code, which is five letters and digits or a number.
 */
export function dryRunErrorKind(message: string | undefined, code?: string | number): string {
  const engineCode = code === undefined ? '' : String(code).trim();
  if (SQLSTATE.test(engineCode)) {
    const kind = SQLSTATE_KIND[engineCode] ?? SQLSTATE_CLASS_KIND[engineCode.slice(0, 2)] ?? kindOfMessage(message) ?? classKind(message, engineCode);
    return `${kind} (SQLSTATE ${engineCode})`;
  }
  const kind = kindOfMessage(message) ?? classKind(message, engineCode);
  return ENGINE_NUMBER.test(engineCode) ? `${kind} (error code ${engineCode})` : kind;
}

function kindOfMessage(message: string | undefined): string | null {
  const text = withoutQuoted(message ?? '');
  return MESSAGE_KIND.find(([pattern]) => pattern.test(text))?.[1] ?? null;
}

/** The class of the failure (`warehouse-error.ts`), when the statement itself was not the cause. */
function classKind(message: string | undefined, code: string): string {
  const failure = classifyWarehouseError({ message: message ?? '', ...(code ? { code } : {}) });
  return failure.class === 'sql' ? STATEMENT_REFUSED : `${STATEMENT_REFUSED} (${failure.class.replace('_', ' ')})`;
}
