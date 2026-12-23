/**
 * Which columns can be keys across sources, and what is changed in their
 * values before they are compared (#645, design record section 12.3). Pure.
 */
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
