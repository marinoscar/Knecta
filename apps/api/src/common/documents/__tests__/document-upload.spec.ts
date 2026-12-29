import { mkdir, mkdtemp, readdir, rm, utimes, writeFile } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';
import { removeLeftoverDocuments } from '../document-upload';

describe('temporary files of uploads', () => {
  const made: string[] = [];
  const make = async (prefix: string, ageHours: number) => {
    const path = await mkdtemp(join(tmpdir(), prefix));
    await writeFile(join(path, 'file'), 'x');
    const when = new Date(Date.now() - ageHours * 3_600_000);
    await utimes(path, when, when);
    made.push(path);
    return path;
  };

  afterAll(() => Promise.all(made.map((path) => rm(path, { recursive: true, force: true }))));

  it('removes those a process left behind a day ago, and no other', async () => {
    await mkdir(tmpdir(), { recursive: true });
    const old = await make('knecta-document-', 25);
    const fresh = await make('knecta-document-', 1);
    const other = await make('knecta-other-', 25);

    expect(await removeLeftoverDocuments()).toBeGreaterThanOrEqual(1);

    const left = (await readdir(tmpdir())).map((name) => join(tmpdir(), name));
    expect(left).not.toContain(old);
    expect(left).toEqual(expect.arrayContaining([fresh, other]));
  });
});
