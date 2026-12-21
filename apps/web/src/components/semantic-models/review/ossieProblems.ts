/**
 * Ossie problems of a semantic model write (SMQ.12): the list a form shows
 * after a 422, and the problems of one fragment in the shape the YAML editor
 * marks on lines (`conceptPath` relative to the fragment). Pure.
 */
import { ApiError } from '../../../services/api';
import type { BusinessProblem } from '../../../services/businessOntology';

interface ProblemDetails {
  fatalIssues?: string[];
  problems?: { pointer: string; message: string }[];
}

/** The problems of a 422 as sentences: structural issues and Ossie schema problems. */
export function problemsOf(err: ApiError): string[] {
  const d = err.details as ProblemDetails | undefined;
  const list = [...(d?.fatalIssues ?? []), ...(d?.problems ?? []).map((p) => `${p.pointer || '/'}: ${p.message}`)];
  return list.length > 0 ? list : [err.message];
}

/**
 * Structural issues and schema problems of the whole document, as editor
 * problems. One whose pointer falls inside `fragmentPointer` is the
 * fragment's own, with `conceptPath` relative to it, so the editor marks its
 * line; the rest name where they are.
 */
export function fragmentProblems(details: ProblemDetails | undefined, fragmentPointer: string, fragmentName: string): BusinessProblem[] {
  const out: BusinessProblem[] = [];
  for (const message of details?.fatalIssues ?? []) {
    out.push({ severity: 'error', code: 'structural', message, path: '', document: 'ontology', concept: 'the model' });
  }
  for (const p of details?.problems ?? []) {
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
