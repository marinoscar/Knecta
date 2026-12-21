import {
  gradeContextPackQuestion,
  packTableKeys,
  summarizeContextPackRecall,
  type PackSnapshot,
} from '../context-pack-recall';

const pack = (names: string[], tokens: number, warnings: string[] = []): PackSnapshot => ({
  datasets: names.map((n) => ({ name: n, source: `knecta_bench.${n}` })),
  schemaTokens: tokens,
  retrievalMode: 'fields',
  warnings,
  totalMs: 5,
});

describe('context-pack recall grader (BM.7)', () => {
  it('reads table keys from source and name', () => {
    expect(packTableKeys({ ...pack([], 0), datasets: [{ name: 'Orders', source: 'db.knecta_bench.orders_t' }] })).toEqual([
      'orders',
      'orders_t',
    ]);
  });

  it('passes when every reference table is in the pack', () => {
    const r = gradeContextPackQuestion({ questionId: 'q1', referenceTables: ['customers', 'orders'], pack: pack(['orders', 'customers', 'stores'], 900) });
    expect(r.outcome).toBe('passed');
    expect(r.data).toMatchObject({ recall: 1, missingTables: [], packDatasetCount: 3, packTokens: 900 });
  });

  it('fails with the missing tables and partial recall', () => {
    const r = gradeContextPackQuestion({ questionId: 'q2', referenceTables: ['categories', 'order_items', 'products'], pack: pack(['order_items'], 300) });
    expect(r.outcome).toBe('failed');
    // 1 of 3 tables present
    expect(r.data).toMatchObject({ recall: 0.3333, missingTables: ['categories', 'products'] });
  });

  it('is inconclusive when the question embedding failed or the pack threw', () => {
    expect(
      gradeContextPackQuestion({ questionId: 'q', referenceTables: ['orders'], pack: pack(['orders'], 1, ['question_embedding_failed']) }).outcome,
    ).toBe('inconclusive');
    expect(gradeContextPackQuestion({ questionId: 'q', referenceTables: ['orders'], pack: null, error: 'neo4j down' })).toMatchObject({
      outcome: 'inconclusive',
      detail: expect.stringContaining('neo4j down'),
    });
  });

  it('skips a reference SQL without tables', () => {
    expect(gradeContextPackQuestion({ questionId: 'q', referenceTables: [], pack: pack([], 0) }).outcome).toBe('skipped');
  });

  it('summarizes recall, strict recall and mean pack size', () => {
    const q = [
      gradeContextPackQuestion({ questionId: 'a', referenceTables: ['orders'], pack: pack(['orders', 'customers'], 1000) }), // recall 1
      gradeContextPackQuestion({ questionId: 'b', referenceTables: ['orders', 'stores'], pack: pack(['orders'], 500) }), // recall 0.5
      gradeContextPackQuestion({ questionId: 'c', referenceTables: ['products', 'categories'], pack: pack(['products', 'categories', 'x', 'y'], 1500) }), // 1
      gradeContextPackQuestion({ questionId: 'd', referenceTables: [], pack: pack([], 0) }), // skipped
    ];
    const s = summarizeContextPackRecall(q, 42);
    expect(s).toMatchObject({ name: 'context_pack_recall', outcome: 'failed', total: 3, passed: 2, durationMs: 42 });
    // mean recall (1 + 0.5 + 1) / 3 = 0.8333; strict 2/3; datasets (2+1+4)/3 = 2.3333; tokens (1000+500+1500)/3 = 1000
    expect(s.metrics).toEqual({
      questions: 3,
      meanRecall: 0.8333,
      strictRecall: 0.6667,
      meanPackDatasets: 2.3333,
      meanPackTokens: 1000,
      inconclusive: 0,
    });
  });

  it('is never passed when a question could not be checked', () => {
    const q = [
      gradeContextPackQuestion({ questionId: 'a', referenceTables: ['orders'], pack: pack(['orders'], 1) }),
      gradeContextPackQuestion({ questionId: 'b', referenceTables: ['orders'], pack: null, error: 'x' }),
    ];
    const s = summarizeContextPackRecall(q);
    expect(s.outcome).toBe('inconclusive');
    expect(s.reason).toContain('1 question');
    expect(summarizeContextPackRecall([]).outcome).toBe('inconclusive');
  });
});
