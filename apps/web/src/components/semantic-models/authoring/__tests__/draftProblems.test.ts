import { describe, it, expect } from 'vitest';
import { ApiError } from '../../../../services/api';
import { fragmentProblems, problemsOf } from '../../review/ossieProblems';
import { problemLines, problemsAt, refusedResult, relationshipIndex, yamlProblems } from '../draftProblems';

const P = (pointer: string, message: string, code?: string) => ({ pointer, message, ...(code ? { code } : {}) });
const invalid = (details: unknown, status = 422) => new ApiError('Invalid model', status, 'MODEL_INVALID', details);

describe('draftProblems', () => {
  it('picks the problems of a pointer, and below it only when deep', () => {
    const all = [P('/ai_context', 'a'), P('/ai_context/instructions', 'b'), P('/ai_contexts', 'c')];
    expect(problemsAt(all, '/ai_context').map((p) => p.message)).toEqual(['a']);
    expect(problemsAt(all, '/ai_context', true).map((p) => p.message)).toEqual(['a', 'b']);
  });

  it('reads the index of a relationship sent with a dataset', () => {
    expect(relationshipIndex('/relationships/2/to')).toBe(2);
    expect(relationshipIndex('/from')).toBeNull();
  });

  it('gives the YAML editor its own problems with a path, and others without one', () => {
    const out = yamlProblems({ problems: [P('/from', 'bad'), P('/relationships/0/to', 'r', 'structural')], documentProblems: [P('', 'elsewhere')] }, 'mine');
    expect(out[0]).toMatchObject({ concept: 'mine', conceptPath: '/from', code: 'ossie_schema' });
    expect(out[1]).toMatchObject({ concept: 'relationship 1', code: 'structural' });
    expect(out[1].conceptPath).toBeUndefined();
    expect(out[2]).toMatchObject({ concept: 'the model' });
  });

  it('lists every problem as a sentence', () => {
    expect(problemLines({ problems: [P('/from', 'bad'), P('', 'whole')], documentProblems: [P('/x', 'far')] })).toEqual(['/from: bad', 'whole', 'Elsewhere in the model (/x): far']);
  });

  it('prefers problems over fatalIssues so nothing shows twice', () => {
    const r = refusedResult(invalid({ problems: [P('/from', 'bad', 'structural')], fatalIssues: ['bad'] }));
    expect(r).toMatchObject({ valid: false, check: null, problems: [{ pointer: '/from', message: 'bad' }] });
  });

  it('reads fatalIssues when there is no problem list', () => {
    expect(refusedResult(invalid({ fatalIssues: ['broken'] }))?.problems).toEqual([{ pointer: '', message: 'broken', code: 'structural' }]);
  });

  it('is null for another status or a 422 that names nothing', () => {
    expect(refusedResult(invalid({ fatalIssues: ['x'] }, 409))).toBeNull();
    expect(refusedResult(invalid(undefined))).toBeNull();
    expect(refusedResult(new Error('x'))).toBeNull();
  });
});

describe('review/ossieProblems', () => {
  it('problemsOf prefers pointed problems, from the document too, over fatalIssues', () => {
    expect(problemsOf(invalid({ problems: [P('/a', 'one')], documentProblems: [P('', 'two')], fatalIssues: ['one'] }))).toEqual(['/a: one', '/: two']);
  });

  it('problemsOf falls back to fatalIssues, then to the message', () => {
    expect(problemsOf(invalid({ problems: [], fatalIssues: ['f'] }))).toEqual(['f']);
    expect(problemsOf(invalid({}))).toEqual(['Invalid model']);
    expect(problemsOf(invalid(undefined))).toEqual(['Invalid model']);
  });

  it('does not list a repeated structural issue twice in the editor', () => {
    const out = fragmentProblems({ problems: [P('/m/r/0', 'dup', 'structural')], fatalIssues: ['dup'] }, '/m/r/0', 'r');
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({ concept: 'r', conceptPath: '' });
    expect(fragmentProblems({ documentProblems: [P('/z', 'far')], fatalIssues: ['far'] }, '/m', 'r')).toHaveLength(1);
  });

  it('keeps both lists of POST /validate, which answers two separate ones', () => {
    const out = fragmentProblems({ fatalIssues: ['structural thing'], problems: [P('/m', 'schema thing')] }, '/m', 'r');
    expect(out.map((p) => p.message)).toEqual(['structural thing', 'schema thing']);
  });
});
