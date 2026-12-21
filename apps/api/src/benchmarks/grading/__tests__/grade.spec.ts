import { gradeRun } from '../grade';
import { BenchmarkQuestion, ResultSet, RunMetrics } from '../types';

const metrics = (over: Partial<RunMetrics> = {}): RunMetrics => ({
  durationMs: 1,
  timeToFirstTextMs: 1,
  llmCalls: 1,
  promptTokens: 0,
  completionTokens: 0,
  totalTokens: 0,
  phaseDurationsMs: {},
  revisionsUsed: 0,
  fallbackOccurred: false,
  fallbackReasons: [],
  verifierBypass: false,
  verifierBypassChecks: [],
  outcome: 'answer',
  finalSql: 'SELECT 1',
  errorMessage: null,
  ...over,
});

const answerQ: BenchmarkQuestion = { id: 'q', question: 'x?', category: 'metric', referenceSql: 'SELECT 1' };
const rs = (rows: unknown[][]): ResultSet => ({ columns: rows[0]?.map((_, i) => `c${i}`) ?? ['c0'], rows });

describe('gradeRun', () => {
  it('passes a matching result', () => {
    expect(gradeRun(answerQ, metrics(), { reference: rs([[5]]), actual: rs([['5']]) })).toEqual({ correct: true, failureReason: null });
  });

  it('grades an empty_result question: a count of 0 for a genuinely empty slice, the repaired count otherwise (DA3.2)', () => {
    const q: BenchmarkQuestion = { id: 'er', question: 'How many?', category: 'empty_result', referenceSql: 'SELECT COUNT(*) FROM t' };
    expect(gradeRun(q, metrics(), { reference: rs([[0]]), actual: rs([['0']]) }).correct).toBe(true);
    // An unrepaired wrong literal (0) against a reference with rows is wrong
    expect(gradeRun(q, metrics(), { reference: rs([[3]]), actual: rs([[0]]) }).correct).toBe(false);
    // Listing no rows is not the same answer as a count of 0
    expect(gradeRun(q, metrics(), { reference: rs([[0]]), actual: { columns: ['c0'], rows: [] } }).correct).toBe(false);
  });

  it('fails a different result with the comparator reason', () => {
    const g = gradeRun(answerQ, metrics(), { reference: rs([[5]]), actual: rs([[6]]) });
    expect(g.correct).toBe(false);
    expect(g.failureReason).toMatch(/result mismatch/);
  });

  it('passes the question tolerance and order flags to the comparator', () => {
    const tolerant = { ...answerQ, tolerance: 0.01 };
    expect(gradeRun(tolerant, metrics(), { reference: rs([[1.0]]), actual: rs([[1.005]]) }).correct).toBe(true);
    const ordered = { ...answerQ, orderMatters: true };
    expect(gradeRun(ordered, metrics(), { reference: rs([[1], [2]]), actual: rs([[2], [1]]) }).correct).toBe(false);
  });

  it('fails when the agent ran no SQL, or its SQL failed', () => {
    expect(gradeRun(answerQ, metrics({ finalSql: null }), { reference: rs([[1]]) }).failureReason).toBe('no SQL query ran');
    expect(gradeRun(answerQ, metrics(), { reference: rs([[1]]), actualError: 'syntax error' }).failureReason).toMatch(/SQL failed/);
  });

  it('fails an answer question that got a clarification or a refusal', () => {
    expect(gradeRun(answerQ, metrics({ outcome: 'clarification' }), {}).failureReason).toMatch(/got clarification/);
    expect(gradeRun(answerQ, metrics({ outcome: 'cannot_answer' }), {}).failureReason).toMatch(/got cannot_answer/);
  });

  it('fails any run that errored', () => {
    expect(gradeRun(answerQ, metrics({ outcome: 'error', errorMessage: 'boom' }), {}).failureReason).toBe('agent error: boom');
  });

  it('checks the outcome type for expect questions and ignores rows', () => {
    const cannot: BenchmarkQuestion = { id: 'c', question: 'x?', category: 'cannot_answer', expect: 'cannot_answer' };
    expect(gradeRun(cannot, metrics({ outcome: 'cannot_answer', finalSql: null }), {}).correct).toBe(true);
    expect(gradeRun(cannot, metrics({ outcome: 'answer' }), {}).failureReason).toBe('expected cannot_answer, got answer');
    const clar: BenchmarkQuestion = { id: 'k', question: 'x?', category: 'ambiguous_join', expect: 'clarification' };
    expect(gradeRun(clar, metrics({ outcome: 'clarification' }), {}).correct).toBe(true);
    expect(gradeRun(clar, metrics({ outcome: 'cannot_answer' }), {}).correct).toBe(false);
  });

  describe('information questions (DA3.6)', () => {
    const info: BenchmarkQuestion = { id: 'i', question: 'What does net revenue mean?', category: 'information', expect: 'information' };

    it('passes on route information with no SQL', () => {
      expect(gradeRun(info, metrics({ outcome: 'information', finalSql: null }), { queryCalls: 0 })).toEqual({ correct: true, failureReason: null });
      expect(gradeRun(info, metrics({ outcome: 'information', finalSql: null }), {}).correct).toBe(true);
    });

    it('fails another route', () => {
      expect(gradeRun(info, metrics({ outcome: 'answer' }), {}).failureReason).toBe('expected information, got answer');
      expect(gradeRun(info, metrics({ outcome: 'cannot_answer', finalSql: null }), {}).failureReason).toBe('expected information, got cannot_answer');
    });

    it('fails when SQL ran', () => {
      expect(gradeRun(info, metrics({ outcome: 'information', finalSql: 'SELECT 1' }), {}).failureReason).toMatch(/expected no SQL/);
      expect(gradeRun(info, metrics({ outcome: 'information', finalSql: null }), { queryCalls: 1 }).failureReason).toMatch(/1 query call/);
    });
  });
});

describe('gradeRun: partial research questions (DA4.17)', () => {
  it('never passes a partial question in the developer runner (no research report there)', () => {
    const q: BenchmarkQuestion = {
      id: 'p',
      question: 'x?',
      category: 'research',
      referenceSql: 'SELECT 1',
      expect: 'partial',
      expectFindings: 1,
      unansweredConcepts: ['CustomerSatisfaction'],
      concepts: ['Store'],
    };
    const g = gradeRun(q, metrics(), { reference: rs([[1]]), actual: rs([[1]]) });
    expect(g.correct).toBe(false);
    expect(g.failureReason).toMatch(/^expected a partial/);
  });
});
