import { randomBytes } from 'crypto';
import { once } from 'events';
import { setTimeout as wait } from 'timers/promises';
import * as XLSX from 'xlsx';
import { streamXlsx } from '../stream-xlsx';

type Rows = (string | null)[][];

async function* batchesOf(...batches: Rows[]) {
  yield* batches;
}

describe('streamXlsx', () => {
  it('writes every text as a string cell, and nothing for no text', async () => {
    const chunks: Buffer[] = [];
    const rows: Rows = [['=1+1', 'Ñandú "a"\nb', null], ['_x0041_', 'bad\u0001', '']];
    for await (const chunk of streamXlsx('Access', ['one', 'two', 'three'], batchesOf(rows, [['last', '', null]]))) chunks.push(chunk);
    const sheet = XLSX.read(Buffer.concat(chunks), { cellFormula: true }).Sheets.Access;
    expect(sheet.A2).toMatchObject({ t: 's', v: '=1+1' });
    expect(sheet.A2.f).toBeUndefined();
    expect(XLSX.utils.sheet_to_json(sheet, { header: 1 })).toEqual([['one', 'two', 'three'], ['=1+1', 'Ñandú "a"\nb'], ['_x0041_', 'bad'], ['last']]);
  });

  it('breaks off when reading the rows fails', async () => {
    async function* failing(): AsyncGenerator<Rows> {
      yield [['a']];
      throw new Error('no rows');
    }
    const read = async () => {
      for await (const _ of streamXlsx('Access', ['one'], failing()));
    };
    await expect(read()).rejects.toThrow('no rows');
  });

  it('waits for a slow reader, and stops when the reader leaves', async () => {
    let read = 0;
    let ended = false;
    async function* many(): AsyncGenerator<Rows> {
      try {
        for (; read < 500; read++) {
          yield Array.from({ length: 100 }, () => [randomBytes(500).toString('base64')]);
          await wait(1);
        }
      } finally {
        ended = true;
      }
    }
    const out = streamXlsx('Access', ['one'], many());
    await wait(1_000);
    const stopped = read;
    await wait(300);
    expect(read).toBe(stopped);
    expect(read).toBeLessThan(500);
    out.destroy();
    await once(out, 'close');
    await wait(50);
    expect(ended).toBe(true);
    expect(read).toBeLessThan(500);
  });
});
