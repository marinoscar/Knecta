import { totalPagesOf } from '../paging';

describe('totalPagesOf', () => {
  it.each([
    [0, 20, 0],
    [1, 20, 1],
    [20, 20, 1],
    [21, 20, 2],
    // The device sessions take any number: never Infinity, which JSON sends as null
    [5, 0, 0],
  ])('%i items, %i per page: %i', (total, pageSize, pages) => expect(totalPagesOf(total, pageSize)).toBe(pages));
});
