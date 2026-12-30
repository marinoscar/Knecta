import { ontologiesOutOfDate } from './ontologies-out-of-date';
import { hashSemanticModel } from './semantic-model-hash';
import { OpenAccessService } from '../../../test/helpers/open-access';

const document = { semantic_model: [{ name: 'shop', datasets: [] }] };
const current = hashSemanticModel(document);

const row = (name: string, sourceModelHash: string | null, sourceModelVersion: number | null = 3) => ({ id: `id-${name}`, name, sourceModelHash, sourceModelVersion });

/** Reads as the database does: in the order that was asked for. */
const prismaWith = (rows: ReturnType<typeof row>[]) => ({
  ontology: {
    findMany: jest.fn(async ({ orderBy }: any) => (orderBy?.name === 'asc' ? [...rows].sort((a, b) => a.name.localeCompare(b.name)) : rows)),
  },
});

/** A person who reaches every ontology but these. */
function reader(...without: string[]) {
  const access = new OpenAccessService({} as never);
  access.levelFor = (_type, id) => (without.includes(id) ? null : 'use');
  return { person: { id: 'ana', roles: ['contributor'] }, access };
}

describe('ontologiesOutOfDate (#1223)', () => {
  it('lists the ontologies built from another document, by name, with the version they were built from', async () => {
    const prisma = prismaWith([row('Zonas', 'sha256:old', null), row('Ventas', current), row('Compras', 'sha256:old'), row('Sin huella', null)]);

    await expect(ontologiesOutOfDate(prisma as any, 'm-1', document, reader())).resolves.toEqual({
      ontologies: [
        { id: 'id-Compras', name: 'Compras', builtFromVersion: 3 },
        { id: 'id-Zonas', name: 'Zonas', builtFromVersion: null },
      ],
      hidden: 0,
    });
    expect(prisma.ontology.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: { semanticModelId: 'm-1' } }));
  });

  it('counts those the person does not reach, and names none of them', async () => {
    const prisma = prismaWith([row('Compras', 'sha256:old'), row('Ventas', 'sha256:old')]);
    await expect(ontologiesOutOfDate(prisma as any, 'm-1', document, reader('id-Ventas'))).resolves.toEqual({
      ontologies: [{ id: 'id-Compras', name: 'Compras', builtFromVersion: 3 }],
      hidden: 1,
    });
  });

  it('is empty when every graph is the one of the document, or has no stored hash', async () => {
    const prisma = prismaWith([row('Ventas', current, 1), row('Sin huella', null)]);
    await expect(ontologiesOutOfDate(prisma as any, 'm-1', document, reader())).resolves.toEqual({ ontologies: [], hidden: 0 });
  });
});
