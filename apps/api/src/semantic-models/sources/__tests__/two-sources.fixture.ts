/**
 * Two sources with the same `schema.table` names (#639): `ventas` (database
 * `erp`) and `ops`, each with `public.orders` and `public.customers`.
 */
import type { OSIDataset, OSIField } from '../../agent/osi/types';
import type { TableProfile } from '../../agent/profile/table-profile';
import type { SourceRef } from '../dataset-source';

export const SOURCES: SourceRef[] = [
  { key: 'ventas', connectionId: 'conn-ventas', databaseName: 'erp' },
  { key: 'ops', connectionId: 'conn-ops', databaseName: 'ops' },
];

export const extension = (values: Record<string, unknown>) => [{ vendor_name: 'COMMON', data: JSON.stringify({ knecta: values }) }];

export const field = (name: string, dataType = 'integer'): OSIField => ({
  name,
  label: name,
  expression: { dialects: [{ dialect: 'ANSI_SQL', expression: name }] },
  ai_context: { synonyms: [] },
  custom_extensions: extension({ data_type: dataType, ...(name === 'id' ? { is_primary_key: true } : {}) }),
});

export const dataset = (name: string, source: string, sourceKey: string | null, fields: OSIField[], extra: Partial<OSIDataset> = {}): OSIDataset => ({
  name,
  source,
  fields,
  ...(sourceKey ? { custom_extensions: extension({ source_key: sourceKey }) } : {}),
  ...extra,
});

export function twoSourceDatasets(): OSIDataset[] {
  return [
    dataset('orders', 'erp.public.orders', 'ventas', [field('id'), field('customer_id'), field('amount', 'numeric')], { primary_key: ['id'] }),
    dataset('customers', 'erp.public.customers', 'ventas', [field('id'), field('name', 'text')], { primary_key: ['id'] }),
    dataset('ops_orders', 'ops.public.orders', 'ops', [field('id'), field('customer_id'), field('amount', 'numeric')], { primary_key: ['id'] }),
    dataset('ops_customers', 'ops.public.customers', 'ops', [field('id'), field('name', 'text')], { primary_key: ['id'] }),
  ];
}

export function twoSourceModel(): any {
  return {
    version: '0.1.1',
    semantic_model: [
      {
        name: 'shop',
        datasets: twoSourceDatasets(),
        relationships: [
          { name: 'orders_customers', from: 'orders', to: 'customers', from_columns: ['customer_id'], to_columns: ['id'] },
          { name: 'ops_orders_customers', from: 'ops_orders', to: 'ops_customers', from_columns: ['customer_id'], to_columns: ['id'] },
        ],
        metrics: [],
      },
    ],
  };
}

export function profile(sourceKey: 'ventas' | 'ops', name: string, columns: string[], extra: Partial<TableProfile> = {}): TableProfile {
  return {
    sourceKey,
    database: sourceKey === 'ventas' ? 'erp' : 'ops',
    schema: 'public',
    name,
    table: `public.${name}`,
    status: 'complete',
    rowCountEstimate: sourceKey === 'ventas' ? 100 : 7,
    sampledRows: 100,
    declaredUniqueKeys: [],
    uniqueKeyCandidates: [],
    foreignKeys: [],
    columns: columns.map((c) => ({ name: c, dataType: 'integer', kind: 'numeric', isPrimaryKey: c === 'id' })),
    ...extra,
  } as unknown as TableProfile;
}
