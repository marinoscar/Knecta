/** The number of pages of a paged list: 0 for an empty one. The only place that computes it. */
export function totalPagesOf(total: number, pageSize: number): number {
  return pageSize > 0 ? Math.ceil(total / pageSize) : 0;
}
