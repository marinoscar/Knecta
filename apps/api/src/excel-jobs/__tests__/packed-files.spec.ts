import { packFiles, unpackFiles } from '../packed-files';

describe('packed files', () => {
  it('gives back every file with its name and bytes', () => {
    const files = [
      { name: 'ventas.yaml', bytes: Buffer.from('name: Ventas\n') },
      { name: 'categorías.json', bytes: Buffer.from('{"á": 1}') },
      { name: 'empty.yaml', bytes: Buffer.alloc(0) },
    ];
    expect(unpackFiles(packFiles(files))).toEqual(files);
    expect(unpackFiles(packFiles(files.slice(0, 1)))).toEqual(files.slice(0, 1));
  });

  it('refuses other bytes', () => {
    expect(() => unpackFiles(Buffer.from('name: Ventas'))).toThrow();
  });
});
