import { ontologiesOutOfDate } from './ontologies-out-of-date';
import { hashSemanticModel } from './semantic-model-hash';

const document = { semantic_model: [{ name: 'shop', datasets: [] }] };
const current = hashSemanticModel(document);

const row = (name: string, sourceModelHash: string | null, sourceModelVersion: number | null = 3) => ({ id: `id-${name}`, name, sourceModelHash, sourceModelVersion });

/** Reads as the database does: in the order that was asked for. */
const prismaWith = (rows: ReturnType<typeof row>[]) => ({
  ontology: {
    findMany: jest.fn(async ({ orderBy }: any) => (orderBy?.name === 'asc' ? [...rows].sort((a, b) => a.name.localeCompare(b.name)) : rows)),
  },
});

describe('ontologiesOutOfDate (#1223)', () => {
  it('lists the ontologies built from another document, by name, with the version they were built from', async () => {
    const prisma = prismaWith([row('Zonas', 'sha256:old', null), row('Ventas', current), row('Compras', 'sha256:old'), row('Sin huella', null)]);

    await expect(ontologiesOutOfDate(prisma as any, 'm-1', document)).resolves.toEqual([
      { id: 'id-Compras', name: 'Compras', builtFromVersion: 3 },
      { id: 'id-Zonas', name: 'Zonas', builtFromVersion: null },
    ]);
    expect(prisma.ontology.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: { semanticModelId: 'm-1' } }));
  });

  it('is empty when every graph is the one of the document, or has no stored hash', async () => {
    const prisma = prismaWith([row('Ventas', current, 1), row('Sin huella', null)]);
    await expect(ontologiesOutOfDate(prisma as any, 'm-1', document)).resolves.toEqual([]);
  });
});
