import {
  answerCompletedAuditMeta,
  answerOutcome,
  evidenceSummary,
  finalSql,
} from './answer-feedback.types';
import { nextReviewStatus } from './answer-feedback.service';

describe('answer feedback helpers (DA4.18)', () => {
  describe('answerOutcome', () => {
    it('maps status and metadata to the outcome', () => {
      expect(answerOutcome('failed', {})).toBe('error');
      expect(answerOutcome('clarification_needed', {})).toBe('clarification');
      expect(answerOutcome('complete', { cannotAnswer: { reason: 'no_matching_data' } })).toBe('cannot_answer');
      expect(answerOutcome('complete', { error: 'no_datasets' })).toBe('error');
      expect(answerOutcome('complete', { stepResults: [] })).toBe('answer');
      expect(answerOutcome('complete', null)).toBe('answer');
    });
  });

  describe('finalSql', () => {
    it('takes the last evidence query', () => {
      expect(finalSql({ evidence: { queries: [{ sql: 'SELECT 1' }, { sql: 'SELECT 2' }] } })).toBe('SELECT 2');
    });
    it('falls back to the turn summary, then repaired step SQL, then null', () => {
      expect(finalSql({ turnSummary: { sql: ['SELECT a', 'SELECT b'] } })).toBe('SELECT b');
      expect(finalSql({ stepResults: [{ repairedSql: 'SELECT r' }] })).toBe('SELECT r');
      expect(finalSql({})).toBeNull();
      expect(finalSql(undefined)).toBeNull();
    });
  });

  describe('evidenceSummary', () => {
    it('summarises the evidence receipt', () => {
      const s = evidenceSummary({
        verificationReport: { status: 'passed', passed: true, checks: [] },
        evidence: {
          datasets: ['orders'],
          concepts: [{ name: 'Customer', definition: null, rulesApplied: [] }],
          metrics: [{ name: 'revenue', expression: 'SUM(x)', fingerprint: 'f', usage: 'verbatim' }],
          queries: [{ sql: 'SELECT 1', rowCount: 12 }],
          timeWindow: '2024',
          grain: 'month',
          checks: [
            { name: 'declared_joins', outcome: 'ok' },
            { name: 'metric_conformance', outcome: 'finding' },
            { name: 'fan_out', outcome: 'not_applicable' },
            { name: 'Totals agree', outcome: 'passed' },
          ],
        },
      });
      expect(s).toEqual({
        datasets: ['orders'],
        concepts: ['Customer'],
        metrics: ['revenue'],
        queryCount: 1,
        rowCount: 12,
        timeWindow: '2024',
        grain: 'month',
        verification: 'passed',
        findings: ['metric_conformance'],
      });
    });

    it('uses the lineage and turn summary on older messages, null without any', () => {
      const s = evidenceSummary({
        dataLineage: { datasets: ['sales'], rowCount: 3, grain: 'day' },
        turnSummary: { sql: ['SELECT 1'], metrics: ['m'] },
        verificationReport: { passed: false },
      });
      expect(s).toMatchObject({ datasets: ['sales'], rowCount: 3, queryCount: 1, grain: 'day', verification: 'failed' });
      expect(evidenceSummary({})).toBeNull();
    });
  });

  describe('answerCompletedAuditMeta', () => {
    it('holds ids, mode, outcome, tier, LLM calls and duration only', () => {
      const meta = answerCompletedAuditMeta({
        chatId: 'c',
        messageId: 'm',
        ontologyId: 'o',
        status: 'complete',
        metadata: {
          routing: { tier: 'simple' },
          llmCallCount: 3,
          durationMs: 1200,
          plan: { intent: 'Secret question text' },
          turnSummary: { question: 'Secret question text', sql: ['SELECT secret'] },
        },
      });
      expect(meta).toEqual({
        chatId: 'c',
        messageId: 'm',
        ontologyId: 'o',
        mode: 'standard',
        outcome: 'answer',
        tier: 'simple',
        llmCalls: 3,
        durationMs: 1200,
      });
      expect(JSON.stringify(meta)).not.toMatch(/Secret|SELECT/);
    });

    it('records research mode and nulls for missing numbers', () => {
      expect(
        answerCompletedAuditMeta({ chatId: 'c', messageId: 'm', ontologyId: 'o', status: 'failed', metadata: { mode: 'deep_research' } }),
      ).toMatchObject({ mode: 'deep_research', outcome: 'error', tier: null, llmCalls: null, durationMs: null });
    });
  });

  describe('nextReviewStatus', () => {
    it('opens on request and clears an open request otherwise', () => {
      expect(nextReviewStatus(null, true)).toBe('open');
      expect(nextReviewStatus(null, false)).toBe('none');
      expect(nextReviewStatus('open', false)).toBe('none');
    });
    it("keeps a reviewer's decision unless the owner asks again", () => {
      expect(nextReviewStatus('resolved', false)).toBe('resolved');
      expect(nextReviewStatus('dismissed', false)).toBe('dismissed');
      expect(nextReviewStatus('resolved', true)).toBe('open');
    });
  });
});
