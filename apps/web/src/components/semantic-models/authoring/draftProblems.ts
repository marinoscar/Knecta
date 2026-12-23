/**
 * Problems of a draft (#618) in the places an editor shows them: on the form
 * field a pointer belongs to, on a YAML line, and as a plain list. Pure.
 */
import { ApiError } from '../../../services/api';
import type { BusinessProblem } from '../../../services/businessOntology';
import type { CheckElementResult, FragmentProblem, InvalidFragmentDetails } from '../../../services/semanticModelAuthoring';

/** Which problems a form field asks for: those at its pointer, or (`deep`) also those below it. */
export function problemsAt(problems: FragmentProblem[], pointer: string, deep = false): FragmentProblem[] {
  return problems.filter((p) => p.pointer === pointer || (deep && p.pointer.startsWith(`${pointer}/`)));
}

/** A relationship sent together with a dataset: `/relationships/<i>/...` is not a path of the dataset's own text. */
export function relationshipIndex(pointer: string): number | null {
  const m = /^\/relationships\/(\d+)(?:\/|$)/.exec(pointer);
  return m ? Number(m[1]) : null;
}

/** The problems as the YAML editor takes them: `conceptPath` for the fragment's own, `concept` for where the others are. */
export function yamlProblems(result: Pick<CheckElementResult, 'problems' | 'documentProblems'>, name: string): BusinessProblem[] {
  const base = { severity: 'error' as const, document: 'ontology' as const };
  return [
    ...result.problems.map((p): BusinessProblem => {
      const rel = relationshipIndex(p.pointer);
      const common = { ...base, code: p.code ?? 'ossie_schema', message: p.message, path: p.pointer };
      return rel === null ? { ...common, concept: name, conceptPath: p.pointer } : { ...common, concept: `relationship ${rel + 1}` };
    }),
    ...result.documentProblems.map((p): BusinessProblem => ({ ...base, code: p.code ?? 'ossie_schema', message: p.message, path: p.pointer, concept: p.pointer || 'the model' })),
  ];
}

/** Every problem as one sentence, for the list above a form. */
export function problemLines(result: Pick<CheckElementResult, 'problems' | 'documentProblems'>): string[] {
  return [
    ...result.problems.map((p) => (p.pointer ? `${p.pointer}: ${p.message}` : p.message)),
    ...result.documentProblems.map((p) => `Elsewhere in the model${p.pointer ? ` (${p.pointer})` : ''}: ${p.message}`),
  ];
}

/**
 * The problems of a refused write (422) in the shape of a check result, so
 * both are shown the same way. Null when the answer names no problem.
 * `fatalIssues` repeats `problems`, so it is read only without them.
 */
export function refusedResult(err: unknown): CheckElementResult | null {
  if (!(err instanceof ApiError) || err.status !== 422) return null;
  const d = (err.details ?? {}) as InvalidFragmentDetails;
  let problems = d.problems ?? [];
  const documentProblems = d.documentProblems ?? [];
  if (problems.length === 0 && documentProblems.length === 0) problems = (d.fatalIssues ?? []).map((message) => ({ pointer: '', message, code: 'structural' }));
  if (problems.length === 0 && documentProblems.length === 0) return null;
  return { valid: false, problems, documentProblems, warnings: [], check: null };
}
