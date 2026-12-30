import { escapeLike } from './like';

describe('escapeLike', () => {
  it.each([
    ['plain text', 'plain text'],
    ['50%', '50\\%'],
    ['a_b', 'a\\_b'],
    ['back\\slash', 'back\\\\slash'],
    ['%_\\%', '\\%\\_\\\\\\%'],
    ['', ''],
  ])('takes %j as itself', (text, pattern) => expect(escapeLike(text)).toBe(pattern));
});
