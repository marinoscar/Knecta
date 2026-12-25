/**
 * The sensitive columns of the datasets a statement reads (#858). Pure.
 *
 * The deny patterns (`dataAgent.valueIndex.denyPatterns`) name fields, and a
 * statement names columns: the field `ssn` can read the column `c17`, and a
 * query dataset can give a sensitive column another name. `sensitiveColumnsOf`
 * extends the patterns by those columns, read from the stored datasets, so the
 * derivation of `sensitiveColumnsOfQuery` finds them too.
 */
import { namesInExpression, type DenyMatcher } from '../../ontologies/value-index/deny-patterns';
import type { OSIDataset } from '../agent/osi/types';
import { sensitiveFieldsOfQueryDataset } from './dataset-query';
import { isQueryDataset } from './dataset-source';

export interface SensitiveColumnMatcher extends DenyMatcher {
  /** Whether a dataset the statement reads has such a field. */
  readonly any: boolean;
}

export function sensitiveColumnsOf(datasets: readonly unknown[], deny: DenyMatcher): SensitiveColumnMatcher {
  const columns = new Set<string>();
  const derived: Array<(column: string) => boolean> = [];
  let any = false;
  for (const dataset of datasets as Array<Partial<OSIDataset> | null>) {
    const ofQuery = isQueryDataset(dataset) ? sensitiveFieldsOfQueryDataset(dataset, deny) : null;
    if (ofQuery) {
      derived.push(ofQuery);
      // A sensitive column of its query need not be a field of the model
      any ||= namesInExpression(String(dataset?.source ?? '')).some((n) => deny.name(n));
    }
    for (const field of Array.isArray(dataset?.fields) ? dataset!.fields! : []) {
      if (!field?.name) continue;
      const expressions = (field.expression?.dialects ?? []).map((d) => d?.expression).filter((e): e is string => typeof e === 'string' && e.trim() !== '');
      const read = expressions.length > 0 ? expressions : [field.name];
      // As `staticSkipReason` of the value index, and by the column it reads
      const matches =
        deny.name(field.name) ||
        deny.name(field.label?.replace(/\s+/g, '_')) ||
        read.some((e) => namesInExpression(e).some((n) => deny.name(n)) || (ofQuery?.(e) ?? false));
      if (!matches) continue;
      any = true;
      for (const name of read.flatMap(namesInExpression)) columns.add(name.toLowerCase());
    }
  }
  const name = (value: string | null | undefined): boolean => !!value && (deny.name(value) || columns.has(value.trim().toLowerCase()) || derived.some((d) => d(value)));
  return { any, name, expression: (sql) => deny.expression(sql) || namesInExpression(sql).some(name) };
}
