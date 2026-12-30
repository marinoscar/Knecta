/**
 * The switch of Databricks discovery (SCE.10): the driver is written and not
 * verified on a real workspace, so no feature may reach it for discovery.
 * The routes that refuse it have their own cases in the integration specs.
 */
import { HttpException } from '@nestjs/common';
import { datasetQueryDialect } from '../../../semantic-models/sources/dataset-relation';
import { assertCanListTables } from '../../source-discoverable';
import { getDiscoveryDriver, getDriver, supportsDiscovery, tableSearchReach } from '../index';

it('offers no discovery, no catalog search and no dataset query for databricks', () => {
  expect(supportsDiscovery('databricks')).toBe(false);
  expect(tableSearchReach('databricks')).toBeUndefined();
  expect(datasetQueryDialect('databricks')).toBeNull();
  expect(() => getDiscoveryDriver('databricks')).toThrow('Schema discovery not yet implemented for databricks');
});

it('still tests a databricks connection', () => {
  expect(getDriver('databricks')).toHaveProperty('testConnection');
});

it('refuses to list its tables with 422 SOURCE_NOT_DISCOVERABLE', () => {
  let refused: HttpException | undefined;
  try {
    assertCanListTables({ id: 'c1', dbType: 'databricks' });
  } catch (error) {
    refused = error as HttpException;
  }
  expect(refused?.getStatus()).toBe(422);
  expect(refused?.getResponse()).toMatchObject({ code: 'SOURCE_NOT_DISCOVERABLE', details: { connectionId: 'c1', reason: 'no_discovery' } });
});
