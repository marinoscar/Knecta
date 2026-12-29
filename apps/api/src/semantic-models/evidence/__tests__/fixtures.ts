/** A small invented shop vocabulary for the specs of evidence from SQL (#1346). */
import { DEFAULT_VALUE_INDEX_DENY_PATTERNS } from '../../../common/schemas/settings.schema';
import type { EvidenceStatement } from '../aggregate';
import { compileVocabulary, type EvidenceTableInput, type EvidenceVocabulary } from '../vocabulary';

const column = (name: string, isText = false, distinctCount: number | null = null) => ({ name, isText, distinctCount });

/** `status`, `channel` and `region` may show a value; `payload` has too many values, `email` is denied by its name. */
export const SHOP_TABLES: EvidenceTableInput[] = [
  {
    sourceKey: 'shop',
    database: 'shopdb',
    schema: 'sales',
    name: 'orders',
    columns: [column('order_id'), column('customer_id'), column('status', true, 5), column('channel', true, 3), column('payload', true, 100_000), column('amount'), column('order_date')],
  },
  {
    sourceKey: 'shop',
    database: 'shopdb',
    schema: 'sales',
    name: 'customers',
    columns: [column('customer_id'), column('region', true, 8), column('email', true, 9)],
  },
];

export const shopVocabulary = (change: Partial<Parameters<typeof compileVocabulary>[0]> = {}): EvidenceVocabulary =>
  compileVocabulary({ tables: SHOP_TABLES, denyPatterns: [...DEFAULT_VALUE_INDEX_DENY_PATTERNS], maxValuesPerField: 1000, ...change });

export const statement = (text: string, change: Partial<EvidenceStatement> = {}): EvidenceStatement => ({
  text,
  dialect: 'postgresql',
  defaultDatabase: 'shopdb',
  defaultSchema: 'sales',
  sourceKind: 'query_history',
  ...change,
});
