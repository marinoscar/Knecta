/**
 * Ossie problems of a semantic model write (SMQ.12): the list a form shows
 * after a 422, and the problems of one fragment in the shape the YAML editor
 * marks on lines (`conceptPath` relative to the fragment). Pure.
 */
import { ApiError } from '../../../services/api';
import type { BusinessProblem } from '../../../services/businessOntology';

interface ProblemDetails {
  fatalIssues?: string[];
  /** With `code: 'structural'` for a structural rule, on the routes that point at it (#618). */
  problems?: { pointer: string; message: string; code?: string }[];
  /** Problems outside the fragment that was sent (authoring routes only). */
  documentProblems?: { pointer: string; message: string; code?: string }[];
}

/**
 * The problems of a 422 as sentences. A route that points at every problem
 * also repeats the structural ones in `fatalIssues`, so those count only
 * when there is no `problems` list to read.
 */
export function problemsOf(err: ApiError): string[] {
  const d = err.details as ProblemDetails | undefined;
  const pointed = [...(d?.problems ?? []), ...(d?.documentProblems ?? [])].map((p) => `${p.pointer || '/'}: ${p.message}`);
  const list = pointed.length > 0 ? pointed : d?.fatalIssues ?? [];
  return list.length > 0 ? list : [err.message];
}

/**
 * The structural issues `problems` does not already hold. `POST /validate`
 * answers two separate lists (structural issues, schema problems), so there
 * both are needed; elsewhere `problems` repeats them, marked `structural`.
 */
function unlistedIssues(d: ProblemDetails | undefined): string[] {
  const repeated = d?.documentProblems !== undefined || (d?.problems ?? []).some((p) => p.code === 'structural');
  const pointed = (d?.problems?.length ?? 0) + (d?.documentProblems?.length ?? 0) > 0;
  return repeated && pointed ? [] : d?.fatalIssues ?? [];
}

/**
 * Structural issues and schema problems of the whole document, as editor
 * problems. One whose pointer falls inside `fragmentPointer` is the
 * fragment's own, with `conceptPath` relative to it, so the editor marks its
 * line; the rest name where they are.
 */
export function fragmentProblems(details: ProblemDetails | undefined, fragmentPointer: string, fragmentName: string): BusinessProblem[] {
  const out: BusinessProblem[] = [];
  for (const message of unlistedIssues(details)) {
    out.push({ severity: 'error', code: 'structural', message, path: '', document: 'ontology', concept: 'the model' });
  }
  for (const p of [...(details?.problems ?? []), ...(details?.documentProblems ?? [])]) {
    const pointer = p.pointer ?? '';
    const own = pointer === fragmentPointer || pointer.startsWith(`${fragmentPointer}/`);
    out.push({
      severity: 'error',
      code: 'ossie_schema',
      message: p.message,
      path: pointer,
      document: 'ontology',
      concept: own ? fragmentName : pointer || 'the model',
      ...(own ? { conceptPath: pointer.slice(fragmentPointer.length) } : {}),
    });
  }
  return out;
}

/** Whether an editor problem is the fragment's own (it carries a path inside the fragment). */
export function isOwnFragmentProblem(p: BusinessProblem): boolean {
  return p.conceptPath !== undefined;
}
