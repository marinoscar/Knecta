/** #638: which connection and database a model, or one of its datasets, reads. */
import { HttpException } from '@nestjs/common';
import { SemanticModelSourcesService } from '../semantic-model-sources.service';

const row = (key: string, connectionId: string, databaseName: string | null, dbType = 'postgresql') => ({
  key,
  connectionId,
  databaseName,
  connection: { name: key.toUpperCase(), dbType },
});

const model = {
  id: 'm1',
  model: {
    semantic_model: [
      {
        datasets: [
          { name: 'orders', source: 'ventas.public.orders' },
          { name: 'quoted', source: '"Ventas".public.orders' },
          { name: 'stock', source: 'almacen.public.stock' },
          { name: 'file', source: 'data/orders.parquet' },
          { name: 'short', source: 'public.orders' },
        ],
      },
    ],
  },
};

function serviceWith(rows: ReturnType<typeof row>[]) {
  const prisma = { semanticModelSource: { findMany: jest.fn().mockResolvedValue(rows) } };
  return { prisma, service: new SemanticModelSourcesService(prisma as any) };
}

async function errorOf(promise: Promise<unknown>) {
  const error = await promise.then(
    () => undefined,
    (e: unknown) => e,
  );
  expect(error).toBeInstanceOf(HttpException);
  return { status: (error as HttpException).getStatus(), body: (error as HttpException).getResponse() as any };
}

describe('SemanticModelSourcesService', () => {
  it('returns the sources of the model in order of position', async () => {
    const { service, prisma } = serviceWith([row('a', 'c1', 'ventas'), row('b', 'c2', null, 's3')]);
    expect(await service.sourcesOf('m1')).toEqual([
      { key: 'a', connectionId: 'c1', connectionName: 'A', dbType: 'postgresql', databaseName: 'ventas' },
      { key: 'b', connectionId: 'c2', connectionName: 'B', dbType: 's3', databaseName: null },
    ]);
    expect(prisma.semanticModelSource.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { semanticModelId: 'm1' }, orderBy: { position: 'asc' } }),
    );
  });

  it('gives every dataset the one source of a single-source model, whatever its source says', async () => {
    const { service } = serviceWith([row('a', 'c1', 'other')]);
    for (const name of ['orders', 'file', 'short']) {
      expect(await service.sourceOfDataset(model, name)).toMatchObject({ key: 'a' });
    }
    expect(await service.connectionFor(model, 'orders')).toEqual({ connectionId: 'c1', databaseName: 'other', dbType: 'postgresql' });
  });

  it('matches the database of the dataset, without case or quotes', async () => {
    const { service } = serviceWith([row('a', 'c1', 'VENTAS'), row('b', 'c2', 'almacen')]);
    expect(await service.sourceOfDataset(model, 'quoted')).toMatchObject({ key: 'a' });
    expect(await service.sourceOfDataset(model, 'stock')).toMatchObject({ key: 'b' });
  });

  it('prefers the exact database over a source that covers every database', async () => {
    const { service } = serviceWith([row('any', 'c1', null), row('exact', 'c2', 'ventas')]);
    expect(await service.sourceOfDataset(model, 'orders')).toMatchObject({ key: 'exact' });
    expect(await service.sourceOfDataset(model, 'stock')).toMatchObject({ key: 'any' });
    expect(await service.connectionFor(model, 'stock')).toEqual({ connectionId: 'c1', databaseName: 'almacen', dbType: 'postgresql' });
  });

  it.each([
    ['two sources on one database', [row('a', 'c1', 'ventas'), row('b', 'c2', 'ventas')], 'orders'],
    ['two sources without a database', [row('a', 'c1', null), row('b', 'c2', null)], 'orders'],
    ['no source on the database', [row('a', 'c1', 'x'), row('b', 'c2', 'y')], 'orders'],
    ['a source that names no database', [row('a', 'c1', 'ventas'), row('b', 'c2', null)], 'file'],
    ['a two-part source', [row('a', 'c1', 'ventas'), row('b', 'c2', 'x')], 'short'],
  ])('never guesses with %s', async (_label, rows, dataset) => {
    const { service } = serviceWith(rows);
    expect(await service.sourceOfDataset(model, dataset)).toBeNull();
    const { status, body } = await errorOf(service.connectionFor(model, dataset));
    expect(status).toBe(422);
    expect(body).toMatchObject({ code: 'SOURCE_REQUIRED', details: { dataset } });
  });

  it('is null, then SOURCE_REQUIRED, for a model without a source', async () => {
    const { service } = serviceWith([]);
    expect(await service.sourceOfDataset(model, 'orders')).toBeNull();
    expect((await errorOf(service.connectionFor(model, 'orders'))).status).toBe(422);
  });

  it('answers 404 for a dataset the model does not have', async () => {
    const { service } = serviceWith([row('a', 'c1', 'ventas')]);
    for (const call of [service.sourceOfDataset(model, 'nope'), service.connectionFor(model, 'nope')]) {
      const { status, body } = await errorOf(call);
      expect(status).toBe(404);
      expect(body.code).toBe('DATASET_NOT_FOUND');
    }
  });
});
