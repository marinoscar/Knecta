import { readFileSync } from 'fs';
import { join } from 'path';
import * as yaml from 'js-yaml';

/**
 * The question set of scripts/field-test.mjs (#861). The script checks the
 * shape of any set (scripts/lib/field-test.test.mjs); this spec pins the one in
 * the repository to section 4 of the research record.
 */
interface FieldTestSet {
  clarificationReply: string;
  groups: Record<string, { title: string; pass: string }>;
  questions: Array<{ id: string; group: string; mode: string; question: string; followUps?: string[] }>;
}

describe('field test question set of December 2026', () => {
  const set = yaml.load(readFileSync(join(__dirname, 'oil-and-gas-2026-12.yaml'), 'utf8')) as FieldTestSet;
  const record = readFileSync(join(__dirname, '../../../../docs/research/data-agent-field-test-2026-12.md'), 'utf8');
  const section = record.slice(record.indexOf('## 4. The question set'), record.indexOf('## 5. Results'));

  it('has the 36 questions, group F in Deep research', () => {
    const perGroup = set.questions.reduce<Record<string, number>>((n, q) => ({ ...n, [q.group]: (n[q.group] ?? 0) + 1 }), {});
    expect(perGroup).toEqual({ A: 4, B: 8, C: 7, D: 5, E: 7, F: 5 });
    for (const q of set.questions) {
      expect(q.id.startsWith(q.group)).toBe(true);
      expect(q.mode).toBe(q.group === 'F' ? 'deep_research' : 'standard');
    }
  });

  it('asks what the research record says, in its words', () => {
    for (const q of set.questions) {
      const recorded = section.split('\n').find((line) => line.startsWith(`| ${q.id} |`));
      expect(recorded).toContain(q.question);
      for (const followUp of q.followUps ?? []) expect(recorded).toContain(`"${followUp}"`);
    }
    expect(set.questions.filter((q) => q.followUps).map((q) => [q.id, q.followUps!.length])).toEqual([['B2', 2]]);
    expect(record).toContain(`The reply was "${set.clarificationReply}"`);
  });

  it('has the pass criterion of each group', () => {
    for (const group of Object.values(set.groups)) {
      expect(section.toLowerCase()).toContain(`pass: ${group.pass.toLowerCase()}`);
    }
  });
});
