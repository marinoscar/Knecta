import type { DataAgentAnswerUsage } from '@prisma/client';
import { usageFileHead, usageFileLine } from '../usage-export';

const row = {
  id: 'record-id',
  ontologyId: 'o',
  messageId: 'm',
  chatId: 'c',
  userId: null,
  answeredAt: new Date('2026-12-01T10:00:00Z'),
  mode: 'standard',
  tier: '=1+1',
  outcome: 'answer',
  cannotAnswerReason: null,
  durationMs: 1200,
  llmCalls: 0,
  tokensTotal: null,
  evidenceSource: 'parsed_sql',
  statementCount: 1,
  sqlFingerprint: 'f',
  pattern: { v: 1, metrics: ['revenue'] },
  patternKey: 'k',
  patternStatus: 'partial',
  patternGaps: ['no_model_metric', 'adapted_metric'],
  periodKind: null,
  verifiedQueryId: null,
  nearestVerifiedQueryId: null,
  nearestVerifiedScore: 0.5,
  deriveVersion: 1,
  createdAt: new Date('2026-12-01T10:00:01Z'),
} as DataAgentAnswerUsage;

describe('usage export', () => {
  it('writes every column but the id as CSV, text never as a formula', () => {
    const head = usageFileHead('csv');
    const line = usageFileLine('csv', row);
    expect(head.startsWith('\uFEFFontology_id,message_id,')).toBe(true);
    expect(head.trim().split(',')).toHaveLength(Object.keys(row).length - 1);
    expect(line).toContain("2026-12-01T10:00:00.000Z,standard,'=1+1,answer,,1200,0,,");
    expect(line).toContain('"{""v"":1,""metrics"":[""revenue""]}"');
    expect(line).toContain('no_model_metric;adapted_metric');
    expect(line.endsWith('\r\n')).toBe(true);
    expect(line).not.toContain('record-id');
  });

  it('writes JSON lines with the gaps as a list and the pattern as text', () => {
    expect(usageFileHead('jsonl')).toBe('');
    const parsed = JSON.parse(usageFileLine('jsonl', row));
    expect(parsed).toMatchObject({ tier: '=1+1', user_id: null, pattern_gaps: ['no_model_metric', 'adapted_metric'] });
    expect(JSON.parse(parsed.pattern)).toEqual(row.pattern);
    expect(parsed).not.toHaveProperty('id');
  });
});
