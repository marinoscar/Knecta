/**
 * The reasons `no_warehouse` and `unity_catalog_required` (SCE.10): a
 * warehouse that does not run, and a workspace without Unity Catalog, as the
 * catalog reads, the routes, schema drift and the Ontology Doctor say them.
 * On fakes; not verified on a real workspace.
 */
import { HttpException, NotFoundException } from '@nestjs/common';
import { NoWarehouseError, UnityCatalogRequiredError } from '../../../connections/drivers/warehouse-error';
import { doctorFixture } from '../../../ontologies/doctor/__tests__/doctor-fixture';
import { readCatalog as doctorCatalog, warehouseOf } from '../../../ontologies/doctor/__tests__/fake-warehouse';
import { readModelDrift } from '../../regeneration/source-drift';
import { SOURCES, twoSourceModel } from '../../sources/__tests__/two-sources.fixture';
import { catalogCallError, readTables } from '../catalog-listing';

// A stopped warehouse is often found out by a session that does not open in time
const stopped = () => new NoWarehouseError('Connection timed out: the SQL warehouse did not answer.');
const CASES: [string, () => Error, number][] = [
  ['no_warehouse', stopped, 503],
  ['unity_catalog_required', () => new UnityCatalogRequiredError(), 422],
];

describe.each(CASES)('%s', (reason, error, status) => {
  const failing = () => ({
    listTables: jest.fn(async () => Promise.reject(error())),
    listColumns: jest.fn(async () => Promise.reject(error())),
  });

  it('is the reason of a catalog read', async () => {
    await expect(readTables(failing(), { connectionId: 'c', databaseName: 'd' }, 's')).resolves.toEqual({
      status: 'inconclusive',
      reasonCode: reason,
    });
  });

  it('is answered by a discovery route with its status', () => {
    const answer = catalogCallError('c', error()) as HttpException;
    expect(answer.getStatus()).toBe(status);
    expect(answer.getResponse()).toMatchObject({
      code: status === 422 ? 'SOURCE_NOT_DISCOVERABLE' : 'CATALOG_UNAVAILABLE',
    });
    expect(JSON.stringify(answer.getResponse())).toContain(reason);
  });

  it('makes a source unavailable in schema drift, with nothing reported as gone', async () => {
    const out = await readModelDrift(failing(), twoSourceModel(), SOURCES, [], []);
    expect(out.status).toBe('inconclusive');
    expect(out.sources).toEqual([
      { key: 'ventas', status: 'unavailable', reasonCode: reason },
      { key: 'ops', status: 'unavailable', reasonCode: reason },
    ]);
    expect(out.removedTables).toEqual([]);
    expect(out.counts).toMatchObject({ removedTables: 0, removedColumns: 0 });
  });

  it('is the reason the Ontology Doctor gives, with no table reported as missing', async () => {
    const input = doctorFixture();
    const result = await doctorCatalog(
      input,
      warehouseOf(input, (w) => {
        for (const schema of ['crm', 'sales', 'ops', 'finance']) w.schemaErrors.set(schema, error());
      }),
    );
    expect(result.missingTables).toEqual([]);
    const said = [...result.unreadableSchemas, ...result.unreadable];
    expect(said.length).toBeGreaterThan(0);
    expect(new Set(said.map((u) => u.reason))).toEqual(new Set([reason]));
  });
});

it('answers any other failure of the data source without its text, and leaves an answer of Knecta as it is', () => {
  const answer = catalogCallError('c', new Error('getaddrinfo ENOTFOUND host-of-the-connection'));
  expect(answer.getStatus()).toBe(503);
  expect(answer.getResponse()).toEqual({
    code: 'CATALOG_UNAVAILABLE',
    message: 'The catalog of the data source could not be read',
    details: { reason: 'discovery_failed' },
  });
  const own = new NotFoundException('Connection not found');
  expect(catalogCallError('c', own)).toBe(own);
});
