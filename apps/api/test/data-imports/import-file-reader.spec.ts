/**
 * #823: import files are read in a process of their own. What goes wrong in it
 * stays there, Cancel ends it, one file is read at a time, and the event loop of
 * the API stays free. The process is real; `mockReader` replaces its script or
 * its heap where a test needs a failure.
 */
import 'reflect-metadata';
import type { ChildProcess, ForkOptions } from 'child_process';
import { mkdtemp, rm, writeFile } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';
import * as XLSX from 'xlsx';
import { ImportFileReader, ImportFileReadError, readerHeapMb } from '../../src/data-imports/import-file-reader.service';

interface Started {
  child: ChildProcess;
  options: ForkOptions;
  exited: Promise<{ code: number | null; signal: NodeJS.Signals | null }>;
}
const mockReader: { script?: string; heapMb?: number; started: Started[] } = { started: [] };

jest.mock('child_process', () => {
  const actual = jest.requireActual<typeof import('child_process')>('child_process');
  return {
    ...actual,
    fork: (modulePath: string, args: string[], options: ForkOptions) => {
      const execArgv = mockReader.heapMb
        ? options.execArgv!.map((arg) => (arg.startsWith('--max-old-space-size=') ? `--max-old-space-size=${mockReader.heapMb}` : arg))
        : options.execArgv!;
      const child = actual.fork(mockReader.script ?? modulePath, args, { ...options, execArgv });
      mockReader.started.push({
        child,
        options,
        exited: new Promise((resolve) => child.once('exit', (code, signal) => resolve({ code, signal }))),
      });
      return child;
    },
  };
});

jest.setTimeout(60000);

const source = { fileType: 'csv' as const, config: {}, csvTableName: 'ventas' };
const noSheets = { signal: new AbortController().signal, onSheet: () => undefined };

function gate() {
  let open!: () => void;
  const opened = new Promise<void>((resolve) => (open = resolve));
  return { opened, open };
}
const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
const forked = async () => {
  while (mockReader.started.length === 0) await sleep(5);
  return mockReader.started[0];
};

let directory: string;
let files = 0;

async function fileWith(content: string | Buffer, extension = 'csv'): Promise<string> {
  const path = join(directory, `${++files}.${extension}`);
  await writeFile(path, content);
  return path;
}
let small: string;
const smallFile = async () => small;

/** Makes the next readers run `body` for each question, in place of the real reader. */
async function fakeReader(body: string): Promise<void> {
  mockReader.script = await fileWith(`process.on('message', () => { ${body} });`, 'js');
}

beforeAll(async () => {
  directory = await mkdtemp(join(tmpdir(), 'import-file-reader-'));
  small = await fileWith('id,nombre\n1,Sofía\n2,Mateo\n');
});

afterAll(async () => {
  await rm(directory, { recursive: true, force: true });
});

afterEach(() => {
  mockReader.script = undefined;
  mockReader.heapMb = undefined;
  mockReader.started = [];
});

describe('readerHeapMb', () => {
  const GB = 1024 ** 3;
  it.each([
    ['a small container is given the floor', 64 * GB, 1 * GB, 512],
    ['a share of the container, not of the machine', 64 * GB, 4 * GB, Math.floor(4 * 1024 * 0.35)],
    ['a share of the machine without a limit', 8 * GB, 0, Math.floor(8 * 1024 * 0.35)],
    ['a limit above the machine counts for nothing', 8 * GB, 2 ** 64, Math.floor(8 * 1024 * 0.35)],
    ['a large machine is capped', 128 * GB, 0, 4096],
  ])('%s', (_name, total, container, expected) => {
    expect(readerHeapMb(total, container)).toBe(expected);
  });
});

describe('ImportFileReader', () => {
  const reader = new ImportFileReader();

  it('gives the reader a bounded heap and no secret, and ends it after the read', async () => {
    const result = await reader.read(smallFile, source, noSheets, async ({ tables, rows }) => {
      const read: unknown[] = [];
      for await (const batch of rows(0)) read.push(...batch);
      return { tables, read };
    });

    expect(result.tables).toMatchObject([{ tableName: 'ventas', rowCount: 2 }]);
    expect(result.read).toHaveLength(2);
    expect(mockReader.started).toHaveLength(1);
    const { options, exited } = mockReader.started[0];
    expect(options.execArgv).toContain(`--max-old-space-size=${readerHeapMb()}`);
    expect(Object.keys(options.env!).filter((name) => name !== 'TZ' && name !== 'LD_LIBRARY_PATH')).toEqual([]);
    await exited;
  });

  it("keeps its own heap limit and environment whatever the API's NODE_OPTIONS are", async () => {
    const before = { NODE_OPTIONS: process.env.NODE_OPTIONS, JWT_SECRET: process.env.JWT_SECRET };
    process.env.NODE_OPTIONS = '--max-old-space-size=16384';
    process.env.JWT_SECRET = 'a-secret-the-reader-must-not-see';
    try {
      await fakeReader(
        "process.send({ type: 'result', result: { limit: require('v8').getHeapStatistics().heap_size_limit / 1048576," +
          ' env: Object.keys(process.env) } })',
      );

      const seen = (await reader.preview(small, 'csv')) as unknown as { limit: number; env: string[] };

      // The limit of a heap also counts its young generation
      expect(seen.limit).toBeGreaterThanOrEqual(readerHeapMb());
      expect(seen.limit).toBeLessThan(readerHeapMb() + 1024);
      expect(seen.env).not.toContain('NODE_OPTIONS');
      expect(seen.env).not.toContain('JWT_SECRET');
    } finally {
      for (const [name, value] of Object.entries(before)) {
        if (value === undefined) delete process.env[name];
        else process.env[name] = value;
      }
    }
  });

  it('refuses a real file that does not fit the heap, goes on, and reads the next file', async () => {
    const header = Array.from({ length: 30 }, (_, i) => `columna_${i}`).join(',');
    const row = Array.from({ length: 30 }, (_, i) => `valor ${i}`).join(',');
    const large = await fileWith(`${header}\n${`${row}\n`.repeat(150000)}`);
    mockReader.heapMb = 192;

    const failure = await reader.preview(large, 'csv').catch((error) => error);

    expect(failure).toBeInstanceOf(ImportFileReadError);
    expect(failure.code).toBe('file_too_complex');
    mockReader.heapMb = undefined;
    await expect(reader.preview(small, 'csv')).resolves.toMatchObject({ type: 'csv', rowCountEstimate: 2 });
  });

  it.each([
    ['file_reader_stopped', 'throws outside a request', "setImmediate(() => { throw new Error('boom') })"],
    ['file_reader_stopped', 'exits', 'process.exit(1)'],
    // As the kernel ends it when the container is out of memory
    ['file_too_complex', 'is killed', "process.kill(process.pid, 'SIGKILL')"],
  ])('says %s when the reader %s', async (code, _name, body) => {
    await fakeReader(body);

    const failure = await reader.read(smallFile, source, noSheets, async () => 'read').catch((error) => error);

    expect(failure).toBeInstanceOf(ImportFileReadError);
    expect(failure.code).toBe(code);
    mockReader.script = undefined;
    await expect(reader.preview(small, 'csv')).resolves.toMatchObject({ type: 'csv' });
  });

  it('fails a later batch of rows when the reader is gone by then', async () => {
    const failure = await reader
      .read(smallFile, source, noSheets, async ({ rows }) => {
        mockReader.started[0].child.kill('SIGTERM');
        await mockReader.started[0].exited;
        for await (const _batch of rows(0));
      })
      .catch((error) => error);

    expect(failure.code).toBe('file_reader_stopped');
  });

  it.each([
    ['a run', (signal: AbortSignal, use: jest.Mock) => reader.read(smallFile, source, { signal, onSheet: () => undefined }, use)],
    ['a preview', (signal: AbortSignal) => reader.preview(small, 'csv', signal)],
    ['a preview of a range', (signal: AbortSignal) => reader.previewRange(smallFile, { sheetName: 'Sheet1' }, signal)],
  ])('kills the reader inside a synchronous read when %s is aborted', async (_name, start) => {
    await fakeReader('for (;;) {}');
    const controller = new AbortController();
    const use = jest.fn();
    const reading = start(controller.signal, use);
    const { exited } = await forked();
    await sleep(100);
    const reason = new Error('cancelled by the person');

    controller.abort(reason);

    await expect(reading).rejects.toBe(reason);
    await expect(exited).resolves.toEqual({ code: null, signal: 'SIGKILL' });
    expect(use).not.toHaveBeenCalled();
  });

  it('does not open the file of a run or a preview aborted while it waited its turn', async () => {
    const held = gate();
    const first = reader.read(smallFile, source, noSheets, () => held.opened);
    const blocked = reader.previewRange(async () => (await held.opened, small), { sheetName: 'Sheet1' });
    const controller = new AbortController();
    const file = jest.fn(smallFile);
    const run = reader.read(file, source, { signal: controller.signal, onSheet: () => undefined }, async () => 'read');
    const preview = reader.previewRange(file, { sheetName: 'Sheet1' }, controller.signal);
    const settled = Promise.allSettled([run, preview]);
    controller.abort(new Error('cancelled'));
    held.open();

    await first;
    await blocked;
    expect((await settled).map((result) => result.status)).toEqual(['rejected', 'rejected']);
    expect(file).not.toHaveBeenCalled();
    expect(mockReader.started).toHaveLength(2);
  });

  it('reads the files of runs one at a time, and does not make an upload wait for them', async () => {
    const held = gate();
    const inside = gate();
    const first = reader.read(smallFile, source, noSheets, async () => {
      inside.open();
      await held.opened;
    });
    const secondFile = jest.fn(smallFile);
    const second = reader.read(secondFile, source, noSheets, async () => 'second');
    await inside.opened;

    await expect(reader.preview(small, 'csv')).resolves.toMatchObject({ type: 'csv' });
    expect(secondFile).not.toHaveBeenCalled();

    held.open();
    await first;
    await expect(second).resolves.toBe('second');
  });

  it('parses one preview at a time, and goes on after one that failed', async () => {
    const other = await fileWith('producto\nCafé\n');
    const file = jest.fn(async () => other);
    const held = gate();
    const first = reader.previewRange(async () => (await held.opened, small), { sheetName: 'No existe' });
    const second = reader.previewRange(file, { sheetName: 'Sheet1' });
    await sleep(50);
    expect(file).not.toHaveBeenCalled();

    held.open();
    await expect(first).rejects.toThrow("Sheet 'No existe' not found");
    await expect(second).resolves.toMatchObject({ columns: [{ name: 'producto' }] });
  });

  const workbook = (sheets: Record<string, unknown[][]>) => {
    const book = XLSX.utils.book_new();
    for (const [name, rows] of Object.entries(sheets)) XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet(rows), name);
    return fileWith(XLSX.write(book, { type: 'buffer', bookType: 'xlsx' }), 'xlsx');
  };
  const readWorkbook = (path: string) =>
    reader.read(async () => path, { fileType: 'excel', config: {}, csvTableName: 'x' }, noSheets, async (file) => {
      const data: Record<string, unknown>[][] = [];
      for (let index = 0; index < file.tables.length; index++) {
        const rows: Record<string, unknown>[] = [];
        for await (const batch of file.rows(index)) rows.push(...batch);
        data.push(rows);
      }
      return { tables: file.tables, data };
    });

  it('reads every row of a sheet of 120,000 rows (#907)', async () => {
    const path = await workbook({ Ventas: [['id'], ...Array.from({ length: 120000 }, (_, i) => [i + 1])] });

    const { tables, data } = await readWorkbook(path);

    expect(tables).toMatchObject([{ tableName: 'ventas', rowCount: 120000 }]);
    expect(data[0]).toHaveLength(120000);
    expect(data[0][119999]).toEqual({ id: 120000 });
  });

  it('gives sheets whose names collide distinct tables, each with its own rows (#907)', async () => {
    const path = await workbook({
      'Sales 2025': [['city'], ['Cartago']],
      Sales_2025: [['city'], ['Heredia']],
      sales_2025_2: [['city'], ['Limón']],
    });

    const { tables, data } = await readWorkbook(path);

    expect(tables.map((t) => [t.sheetName, t.tableName])).toEqual([
      ['Sales 2025', 'sales_2025'],
      ['Sales_2025', 'sales_2025_3'],
      ['sales_2025_2', 'sales_2025_2'],
    ]);
    expect(data).toEqual([[{ city: 'Cartago' }], [{ city: 'Heredia' }], [{ city: 'Limón' }]]);
  });

  it('keeps the event loop free while it reads a workbook', async () => {
    const book = XLSX.utils.book_new();
    const rows = Array.from({ length: 60000 }, (_, i) => Array.from({ length: 12 }, (_, c) => (c % 2 ? `Sofía ${i}-${c}` : i * c)));
    XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet([Array.from({ length: 12 }, (_, c) => `c${c}`), ...rows]), 'Ventas');
    const path = await fileWith(XLSX.write(book, { type: 'buffer', bookType: 'xlsx' }), 'xlsx');

    let longest = 0;
    let last = performance.now();
    const probe = setInterval(() => {
      const now = performance.now();
      longest = Math.max(longest, now - last);
      last = now;
    }, 10);
    let count = 0;
    try {
      await reader.read(async () => path, { fileType: 'excel', config: {}, csvTableName: 'x' }, noSheets, async (file) => {
        for await (const batch of file.rows(0)) count += batch.length;
      });
    } finally {
      clearInterval(probe);
    }

    expect(count).toBe(60000);
    // The limit of the issue for the health probe
    expect(longest).toBeLessThan(1000);
  });
});
