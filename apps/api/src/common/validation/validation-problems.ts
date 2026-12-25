import { ZodIssueCode, defaultErrorMap, type ZodError, type ZodInvalidUnionIssue, type ZodIssue } from 'zod';

/** Most problems listed in `details.fields`. */
export const MAX_VALIDATION_FIELDS = 20;
/** Most problems named in `message`. */
const MAX_IN_MESSAGE = 3;
/** Paths and texts can hold keys the client sent, of any length. */
const MAX_PATH_LENGTH = 200;
const MAX_TEXT_LENGTH = 500;

/** All that a log may say about a request that does not validate. */
export const VALIDATION_FAILED = 'Validation failed';

export interface ValidationField {
  /** Such as `items.0.name`; empty for the whole body, query or path. */
  path: string;
  message: string;
  /** The issue code of Zod, such as `invalid_type`. */
  code: string;
}

export interface ValidationProblems {
  message: string;
  details: { fields: ValidationField[]; truncated?: true };
}

/**
 * What the caller is told about a request that does not validate. It never
 * holds the received value, but it can hold keys the caller sent: send it to
 * the caller only, never to a log.
 */
export function describeValidationError(error: ZodError): ValidationProblems {
  const issues = error.issues.flatMap(expandUnion);
  const fields = issues.slice(0, MAX_VALIDATION_FIELDS).map(toField);
  const named = fields.slice(0, MAX_IN_MESSAGE).map(({ path, message }) => (path ? `${path}: ${message}` : message));
  const more = issues.length - named.length;
  if (more > 0) named.push(`and ${more} more`);
  return {
    message: [VALIDATION_FAILED, named.join('; ')].filter(Boolean).join(': '),
    details: { fields, ...(issues.length > fields.length && { truncated: true as const }) },
  };
}

function toField(issue: ZodIssue): ValidationField {
  return {
    path: clip(issue.path.join('.'), MAX_PATH_LENGTH),
    message: clip(textOf(issue), MAX_TEXT_LENGTH),
    code: issue.code,
  };
}

/** Zod's own text, but for the one that repeats the received value: that of an enum. */
function textOf(issue: ZodIssue): string {
  if (issue.code === ZodIssueCode.invalid_enum_value && isDefaultText(issue)) {
    return `Invalid value. Expected ${issue.options.map((option) => `'${option}'`).join(' | ')}`;
  }
  return issue.message;
}

/**
 * A union says only "Invalid input". Tells instead what is wrong with the
 * alternative the value was meant for, or what each alternative expects when it
 * is none of them.
 */
function expandUnion(issue: ZodIssue): ZodIssue[] {
  if (issue.code !== ZodIssueCode.invalid_union || !isDefaultText(issue)) return [issue];
  const alternatives = issue.unionErrors.map((error) => error.issues.flatMap(expandUnion));
  const [closest] = alternatives
    .filter((issues) => issues.length > 0 && !issues.some((inner) => isOtherKind(inner, issue)))
    .sort((a, b) => literalMismatches(a) - literalMismatches(b) || a.length - b.length);
  if (closest) return closest;
  const texts = alternatives.flatMap((issues) => issues.filter((inner) => isOtherKind(inner, issue)).map(textOf));
  return [{ ...issue, message: [...new Set(texts)].join(' or ') || issue.message }];
}

/** The value itself, not something inside it, is of another kind than the alternative. */
function isOtherKind(inner: ZodIssue, union: ZodInvalidUnionIssue): boolean {
  return (
    inner.path.length === union.path.length &&
    (inner.code === ZodIssueCode.invalid_type ||
      inner.code === ZodIssueCode.invalid_literal ||
      inner.code === ZodIssueCode.invalid_enum_value ||
      inner.code === ZodIssueCode.invalid_union)
  );
}

/** A wrong literal, such as `kind`, says the value was meant for another alternative. */
function literalMismatches(issues: ZodIssue[]): number {
  return issues.filter((issue) => issue.code === ZodIssueCode.invalid_literal).length;
}

function isDefaultText(issue: ZodIssue): boolean {
  return issue.message === defaultErrorMap(issue, { data: undefined, defaultError: '' }).message;
}

function clip(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}
