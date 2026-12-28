import type { SheetSpec, WorkbookInput } from '../workbook.types';

export const THINGS: SheetSpec = {
  key: 'things',
  name: 'Things',
  title: 'Things',
  subtitle: 'One row per thing',
  table: 'tblThings',
  frozenColumns: 1,
  columns: [
    { key: 'name', header: 'Name', width: 28, kind: 'required', help: 'Unique name.' },
    { key: 'description', header: 'Description', width: 52, kind: 'optional', help: 'What it is.' },
    { key: 'kind', header: 'Kind', width: 14, kind: 'optional', help: 'One of the list.', list: { name: 'Kinds', strict: true } },
    { key: 'formula', header: 'Formula', width: 36, kind: 'optional', help: 'SQL.', code: true },
    { key: 'used', header: 'Used by', width: 20, kind: 'information', help: 'For information.' },
  ],
  check: [
    { when: 'tblThings[[#This Row],[Name]]=""', message: 'Name is missing' },
    { when: 'COUNTIF(tblThings[Name],tblThings[[#This Row],[Name]])>1', message: 'Name is used "twice"' },
  ],
};

export const PARTS: SheetSpec = {
  key: 'parts',
  name: 'Parts of things',
  title: 'Parts',
  subtitle: 'One row per part',
  table: 'tblParts',
  frozenColumns: 2,
  columns: [
    { key: 'thing', header: 'Thing', width: 28, kind: 'required', help: 'A name from Things.', list: { name: 'ThingNames', strict: false } },
    { key: 'part', header: 'Part', width: 26, kind: 'required', help: 'Unique inside its thing.' },
  ],
  check: [{ when: 'tblParts[[#This Row],[Thing]]=""', message: 'Thing is missing' }],
};

export const EMOJI = 'Ventas 🚀 <b> & "más" \'x\'';
export const STARTS = ['=1+1', '+SUM(A1)', '-2', '@cmd'];

export function exampleInput(): WorkbookInput {
  const thing = (name: string, description: string | null, formula: string | null, id: string | null) => ({
    id,
    cells: { name, description, kind: 'big', formula, used: 'someone' },
  });
  return {
    format: 'knecta.example.xlsx/v1',
    meta: { model_version: '7', subject: 'abc & <def>' },
    start: {
      title: 'Example: things',
      subtitle: 'Things and their parts',
      steps: [
        ['Edit or add rows', 'Type in the white cells.'],
        ['Look at Check', 'Every row says OK, or what to fix.'],
      ],
      facts: [
        ['Model', 'Example'],
        ['Description', '=not a formula'],
      ],
    },
    sheets: [
      {
        spec: THINGS,
        description: 'The things',
        countColumn: 'name',
        rows: [
          thing('first', 'line one\nline two\n\nline four', 'SUM(a.b) * 100', 't:first'),
          thing('=HYPERLINK("http://x","y")', EMOJI, STARTS[0], 't:2'),
          ...STARTS.map((value, index) => thing(value, value, value, `t:s${index}`)),
          thing('escapes', 'a _x0041_ b _x005F_ c', '  indented\tsql', null),
          thing('\nleading break', '  leading spaces', null, 't:l'),
        ],
      },
      { spec: PARTS, description: 'The parts', countColumn: 'part', rows: [{ id: 'p:1', cells: { thing: 'first', part: 'wheel' } }] },
    ],
    lists: { Kinds: ['big', 'small'], ThingNames: { sheet: 'things', column: 'name' } },
  };
}
