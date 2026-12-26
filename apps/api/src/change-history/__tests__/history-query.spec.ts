import { CHANGE_ACTIONS } from '../change-types';
import { ACTIONS_OF_TYPE, historyListQuerySchema, ParseVersionPipe } from '../history-query';

describe('what the history routes take (#1166)', () => {
  it('gives every action one type, but the baseline', () => {
    const typed = Object.values(ACTIONS_OF_TYPE).flat();
    expect([...typed].sort()).toEqual(CHANGE_ACTIONS.filter((a) => a !== 'baseline').sort());
  });

  it('reads an empty value as none, and an instant in any time zone', () => {
    expect(historyListQuerySchema.parse({ type: '', userId: '', q: '', from: '', to: '' })).toEqual({ page: 1, pageSize: 25 });
    expect(historyListQuerySchema.parse({ from: '2026-12-01T00:00:00-06:00' }).from).toEqual(new Date('2026-12-01T06:00:00Z'));
  });

  it('takes a version number, and names the parameter when it is not one', () => {
    const pipe = new ParseVersionPipe();
    const read = (value: string) => pipe.transform(value, { type: 'param', data: 'version' });
    expect(read('48')).toBe(48);
    expect(() => read('0')).toThrow();
    try {
      read('1e3');
    } catch (error: any) {
      expect(error.getZodError().issues[0].path).toEqual(['version']);
    }
    expect.assertions(3);
  });
});
