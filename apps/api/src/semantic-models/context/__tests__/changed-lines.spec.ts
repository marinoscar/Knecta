import { runToEnd } from '../../../common/utils/yield-to-event-loop';
import { changedLines, rangesOf, readLines } from '../changed-lines';

/** The lines of each text that are reported as changed. */
function changed(before: string, after: string, indentation = false) {
  const known = new Map<string, number>();
  const a = runToEnd(readLines(before, known, indentation));
  const b = runToEnd(readLines(after, known, indentation));
  const out = runToEnd(changedLines(a.ids, b.ids));
  return {
    before: rangesOf(a, out.before).map(([start, end]) => before.slice(start, end)),
    after: rangesOf(b, out.after).map(([start, end]) => after.slice(start, end)),
  };
}

describe('changed lines of two texts (SCE.7, #1341)', () => {
  it('reports nothing for the same text', () => {
    expect(changed('one\ntwo\nthree', 'one\ntwo\nthree')).toEqual({ before: [], after: [] });
  });

  it('ignores blank lines, spacing inside a line, line endings and page breaks', () => {
    expect(changed('one\ntwo words\nthree', '\n one \r\n\r\ntwo \t  words\fthree\n\n')).toEqual({ before: [], after: [] });
  });

  it('reports only an inserted line, not the lines that moved down', () => {
    expect(changed('one\ntwo\nthree', 'one\nnew\ntwo\nthree')).toEqual({ before: [], after: ['new'] });
  });

  it('reports a removed and a changed line on the side that has it', () => {
    expect(changed('one\ntwo\nthree\nfour\nfive', 'one\nthree\nFOUR\nfive')).toEqual({ before: ['two', 'four'], after: ['FOUR'] });
  });

  it('reports a line that changed between two lines that did not', () => {
    const lines = Array.from({ length: 5000 }, (_, i) => `line ${i}`);
    const next = [...lines];
    next[2500] = 'changed';
    expect(changed(lines.join('\n'), next.join('\n'))).toEqual({ before: ['line 2500'], after: ['changed'] });
  });

  it('takes a stretch without a line that both have once as changed whole', () => {
    expect(changed('x\nx\nx', 'y\ny')).toEqual({ before: ['x', 'x', 'x'], after: ['y', 'y'] });
  });

  it('reads indentation only when it says something', () => {
    expect(changed('a:\n  b: 1', 'a:\n    b: 1')).toEqual({ before: [], after: [] });
    expect(changed('a:\n  b: 1', 'a:\n    b: 1', true)).toEqual({ before: ['  b: 1'], after: ['    b: 1'] });
  });

  it('cuts JSON without line ends after its objects, so one changed object is one line', () => {
    const json = (note: string) => `[{"table":"orders","note":"${note}"},{"table":"customers","note":"same"}]`;
    expect(changed(json('old'), json('new'))).toEqual({ before: ['[{"table":"orders","note":"old"},'], after: ['[{"table":"orders","note":"new"},'] });
  });

  it('pauses between stretches of lines, for a long text', () => {
    const text = Array.from({ length: 9000 }, (_, i) => `line ${i}`).join('\n');
    const steps = readLines(text, new Map(), false);
    let pauses = 0;
    while (!steps.next().done) pauses++;
    expect(pauses).toBeGreaterThanOrEqual(4);
  });
});
