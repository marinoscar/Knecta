import { MAX_TABLE_NAMES, TableNameCollector } from '../table-names';

const collect = (...sections: (string | { text: string; heading?: string | null })[]) => {
  const collector = new TableNameCollector();
  for (const section of sections) {
    const { text, heading = null } = typeof section === 'string' ? { text: section } : section;
    collector.add({ heading, text });
  }
  return collector.result();
};
const namesOf = (...sections: Parameters<typeof collect>) => collect(...sections).names;

describe('TableNameCollector (#1343)', () => {
  it('takes names in quotes, backticks and brackets, in lower case and once', () => {
    expect(namesOf('Read `ventas_netas`, "Clientes Activos" and [Pedidos Web]. `VENTAS_NETAS` again.')).toEqual(
      expect.arrayContaining(['ventas_netas', 'clientes activos', 'pedidos web']),
    );
    expect(namesOf('`ventas_netas` `VENTAS_NETAS`').filter((name) => name === 'ventas_netas')).toHaveLength(1);
  });

  it('takes each part of a qualified name; after a dot a short or common one too', () => {
    const names = namesOf('See almacen.ventas.order and analytics."Mix Case".`dim`');

    expect(names).toEqual(expect.arrayContaining(['almacen', 'ventas', 'order', 'mix case', 'dim']));
  });

  it('leaves out a short or common first part: what follows it is a column', () => {
    expect(namesOf('order.status')).toEqual(['status']);
    expect(namesOf('emp.hire_date')).toEqual(['hire_date']);
  });

  it('reads the query inside quotes, and the words beside SQL and "table"', () => {
    const names = namesOf('Run `select * from pedidos p join clientes c on c.id = p.cliente` for the pelicans. Watch the facturas table.');

    expect(names).toEqual(expect.arrayContaining(['pedidos', 'clientes', 'facturas']));
    expect(names.indexOf('pedidos')).toBeLessThan(names.indexOf('pelicans'));
    expect(names.indexOf('facturas')).toBeLessThan(names.indexOf('watch'));
  });

  it('takes upper case, identifiers, table cells, list entries and CSV fields', () => {
    const names = namesOf('Use FACTURAS or OrderLines.\n| devoluciones | returns |\n- proveedores: who sells\nsucursales,almacenes');

    expect(names).toEqual(expect.arrayContaining(['facturas', 'orderlines', 'devoluciones', 'proveedores', 'sucursales', 'almacenes']));
  });

  it('takes the titles of a heading path, also with several words, and not a sentence', () => {
    const names = namesOf({ text: 'Nada.', heading: 'Modelo de datos > Order details > one two three four five six' });

    expect(names).toEqual(expect.arrayContaining(['modelo de datos', 'order details']));
    expect(names).not.toContain('one two three four five six');
  });

  it('takes Markdown escapes away', () => {
    expect(namesOf('ORDER\\_LINES holds the lines')).toContain('order_lines');
  });

  it('leaves out short names, common words alone, numbers, pieces of codes and very long names', () => {
    const names = namesOf(`an id of the order by date 2026 "12345" ref 3f2a9c-9c1e1a 2026-Q1 ${'z'.repeat(256)}`);

    for (const name of ['an', 'id', 'the', 'order', 'date', '2026', '12345', '3f2a9c', '9c1e1a', 'q1', 'z'.repeat(256)]) expect(names).not.toContain(name);
  });

  it('puts what looks like a name before prose words, each by the number of sections', () => {
    const names = namesOf('pelicans swim; `ventas_netas`', 'pelicans swim; pedidos_web', 'pelicans dive; pedidos_web');

    expect(names.slice(0, 2)).toEqual(['pedidos_web', 'ventas_netas']);
    // In three sections, but a word of a sentence
    expect(names.indexOf('pelicans')).toBeGreaterThan(1);
  });

  it('counts a section once however often it holds a name', () => {
    expect(namesOf('beta_two beta_two beta_two', 'alfa_one', 'alfa_one')).toEqual(['alfa_one', 'beta_two']);
  });

  it(`keeps at most ${MAX_TABLE_NAMES} names and says when one that looks like a name was left out`, () => {
    const identifiers = (count: number) => Array.from({ length: count }, (_, i) => `tabla_${i}`).join(' ');

    expect(collect(identifiers(MAX_TABLE_NAMES))).toMatchObject({ cut: false, names: expect.any(Array) });
    expect(namesOf(identifiers(MAX_TABLE_NAMES))).toHaveLength(MAX_TABLE_NAMES);
    const over = collect(identifiers(MAX_TABLE_NAMES + 1));
    expect(over.names).toHaveLength(MAX_TABLE_NAMES);
    expect(over.cut).toBe(true);
  });

  it('is not cut when only words of sentences were left out, and they come after the names', () => {
    const words = Array.from({ length: MAX_TABLE_NAMES + 50 }, (_, i) => `palabra${String.fromCharCode(97 + (i % 26))}${String.fromCharCode(97 + Math.floor(i / 26))}`).join(' and ');

    const result = collect(words, 'pedidos_web');

    expect(result.names[0]).toBe('pedidos_web');
    expect(result.names).toHaveLength(MAX_TABLE_NAMES);
    expect(result.cut).toBe(false);
  });

  it('keeps the names of several sections when a data file holds more codes than it tracks', () => {
    const collector = new TableNameCollector();
    collector.add({ heading: null, text: 'ventas_netas' });
    collector.add({ heading: null, text: 'ventas_netas' });
    for (let at = 0; at < 101_000; at += 1_000) {
      collector.add({ heading: null, text: Array.from({ length: 1_000 }, (_, i) => `code_${at + i}`).join(' ') });
    }

    const { names, cut } = collector.result();

    expect(names[0]).toBe('ventas_netas');
    expect(cut).toBe(true);
  });

  it('has nothing for a text without a name', () => {
    expect(collect('', '  \n 12 -- 34 . ')).toEqual({ names: [], cut: false });
  });
});
