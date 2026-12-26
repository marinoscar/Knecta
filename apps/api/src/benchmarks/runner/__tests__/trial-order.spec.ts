import { planTrialOrder, questionChains, seededRandom } from '../trial-order';

const Q = (id: string, followUpOf?: string) => ({ id, category: id.startsWith('f') ? 'follow_up' : 'simple', followUpOf });
const ARMS = [
  { ref: 'a', label: 'A' },
  { ref: 'b', label: 'B' },
  { ref: 'c', label: 'C' },
];
const QUESTIONS = [Q('q1'), Q('q2'), Q('f1', 'q2'), Q('f2', 'f1'), Q('q3'), Q('q4'), Q('q5'), Q('q6')];

describe('trial order', () => {
  it('builds chains: each follow-up directly after its parent', () => {
    expect(questionChains(QUESTIONS).map((c) => c.map((q) => q.id))).toEqual([
      ['q1'],
      ['q2', 'f1', 'f2'],
      ['q3'],
      ['q4'],
      ['q5'],
      ['q6'],
    ]);
  });

  it('plans every trial once with consecutive slots', () => {
    const plan = planTrialOrder(QUESTIONS, ARMS, 3, 42);
    expect(plan).toHaveLength(QUESTIONS.length * ARMS.length * 3);
    expect(plan.map((t) => t.slot)).toEqual(plan.map((_, i) => i));
    const keys = new Set(plan.map((t) => `${t.questionId}|${t.armRef}|${t.trialIndex}`));
    expect(keys.size).toBe(plan.length);
  });

  it('is reproducible from the seed and differs with another seed', () => {
    const a = planTrialOrder(QUESTIONS, ARMS, 3, 7);
    const b = planTrialOrder(QUESTIONS, ARMS, 3, 7);
    const c = planTrialOrder(QUESTIONS, ARMS, 3, 8);
    expect(b).toEqual(a);
    expect(c.map((t) => `${t.questionId}${t.armRef}`)).not.toEqual(a.map((t) => `${t.questionId}${t.armRef}`));
    expect(seededRandom(1)()).toBe(seededRandom(1)());
  });

  it('interleaves arms question by question and balances arm positions', () => {
    const plan = planTrialOrder(QUESTIONS, ARMS, 3, 1234);
    // Group into blocks: consecutive runs of the same chain root and attempt.
    const rootOf = new Map<string, string>();
    for (const chain of questionChains(QUESTIONS)) for (const q of chain) rootOf.set(q.id, chain[0].id);
    const blocks: string[][] = [];
    let current: string[] = [];
    let key = '';
    for (const t of plan) {
      const k = `${rootOf.get(t.questionId)}|${t.trialIndex}`;
      if (k !== key) {
        if (current.length) blocks.push(current);
        current = [];
        key = k;
      }
      if (current[current.length - 1] !== t.armRef) current.push(t.armRef);
    }
    blocks.push(current);
    expect(blocks).toHaveLength(questionChains(QUESTIONS).length * 3);
    // Every block runs every arm exactly once.
    for (const block of blocks) expect([...block].sort()).toEqual(['a', 'b', 'c']);
    // Each arm is first (and in each position) equally often, within one.
    for (let pos = 0; pos < ARMS.length; pos++) {
      const counts = ARMS.map((arm) => blocks.filter((b) => b[pos] === arm.ref).length);
      expect(Math.max(...counts) - Math.min(...counts)).toBeLessThanOrEqual(1);
    }
  });

  it('keeps follow-ups right after their parent within an arm and attempt', () => {
    const plan = planTrialOrder(QUESTIONS, ARMS, 2, 99);
    for (const t of plan.filter((p) => p.questionId === 'f1' || p.questionId === 'f2')) {
      const parent = t.questionId === 'f1' ? 'q2' : 'f1';
      const prev = plan[t.slot - 1];
      expect([prev.questionId, prev.armRef, prev.trialIndex]).toEqual([parent, t.armRef, t.trialIndex]);
    }
  });

  it('runs a chain deeper than two in order and contiguous for every arm and attempt (CTX.2, #1104)', () => {
    const six = ['q1', 'f1', 'f2', 'f3', 'f4', 'f5'];
    const three = ['q2', 'f6', 'f7'];
    const chainOf = (ids: string[]) => ids.map((id, i) => Q(id, i === 0 ? undefined : ids[i - 1]));
    const questions = [...chainOf(six), ...chainOf(three), Q('q3'), Q('q4')];
    for (const seed of [1, 7, 42, 99, 1234]) {
      const plan = planTrialOrder(questions, ARMS, 3, seed);
      expect(plan).toHaveLength(questions.length * ARMS.length * 3);
      for (const chain of [six, three]) {
        for (const arm of ARMS) {
          for (const attempt of [1, 2, 3]) {
            const own = plan.filter((t) => t.armRef === arm.ref && t.trialIndex === attempt && chain.includes(t.questionId));
            expect(own.map((t) => t.questionId)).toEqual(chain);
            expect(own.map((t) => t.slot)).toEqual(chain.map((_, i) => own[0].slot + i));
          }
        }
      }
    }
  });

  it('runs attempt 1 of every question before attempt 2', () => {
    const plan = planTrialOrder(QUESTIONS, ARMS, 2, 5);
    const lastFirst = Math.max(...plan.filter((t) => t.trialIndex === 1).map((t) => t.slot));
    const firstSecond = Math.min(...plan.filter((t) => t.trialIndex === 2).map((t) => t.slot));
    expect(lastFirst).toBeLessThan(firstSecond);
  });
});
