/**
 * An invented shop for the specs of how generation uses evidence (#1348):
 * claims read from real statements by the code of a run, and datasets over the
 * same tables. A dataset and a field are deliberately named unlike their table
 * and column.
 */
import type { OSIDataset } from '../../agent/osi/types';
import type { RunSource } from '../../sources/run-sources';
import { collectClaims, type EvidenceStatement } from '../aggregate';
import { observedUsage, type ObservedUsage } from '../observed-usage';
import { shopVocabulary, statement } from './fixtures';

export const SHOP_SOURCES: RunSource[] = [{ key: 'shop', connectionId: 'conn-1', databaseName: 'shopdb', dbType: 'postgresql' }];

const ext = (values: Record<string, unknown>) => [{ vendor_name: 'COMMON', data: JSON.stringify({ knecta: values }) }];

/** `fields` are `name` or `name=column`. */
export const shopDataset = (name: string, table: string, fields: string[], more: Record<string, unknown> = {}): OSIDataset =>
  ({
    name,
    source: `shopdb.sales.${table}`,
    fields: fields.map((f) => {
      const [field, column = field] = f.split('=');
      return { name: field, expression: { dialects: [{ dialect: 'ANSI_SQL', expression: column }] }, custom_extensions: ext({ data_type: 'integer' }) };
    }),
    ...more,
  }) as unknown as OSIDataset;

export const purchases = () => shopDataset('purchases', 'orders', ['number=order_id', 'buyer=customer_id', 'status', 'channel', 'total=amount', 'order_date']);
export const buyers = () => shopDataset('buyers', 'customers', ['id=customer_id', 'region', 'email']);

export const inView = (sql: string, ref = 'sales.v_orders', change: Partial<EvidenceStatement> = {}): EvidenceStatement =>
  statement(sql, { sourceKind: 'view', sourceRef: ref, ...change });
export const inFile = (sql: string, ref = 'part-sql', change: Partial<EvidenceStatement> = {}): EvidenceStatement =>
  statement(sql, { sourceKind: 'sql_file', sourceRef: ref, ...change });

/** The usage of statements, read as a run reads them. */
export async function usageOf(...statements: EvidenceStatement[]): Promise<ObservedUsage[]> {
  const { claims } = await collectClaims(statements, shopVocabulary());
  return observedUsage(claims);
}
