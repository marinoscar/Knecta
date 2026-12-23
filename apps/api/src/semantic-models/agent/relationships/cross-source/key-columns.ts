/**
 * Which columns can be keys across sources, and what is changed in their
 * values before they are compared (#645, design record section 12.3). Pure.
 */
import type { ColumnInfo } from '../../../../connections/drivers/driver.interface';
import type { KeyColumn, KeyColumnKind } from '../../../../discovery/key-read-sql';
import { typeFamily } from '../prove-relationship';

const FLOAT = /^(float|float4|float8|double|double precision|real)\b/i;

/** How a column of this type is compared; null when it cannot be a key across sources. */
export function keyColumnKind(dataType: string | null | undefined): KeyColumnKind | null {
  switch (typeFamily(dataType)) {
    case 'integer':
      return 'integer';
    case 'decimal':
      return FLOAT.test(String(dataType).trim()) ? 'float' : 'decimal';
    case 'text':
      return 'text';
    default:
      return null;
  }
}

/**
 * Whether a column of the catalog holds integers only: an integer type or a
 * decimal with scale 0, such as the NUMBER(38,0) that Snowflake lists as
 * `NUMBER`. A decimal without a scale can hold fractions and is not one.
 */
export function isIntegerColumn(column: Pick<ColumnInfo, 'dataType'> & Partial<Pick<ColumnInfo, 'nativeType' | 'numericScale'>>): boolean {
  const family = typeFamily(column.dataType);
  if (family !== 'decimal' || FLOAT.test(column.dataType.trim())) return family === 'integer';
  // The data lake drivers keep DECIMAL(18,0) as the native type only
  return column.numericScale != null ? Number(column.numericScale) === 0 : typeFamily(column.nativeType) === 'integer';
}

export const isNumberKind = (kind: KeyColumnKind): boolean => kind !== 'text';

export type KeyCoercion = 'text_cast' | 'trim' | 'case' | 'integral_numbers' | 'composite_key';

/** The changes made to the values of these columns. */
export function keyCoercions(columns: readonly KeyColumn[], isComposite: boolean): KeyCoercion[] {
  const has = (...kinds: KeyColumnKind[]) => columns.some((c) => kinds.includes(c.kind));
  return [
    'text_cast',
    ...(has('text') ? (['trim', 'case'] as const) : []),
    ...(has('decimal', 'float') ? (['integral_numbers'] as const) : []),
    ...(isComposite ? (['composite_key'] as const) : []),
  ];
}
