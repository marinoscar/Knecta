import { AnswerStoppedError, refuseWhenStopped, untilStopped } from './answer-end';

describe('answer end (#817)', () => {
  it('untilStopped gives the result of work that ends first', async () => {
    await expect(untilStopped(new AbortController().signal, Promise.resolve(1))).resolves.toBe(1);
  });

  it('untilStopped rejects at once, whatever the work still does', async () => {
    const stop = new AbortController();
    const waiting = untilStopped(stop.signal, new Promise(() => undefined));
    stop.abort();
    await expect(waiting).rejects.toBeInstanceOf(AnswerStoppedError);
    await expect(untilStopped(stop.signal, Promise.resolve(1))).rejects.toBeInstanceOf(AnswerStoppedError);
  });

  it('refuseWhenStopped sends no further call, and keeps `this` and plain properties', () => {
    const warehouse = { name: 'w', sent: [] as string[], executeQuery(sql: string) { this.sent.push(sql); return this.name; } };
    const stop = new AbortController();
    const guarded = refuseWhenStopped(warehouse, stop.signal);

    expect(guarded.executeQuery('one')).toBe('w');
    expect(guarded.name).toBe('w');
    stop.abort();
    expect(() => guarded.executeQuery('two')).toThrow(AnswerStoppedError);
    expect(warehouse.sent).toEqual(['one']);
  });
});
