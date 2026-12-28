/** The real process, forked as in production (from TypeScript, through ts-node). */
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { WorkbookProcess } from '../workbook-process';
import { WorkbookError, MAX_ROWS } from '../workbook.types';
import { exampleInput, PARTS, THINGS } from './example';

jest.setTimeout(120_000);

const SPECS = [THINGS, PARTS];
let folder: string;
/** A worker that does `body` when it is asked. */
const worker = (name: string, body: string) => {
  const file = join(folder, `${name}.js`);
  writeFileSync(file, `process.on('message', () => { ${body} });`);
  return file;
};

beforeAll(() => (folder = mkdtempSync(join(tmpdir(), 'workbook-'))));
afterAll(() => rmSync(folder, { recursive: true, force: true }));

const service = (changes: Partial<WorkbookProcess> = {}) => Object.assign(new WorkbookProcess(), changes);

it('writes and reads in a process of its own', async () => {
  const workbooks = service();
  const input = exampleInput();

  const bytes = await workbooks.write(input);
  const read = await workbooks.read(bytes, SPECS);

  expect(Buffer.isBuffer(bytes)).toBe(true);
  expect(read.meta.format).toBe(input.format);
  expect(read.sheets.parts.rows).toEqual([{ row: 6, id: 'p:1', cells: { thing: 'first', part: 'wheel' } }]);
});

it('gives the code of the worker for a file that is no workbook or is too large', async () => {
  const workbooks = service();

  await expect(workbooks.read(Buffer.from('not a workbook'), SPECS)).rejects.toMatchObject({ code: 'workbook_unreadable' });
  await expect(workbooks.read(Buffer.alloc(10 * 1024 * 1024 + 1), SPECS)).rejects.toMatchObject({ code: 'workbook_too_large' });
  const input = exampleInput();
  input.sheets[0].rows = Array.from({ length: MAX_ROWS + 1 }, () => ({ id: null, cells: {} }));
  await expect(workbooks.write(input)).rejects.toMatchObject({ code: 'workbook_too_large' });
});

it('kills a process that never ends: workbook_too_slow, and the API goes on', async () => {
  const workbooks = service({ workerFile: worker('loop', 'for (;;) {}'), limitMs: 2_000 });
  let ticks = 0;
  const tick = setInterval(() => ticks++, 100);

  const failed = await workbooks.write(exampleInput()).catch((error) => error);
  clearInterval(tick);

  expect(failed).toBeInstanceOf(WorkbookError);
  expect(failed.code).toBe('workbook_too_slow');
  expect(ticks).toBeGreaterThan(5);
});

it('gives workbook_too_complex when the process runs out of memory', async () => {
  const hog = 'const all = []; for (;;) all.push(new Array(100000).fill(all.length));';

  await expect(service({ workerFile: worker('hog', hog), heapMb: 64 }).write(exampleInput())).rejects.toMatchObject({
    code: 'workbook_too_complex',
  });
});

it('gives workbook_process_stopped when the process ends by itself', async () => {
  await expect(service({ workerFile: worker('exit', 'process.exit(3);') }).write(exampleInput())).rejects.toMatchObject({
    code: 'workbook_process_stopped',
  });
});

it('holds one process at most for one person; their other work waits and another person goes on', async () => {
  const marks = join(folder, 'owners');
  const workbooks = service({
    workerFile: worker('owner', `require('fs').appendFileSync(${JSON.stringify(marks)}, 'x'); setInterval(() => {}, 1000);`),
  });
  const started = () => (existsSync(marks) ? readFileSync(marks, 'utf8').length : 0);
  const settle = () => new Promise((resolve) => setTimeout(resolve, 1_000));
  const controllers = [new AbortController(), new AbortController(), new AbortController()];
  const write = (at: number, owner: string) => workbooks.write(exampleInput(), controllers[at].signal, owner).catch((error) => error);

  const first = write(0, 'ana');
  const second = write(1, 'ana');
  while (started() < 1) await new Promise((resolve) => setTimeout(resolve, 50));
  await settle();
  expect(started()).toBe(1);

  // The second process is free for someone else
  const other = write(2, 'luis');
  while (started() < 2) await new Promise((resolve) => setTimeout(resolve, 50));

  // The waiting one starts when the first of the same person ends
  controllers[0].abort(new Error('first'));
  await first;
  while (started() < 3) await new Promise((resolve) => setTimeout(resolve, 50));

  controllers[1].abort(new Error('second'));
  controllers[2].abort(new Error('third'));
  expect((await second).message).toBe('second');
  expect((await other).message).toBe('third');

  // The turn of the person is free again
  await expect(service().write(exampleInput(), undefined, 'ana')).resolves.toBeInstanceOf(Buffer);
});

it('runs two at most; an abort ends a running and a waiting one', async () => {
  const marks = join(folder, 'started');
  const workbooks = service({
    workerFile: worker('wait', `require('fs').appendFileSync(${JSON.stringify(marks)}, 'x'); setInterval(() => {}, 1000);`),
  });
  const controllers = [new AbortController(), new AbortController(), new AbortController()];
  const work = controllers.map((controller) => workbooks.write(exampleInput(), controller.signal).catch((error) => error));
  const started = () => {
    try {
      return require('fs').readFileSync(marks, 'utf8').length;
    } catch {
      return 0;
    }
  };
  while (started() < 2) await new Promise((resolve) => setTimeout(resolve, 50));
  await new Promise((resolve) => setTimeout(resolve, 500));
  expect(started()).toBe(2);

  controllers[2].abort(new Error('third'));
  expect((await work[2]).message).toBe('third');
  controllers[0].abort(new Error('first'));
  controllers[1].abort(new Error('second'));
  expect((await work[0]).message).toBe('first');
  expect((await work[1]).message).toBe('second');
  expect(started()).toBe(2);

  // The turns are free again
  await expect(service().write(exampleInput())).resolves.toBeInstanceOf(Buffer);
});
