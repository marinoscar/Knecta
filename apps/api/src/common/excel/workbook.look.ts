/** The fixed look of a Knecta workbook: every style, colour, size and text of the writer. */

export const COLOR = {
  petrol: '155E95',
  petrolDark: '0E4570',
  copper: 'C2410C',
  ink: '101828',
  muted: '556070',
  line: 'E0E5EC',
  soft: 'E8F1F8',
  white: 'FFFFFF',
  subtitle: 'CFE3F3',
  ok: '1E7A3C',
  okFill: 'E9F6ED',
  error: 'C62828',
  errorFill: 'FDECEC',
} as const;

/** By `HeaderKind`; Check is shown as information. */
export const HEADER_COLOR = { required: COLOR.petrol, optional: COLOR.muted, information: COLOR.copper } as const;

export const FONT = { name: 'Arial', size: 10 } as const;
export const CODE_FONT = { name: 'Consolas', size: 9 } as const;

export const TABLE_STYLE = 'TableStyleLight1';

export const ROW_HEIGHT = { title: 30, subtitle: 20, legend: 20, gap: 6, header: 30, min: 18, max: 190, line: 13.5, padding: 5 } as const;

export const HEADER_ROW = 5;
export const FIRST_ROW = HEADER_ROW + 1;
/** Lists and colours reach at least this row, so that added rows have them. */
export const SPARE_ROWS_END = HEADER_ROW + 2000;

export const CHECK_WIDTH = 22;
export const ID_WIDTH = 14;
/** `Start here`: the margin column, then Sheet, What it holds, Rows, To fix. */
export const START_WIDTHS = [3, 26, 62, 12, 18];

export const PAGE_MARGINS = { left: 0.4, right: 0.4, top: 0.5, bottom: 0.75, header: 0.3, footer: 0.3 };
export const FOOTER = '&LKnecta&RPage &P of &N';

export const TEXT = {
  author: 'Knecta',
  legend:
    'Dark blue = required | Grey = optional | Orange = information, a change here is ignored | Several values: separate with a semicolon ( ; )',
  ok: 'OK',
  checkHelp: 'Calculated. OK, or what to fix in this row.',
  idHelp: 'Written by Knecta so that a renamed row is a rename, not a delete and an add. Leave it empty on a new row.',
  listErrorTitle: 'Not in the list',
  listError: 'Choose a value from the list. ',
  startSheet: 'Start here',
  howTo: 'How to use this workbook',
  contents: 'What is in it',
  contentsHeaders: ['Sheet', 'What it holds', 'Rows', 'To fix'],
  ready: 'Ready to import?',
  readyYes: 'Yes: no row needs fixing. Knecta checks everything again before it saves.',
  readyNo: ['Not yet: ', ' row(s) to fix. Filter the Check column on each sheet.'],
  about: 'About this file',
} as const;
