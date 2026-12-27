import type { Prisma } from '@prisma/client';

/**
 * The change history tables for a mocked Prisma (CH.3, #1164): a model without
 * history whose versions are taken and forgotten. Spread it into the mock, so
 * that the real recorder runs in the specs of the writers:
 *
 *   const prisma = { semanticModel: {...}, ...changeHistoryTables() };
 *
 * What a version holds is checked on PostgreSQL
 * (`model-history.pg.integration.spec.ts`).
 */
export function changeHistoryTables() {
  return { ...historyTables(), $executeRaw: answers(0) };
}

/** Also used by `test/benchmark/generation-replay/record.ts`, which runs outside Jest. */
const answers = (value: unknown): any => (typeof jest === 'undefined' ? async () => value : jest.fn().mockResolvedValue(value));

function historyTables() {
  return {
    changeVersion: {
      findFirst: answers(null),
      findMany: answers([]),
      create: answers({ id: 'change-version' }),
      update: answers({}),
      updateMany: answers({ count: 0 }),
    },
    changeItem: {
      findMany: answers([]),
    },
    changeSnapshot: { create: answers({}) },
    changeBlob: {
      findMany: answers([]),
      createMany: answers({ count: 0 }),
    },
  };
}

/** The rows of a statement that inserts change items (`insertVersion`), as they would be stored; null for another statement. */
export function insertedChangeItems(query: Prisma.Sql): any[] | null {
  if (!query.sql?.includes('INSERT INTO change_items')) return null;
  const [versionId, items] = query.values as string[];
  return JSON.parse(items).map((item: object) => ({ versionId, ...item }));
}

/** The same for the deep mock of the integration specs, whose reads answer undefined. */
export function mockChangeHistoryTables(prismaMock: any): void {
  for (const [table, methods] of Object.entries(historyTables())) {
    for (const [method, impl] of Object.entries(methods)) prismaMock[table][method].mockImplementation(impl as any);
  }
  prismaMock.semanticModelContextPart.findMany.mockResolvedValue([]);
}

/**
 * What the recorder reads of a model that the code under test creates with
 * `create`: for a mock whose transaction can only write. Spread `reads` into
 * its `semanticModel` and `tables` into the mock.
 */
export function createdModelReads(create: jest.Mock<any, any>) {
  const created = async () => {
    const [args] = create.mock.calls.at(-1) ?? [];
    return args ? { model: args.data.model, modelVersion: 1 } : null;
  };
  return { reads: { findUnique: jest.fn(created) }, tables: changeHistoryTables() };
}
