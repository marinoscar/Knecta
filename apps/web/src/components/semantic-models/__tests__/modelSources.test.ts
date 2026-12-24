import { describe, expect, it } from 'vitest';
import { datasetOfTable, datasetSourceLabel, placeOfDataset, requestLabel, sourceChoice, sourceLabel, tableId, tableRequest } from '../modelSources';
import { metricVerdictSentence } from '../review/metricEvidence';
import { sourceNames } from '../sourceNames';

const source = (key: string, databaseName: string | null, connectionName = key) => ({ key, connectionId: `id-${key}`, connectionName, dbType: 'postgresql', databaseName });
const SALES = source('sales', 'retail', 'Warehouse');
const OPS = source('ops', 'OPS', 'Warehouse');
const LAKE = source('lake', null, 'Data lake');
const stated = (name: string, from: string, key: string) => ({ name, source: from, custom_extensions: [{ vendor_name: 'COMMON', data: JSON.stringify({ knecta: { source_key: key } }) }] });

describe('sources of a model (#647)', () => {
  it('splits a source name with quoted parts', () => {
    expect(sourceNames('retail.public.orders')).toEqual(['retail', 'public', 'orders']);
    expect(sourceNames('"my.db"."public"."a.b"')).toEqual(['my.db', 'public', 'a.b']);
    expect(sourceNames(undefined)).toBeNull();
  });

  it('finds the source of a dataset by its key, then by the one source of its database', () => {
    const all = [SALES, OPS, LAKE];
    expect(placeOfDataset(stated('a', 'retail.public.a', 'ops'), all)?.source).toBe(OPS);
    expect(placeOfDataset(stated('a', 'retail.public.a', 'gone'), all)).toBeNull();
    expect(placeOfDataset({ source: 'RETAIL.public.a' }, all)?.source).toBe(SALES);
    expect(placeOfDataset({ source: 'files.public.a' }, all)).toEqual({ source: LAKE, database: 'files' });
    expect(placeOfDataset({ source: 'public.a' }, all)).toBeNull();
    expect(placeOfDataset({ source: 'public.a' }, [SALES])?.source).toBe(SALES);
    expect(datasetSourceLabel({ source: 'public.a' }, all)).toBe('Not known');
  });

  it('adds the database to a connection name that two sources share', () => {
    expect(sourceLabel(SALES, [SALES, OPS])).toBe('Warehouse · retail');
    expect(sourceLabel(LAKE, [SALES, LAKE])).toBe('Data lake');
  });

  it('names a table by its name alone in a model with one source', () => {
    expect(tableRequest({ table: 'public.a' }, [SALES])).toBe('public.a');
    expect(tableRequest({ table: 'public.a', sourceKey: 'sales' }, [SALES])).toBe('public.a');
    expect(sourceChoice({ sourceKey: 'sales' }, [SALES])).toBeUndefined();
    expect(tableId({ table: 'public.a' })).toBe('public.a');
    expect(datasetSourceLabel({ source: 'retail.public.a' }, [SALES])).toBeNull();
  });

  it('names the source of a table with several, and tells namesakes apart', () => {
    const request = tableRequest({ table: 'public.a', sourceKey: 'ops' }, [SALES, OPS]);
    expect(request).toEqual({ sourceKey: 'ops', schema: 'public', table: 'a' });
    expect(requestLabel(request, [SALES, OPS])).toBe('public.a (Warehouse · OPS)');
    expect(tableId({ table: 'public.a', sourceKey: 'ops' })).not.toBe(tableId({ table: 'public.a', sourceKey: 'sales' }));
    const document = { semantic_model: [{ datasets: [stated('a', 'retail.public.a', 'sales'), stated('ops_a', 'OPS.public.a', 'ops')] }] };
    expect(datasetOfTable(document, { table: 'public.a', sourceKey: 'ops' }, [SALES, OPS])).toBe('ops_a');
  });

  it('says that a metric over several connections cannot be tested', () => {
    expect(metricVerdictSentence({ checkStatus: 'not_checked', reasonCode: 'cross_source_metric', evidence: {} } as never)).toBe(
      'Uses tables of several connections, so it cannot be tested.',
    );
  });
});
