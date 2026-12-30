/**
 * "Mine" and "Shared with me" in the lists of connections, semantic models and
 * ontologies. The list routes have no filter by owner, so the pages are read
 * here, up to `MOST_SEARCHED` items, and cut into pages again.
 */
import type { ItemAccess } from '../types';

export type Ownership = 'mine' | 'shared';

/** Which items to keep, and who "me" is. */
export interface OwnedBy {
  kind: Ownership;
  userId: string;
}

/** The `owned` of a list hook for the choice of the filter; undefined for "All". */
export const ownedBy = (kind: Ownership | '', userId: string | undefined): OwnedBy | undefined => (kind && userId ? { kind, userId } : undefined);

interface Page<T> {
  items: T[];
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
}

/** The most the list routes give at once. */
const READ_SIZE = 100;
export const MOST_SEARCHED = 1000;

export const isOwnedBy = (item: { access?: ItemAccess }, userId: string): boolean => item.access?.owner?.id === userId;

/** One page of the items of an owner. `truncated`: there were more items than were searched. */
export async function ownedPage<T extends { access?: ItemAccess }, R extends Page<T>, P extends { page?: number; pageSize?: number }>(
  read: (params: P) => Promise<R>,
  params: P,
  owned: OwnedBy,
): Promise<R & { truncated: boolean }> {
  const readPage = (page: number) => read({ ...params, page, pageSize: READ_SIZE });
  const first = await readPage(1);
  const pages = Math.min(Math.ceil(first.total / READ_SIZE), MOST_SEARCHED / READ_SIZE);
  const rest = await Promise.all(Array.from({ length: Math.max(0, pages - 1) }, (_, i) => readPage(i + 2)));
  const kept = [first, ...rest].flatMap((r) => r.items).filter((item) => isOwnedBy(item, owned.userId) === (owned.kind === 'mine'));
  const pageSize = params.pageSize ?? 20;
  const totalPages = Math.ceil(kept.length / pageSize);
  // The page the reader was on can be gone, after a deletion
  const page = Math.max(1, Math.min(params.page ?? 1, totalPages));
  return {
    ...first,
    items: kept.slice((page - 1) * pageSize, page * pageSize),
    total: kept.length,
    page,
    pageSize,
    totalPages,
    truncated: first.total > MOST_SEARCHED,
  };
}
