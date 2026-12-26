import { changeHistoryTables } from '../../../test/helpers/change-history-tables';
import { backfillSemanticModelExtensions } from './backfill-extensions';
import { hashSemanticModel } from './semantic-model-hash';
import { readKnectaExtension } from '../agent/osi/knecta-extensions';

const expr = (e: string) => ({ dialects: [{ dialect: 'ANSI_SQL', expression: e }] });
const legacy = () => ({
  semantic_model: [
    {
      name: 'm',
      datasets: [{ name: 't', source: 's.t', label: 'T', fields: [{ name: 'id', expression: expr('id'), ai_context: { data_type: 'integer' } }] }],
    },
  ],
});

function prismaWith(rows: Array<{ id: string; model: unknown }>) {
  const prisma: any = {
    semanticModel: {
      findMany: jest.fn(async () => rows.map((r) => ({ ...r }))),
      findUnique: jest.fn(async ({ where }: any) => ({ modelVersion: 4, ...rows.find((r) => r.id === where.id) })),
      update: jest.fn(async ({ where, data }: any) => {
        const row: any = rows.find((r) => r.id === where.id);
        Object.assign(row, data, { modelVersion: 4 + (data.modelVersion?.increment ?? 0) });
        return row;
      }),
    },
    semanticModelElement: {
      count: jest.fn(async () => 1),
      findMany: jest.fn(async () => []),
    },
    semanticModelContextPart: { findMany: jest.fn(async () => []) },
    ...changeHistoryTables(),
    $queryRaw: jest.fn(async () => [{ status: 'ready' }]),
    $transaction: jest.fn((work: any) => work(prisma)),
  };
  return prisma;
}

describe('backfillSemanticModelExtensions', () => {
  it('normalizes older models, records every schema result and keeps the model hash', async () => {
    const bad = legacy() as any;
    bad.semantic_model[0].datasets[0].fields[0].colour = 'red';
    const already = { version: '0.1.1', semantic_model: [{ name: 'n', datasets: [{ name: 'a', source: 's.a' }] }] };
    const prisma = prismaWith([
      { id: 'old', model: legacy() },
      { id: 'bad', model: bad },
      { id: 'ok', model: already },
      { id: 'draft', model: null },
    ]);
    const result = await backfillSemanticModelExtensions(prisma);
    expect(result).toEqual({
      scanned: 4,
      normalized: ['old', 'bad'],
      invalid: [{ id: 'bad', problems: 1 }],
      skipped: ['draft'],
      failed: [],
    });
    const calls = prisma.semanticModel.update.mock.calls.map((c: any) => c[0]);
    expect(calls.map((c: any) => c.where.id)).toEqual(['old', 'bad', 'ok']);
    const old = calls[0].data;
    expect(old).toMatchObject({ specVersion: '0.1.1', specValid: true, specProblems: [] });
    expect(old.model.version).toBe('0.1.1');
    expect(readKnectaExtension(old.model.semantic_model[0].datasets[0].fields[0])).toEqual({ data_type: 'integer' });
    expect(hashSemanticModel(old.model)).toBe(hashSemanticModel(legacy()));
    expect(calls[1].data.specValid).toBe(false);
    // An already conforming model gets its result recorded, its document untouched
    expect(calls[2].data).not.toHaveProperty('model');
    expect(calls[2].data.specValid).toBe(true);
    // Only a changed document is a new version (#1164)
    expect(calls.map((c: any) => c.data.modelVersion)).toEqual([{ increment: 1 }, { increment: 1 }, undefined]);
    const versions = prisma.changeVersion.create.mock.calls.map(([c]: any) => [c.data.semanticModelId, c.data.version, c.data.action]);
    expect(versions).toEqual([
      ['old', 4, 'baseline'],
      ['old', 5, 'maintenance'],
      ['bad', 4, 'baseline'],
      ['bad', 5, 'maintenance'],
    ]);
  });

  it('writes nothing on a dry run', async () => {
    const prisma = prismaWith([{ id: 'old', model: legacy() }]);
    const result = await backfillSemanticModelExtensions(prisma, { dryRun: true });
    expect(result.normalized).toEqual(['old']);
    expect(prisma.semanticModel.update).not.toHaveBeenCalled();
  });
});
