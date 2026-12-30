/**
 * The words of a table or column name, in lower case: split at separators and
 * camelCase, without the numbers at their end. Pure.
 */
export function nameWords(name: string): string[] {
  return name
    .replace(/(\p{Ll}|\p{N})(\p{Lu})/gu, '$1 $2')
    .replace(/(\p{Lu})(\p{Lu}\p{Ll})/gu, '$1 $2')
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .map((w) => w.replace(/\p{N}+$/u, ''))
    .filter((w) => w !== '');
}

/** Words that say, at the end of a name, that a column identifies something. */
const KEY_WORDS = new Set(['id', 'ids', 'key', 'code', 'uuid', 'guid', 'sk', 'pk', 'fk', 'seq', 'sequence', 'ref', 'identifier', 'number', 'no', 'num', 'nr', 'nbr']);
/** Those that also say it in front (`id_customer`). Not the others: `num_orders` is a count and `ref_price` a price. */
const LEADING_KEY_WORDS = new Set(['id', 'uuid', 'guid', 'sk', 'pk']);
/** Written without a separator: `custkey`, `BARCODE`, `invoicenumber`. Not `id`: `paid` and `ORDERID` cannot be told apart. */
const KEY_ENDING = /(?:key|code|number|uuid|guid)$/;

/**
 * Whether the name of a column reads like a key or an identifier (#775), by
 * its words (separators and camelCase; case and a number at the end do not
 * count): `order_id`, `orderId`, `CUSTOMER_NO`, not `paid` or `notes`. Pure.
 */
export function isKeyLikeName(name: string): boolean {
  const words = nameWords(name);
  const last = words[words.length - 1];
  return last !== undefined && (KEY_WORDS.has(last) || KEY_ENDING.test(last) || LEADING_KEY_WORDS.has(words[0]));
}
