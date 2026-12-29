/**
 * Table families (#1346): names that differ only by a date or a shard suffix
 * (`events_20260101`, `events_20260102`; `orders_shard_3`) are parts of one
 * logical table. Pure.
 */

const YEAR = '(?:19|20)\\d{2}';
const MONTH = '(?:0[1-9]|1[0-2])';
const DAY = '(?:0[1-9]|[12]\\d|3[01])';
/** `_2026`, `_202601`, `_2026_01`, `_20260101`, `_2026_01_01`, `_2026q1`, `_p2026_01`, `_y2026m01`; hours too. */
const DATE_SUFFIX = new RegExp(`[_$](?:p|y)?${YEAR}(?:_?q[1-4]|_?m?${MONTH}(?:_?d?${DAY}(?:_?(?:[01]\\d|2[0-3]))?)?)?$`, 'i');
/** `_shard_3`, `_shard3`, `_part_12`, `_partition_4`, `_p3`, `_s07`; a bare number only with two digits or more (`_00`, `_12`). */
const SHARD_SUFFIX = /[_$](?:(?:shard|part|partition)_?\d{1,5}|[ps]\d{1,5}|\d{2,5})$/i;

/**
 * The name of the family without its suffix, in lower case; null for a name
 * without one. A single digit alone is no suffix: `address_1` and `address_2`
 * are more often two tables than two shards.
 */
export function familyOf(name: string): string | null {
  const stem = name.replace(DATE_SUFFIX, '');
  const family = stem !== name ? stem : name.replace(SHARD_SUFFIX, '');
  return family !== name && /\p{L}/u.test(family) ? family.toLowerCase() : null;
}
