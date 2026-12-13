import { buildStepResultEvent, STEP_RESULT_MAX_ROWS } from './step-result-event';

describe('buildStepResultEvent', () => {
  it('caps rows at 50 and reports the full row count', () => {
    const rows = Array.from({ length: 120 }, (_, i) => [i, `r${i}`]);
    const event = buildStepResultEvent(3, { columns: ['id', 'name'], rows, rowCount: 120 });

    expect(STEP_RESULT_MAX_ROWS).toBe(50);
    expect(event).toMatchObject({ type: 'step_result', stepId: 3, columns: ['id', 'name'], rowCount: 120, truncated: true });
    expect(event.rows).toHaveLength(50);
    expect(event.rows[49]).toEqual([49, 'r49']);
  });

  it('is not truncated when every row fits', () => {
    const event = buildStepResultEvent(1, { columns: ['a'], rows: [[1], [2]], rowCount: 2 });
    expect(event.truncated).toBe(false);
    expect(event.rows).toEqual([[1], [2]]);
  });

  it('turns warehouse values into JSON-safe cells', () => {
    const event = buildStepResultEvent(1, {
      columns: ['big', 'date', 'nul', 'undef', 'obj', 'nan', 'bool', 'buf'],
      rows: [[BigInt('9007199254740993'), new Date('2026-01-02T03:04:05Z'), null, undefined, { a: 1 }, NaN, true, Buffer.from('abc')]],
      rowCount: 1,
    });

    expect(event.rows[0]).toEqual(['9007199254740993', '2026-01-02T03:04:05.000Z', null, null, '{"a":1}', 'NaN', true, '<3 bytes>']);
    expect(() => JSON.stringify(event)).not.toThrow();
  });
});
