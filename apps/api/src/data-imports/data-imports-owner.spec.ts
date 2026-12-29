import { DataImportsService } from './data-imports.service';

/** #1375: the connection of an import belongs to the person who ran it first. */
describe('DataImportsService: owner of the connection of an import', () => {
  it('sets the owner when the connection is made, and never changes it later', async () => {
    const tx = {
      dataConnection: { upsert: jest.fn(), updateMany: jest.fn() },
      dataImport: { update: jest.fn() },
    };
    const service = new DataImportsService({} as any, { get: jest.fn() } as any, {} as any, {} as any, {} as any);
    const job = { end: jest.fn(async (_status: string, options: { alongside: (t: unknown) => Promise<boolean> }) => options.alongside(tx)) };

    await (service as any).finish(job, { runId: 'run-1', userId: 'user-2', before: { id: 'imp-1', name: 'Ventas', connectionId: null } }, [], true);

    const [{ create, update }] = tx.dataConnection.upsert.mock.calls[0];
    expect(create).toMatchObject({ createdByUserId: 'user-2', ownerUserId: 'user-2' });
    expect(update).not.toHaveProperty('ownerUserId');
    expect(update).not.toHaveProperty('createdByUserId');
  });
});
