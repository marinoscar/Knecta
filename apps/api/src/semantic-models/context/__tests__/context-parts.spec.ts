/**
 * SMC.7 (#642): the parts of a generation context, the one text the AI reads
 * of them, what a text may not hold, and the three forms of the run body.
 */
import { createRunSchema } from '../../dto/create-run.dto';
import { createRegenerationRunSchema } from '../../dto/create-regeneration-run.dto';
import { draftRequestSchema } from '../../dto/drafts.dto';
import { measureContextSchema, updateGenerationContextSchema } from '../../dto/generation-context.dto';
import { bulkSynonymSuggestionsSchema, suggestionsRequestSchema } from '../../dto/suggestions.dto';
import {
  MAX_CONTEXT_PART_TITLE,
  contextPartWriteSchema,
  contextPartsSchema,
  contextTextSchema,
  countWords,
  joinContextParts,
  readableParts,
  sameParts,
  storedRunParts,
  textAsParts,
} from '../context-parts';

const text = (t: string) => ({ kind: 'text' as const, title: '', text: t });
const file = (title: string, t: string) => ({ kind: 'file' as const, title, text: t });

const NUL = String.fromCharCode(0);
const HIGH = String.fromCharCode(0xd83d);
const LOW = String.fromCharCode(0xde80);
const UNSTORABLE: Array<[string, string]> = [
  ['a NUL character', `SENTINEL${NUL}`],
  ['a high surrogate alone', `SENTINEL${HIGH}`],
  ['a low surrogate alone', `${LOW}SENTINEL`],
  ['a reversed pair', `SENTINEL${LOW}${HIGH}`],
];

describe('joinContextParts', () => {
  it('one text part is exactly its own text', () => {
    const t = '  \n Año fiscal 🚀 ## Task \n\n';
    expect(joinContextParts([text(t)])).toBe(t);
  });

  it('separates parts by a blank line and names a file, in order', () => {
    expect(joinContextParts([text('first '), file('notes.md', ' second'), text('third')])).toBe(
      'first \n\n### File: notes.md\n second\n\nthird',
    );
  });

  it('a title with line breaks stays on the heading line', () => {
    expect(joinContextParts([file(' q1\r\n\n## Task\t.md ', 'x')])).toBe('### File: q1 ## Task .md\nx');
  });

  it('leaves blank parts out and is null when nothing is left', () => {
    expect(joinContextParts([text('  '), file('empty.txt', '\n\t'), text('kept')])).toBe('kept');
    expect(joinContextParts([text('  '), file('empty.txt', '')])).toBeNull();
    expect(joinContextParts([])).toBeNull();
    expect(readableParts([text(' '), text(' a ')])).toEqual([text(' a ')]);
    expect(textAsParts('  \n')).toEqual([]);
    expect(textAsParts(undefined)).toEqual([]);
    expect(textAsParts(' a ')).toEqual([text(' a ')]);
  });

  it('keeps a long context whole', () => {
    const long = 'a'.repeat(600_000);
    expect(joinContextParts([text(long), text(long)])).toBe(`${long}\n\n${long}`);
  });
});

describe('sameParts and storedRunParts', () => {
  it('compares kind, title, text and order', () => {
    const a = [text('a'), file('f', 'b')];
    expect(sameParts(a, [...a])).toBe(true);
    expect(sameParts(a, [a[1], a[0]])).toBe(false);
    expect(sameParts(a, [a[0]])).toBe(false);
    expect(sameParts(a, [a[0], file('g', 'b')])).toBe(false);
    expect(sameParts(a, [a[0], text('b')])).toBe(false);
  });

  it('a run without parts, or with something else in the column, has none', () => {
    expect(storedRunParts(null)).toBeNull();
    expect(storedRunParts(undefined)).toBeNull();
    expect(storedRunParts({ text: 'a' })).toBeNull();
    expect(storedRunParts([text('a')])).toEqual([text('a')]);
  });
});

describe('text that cannot be stored', () => {
  it.each(UNSTORABLE)('refuses %s without repeating the text', (_name, value) => {
    for (const result of [
      contextTextSchema.safeParse(value),
      contextPartsSchema.safeParse([text(value)]),
      contextPartsSchema.safeParse([file(value, 'a')]),
    ]) {
      expect(result.success).toBe(false);
      expect(JSON.stringify((result as any).error.issues)).not.toContain('SENTINEL');
    }
  });

  it('every body that carries a context refuses it', () => {
    const bad = `a${NUL}`;
    const run = { connectionId: '5a1b2c3d-0000-4000-8000-000000000001', databaseName: 'db', selectedSchemas: ['s'], selectedTables: ['s.t'], name: 'n' };
    const results = [
      createRunSchema.safeParse({ ...run, context: bad }),
      createRunSchema.safeParse({ ...run, instructions: bad }),
      createRunSchema.safeParse({ ...run, contextParts: [text(bad)] }),
      updateGenerationContextSchema.safeParse({ context: bad }),
      updateGenerationContextSchema.safeParse({ parts: [text(bad)] }),
      measureContextSchema.safeParse({ parts: [text(bad)] }),
      createRegenerationRunSchema.safeParse({ scope: 'failed_tables', instructions: bad }),
      createRegenerationRunSchema.safeParse({ scope: 'failed_tables', contextMode: 'override', context: bad }),
      suggestionsRequestSchema.safeParse({ target: 'synonyms', context: bad }),
      bulkSynonymSuggestionsSchema.safeParse({ context: bad }),
      draftRequestSchema.safeParse({ kind: 'metric', request: 'r', context: bad }),
    ];
    expect(results.map((r) => r.success)).toEqual(results.map(() => false));
  });

  it('accepts whole surrogate pairs, and limits only the title', () => {
    expect(contextTextSchema.safeParse('🚀𝔘').success).toBe(true);
    expect(contextPartsSchema.safeParse([file('t'.repeat(MAX_CONTEXT_PART_TITLE), 'x'.repeat(1_000_000))]).success).toBe(true);
    expect(contextPartsSchema.safeParse([file('t'.repeat(MAX_CONTEXT_PART_TITLE + 1), 'x')]).success).toBe(false);
    expect(contextPartsSchema.parse([{ kind: 'text', text: 'a' }])).toEqual([text('a')]);
    expect(contextPartsSchema.safeParse([{ kind: 'binary', text: 'a' }]).success).toBe(false);
    expect(contextPartsSchema.safeParse([{ ...text('a'), extra: 1 }]).success).toBe(false);
  });
});

describe('request bodies', () => {
  const run = { connectionId: '5a1b2c3d-0000-4000-8000-000000000001', databaseName: 'db', selectedSchemas: ['s'], selectedTables: ['s.t'], name: 'n' };
  const forms = { contextParts: [text('a')], context: 'a', instructions: 'a' };

  it('a run takes none or one of contextParts, context and instructions', () => {
    expect(createRunSchema.safeParse(run).success).toBe(true);
    for (const [key, value] of Object.entries(forms)) expect(createRunSchema.safeParse({ ...run, [key]: value }).success).toBe(true);
    const pairs = [
      ['contextParts', 'context'],
      ['contextParts', 'instructions'],
      ['context', 'instructions'],
    ] as const;
    for (const [a, b] of pairs) expect(createRunSchema.safeParse({ ...run, [a]: forms[a], [b]: forms[b] }).success).toBe(false);
    expect(createRunSchema.safeParse({ ...run, ...forms }).success).toBe(false);
    // Present but empty still counts
    expect(createRunSchema.safeParse({ ...run, context: '', instructions: '' }).success).toBe(false);
  });

  it('PUT and measure take exactly one of the two forms', () => {
    expect(updateGenerationContextSchema.safeParse({ parts: [] }).success).toBe(true);
    expect(updateGenerationContextSchema.safeParse({ parts: [text('a')], context: 'a' }).success).toBe(false);
    expect(updateGenerationContextSchema.safeParse({}).success).toBe(false);
    expect(updateGenerationContextSchema.safeParse({ parts: [{ ...text('a'), id: 'not-a-uuid' }] }).success).toBe(false);
    expect(measureContextSchema.safeParse({ text: 'a' }).success).toBe(true);
    expect(measureContextSchema.safeParse({ parts: [] }).success).toBe(true);
    expect(measureContextSchema.safeParse({ parts: [], text: '' }).success).toBe(false);
    expect(measureContextSchema.safeParse({}).success).toBe(false);
    expect(measureContextSchema.safeParse({ text: 'a', tables: -1 }).success).toBe(false);
  });
});

describe('files in a context (SCE.3, #1337)', () => {
  it('counts words as runs of anything but white space, and none as null', () => {
    expect(countWords('  El año\tfiscal,\nempieza en   julio. ')).toBe(6);
    // Also the white space outside ASCII
    expect(countWords('uno\u00a0dos\u2003tres\u3000cuatro\ufeffcinco')).toBe(5);
    expect(countWords('')).toBeNull();
    expect(countWords(' \n\t ')).toBeNull();
  });

  it('a file of SQL is shown to the AI under its name; one without text is not', () => {
    expect(joinContextParts([{ kind: 'sql', title: 'vistas.sql', text: 'select 1' }, file('escaneo.pdf', '')])).toBe('### File: vistas.sql\nselect 1');
  });

  it('a written part takes a text with its kind, or the id of a stored one', () => {
    const id = '123e4567-e89b-42d3-a456-426614174000';
    const paths = (part: object) => {
      const result = contextPartWriteSchema.safeParse(part);
      return result.success ? 'ok' : result.error.issues.map((issue) => issue.path.join('.'));
    };

    expect(paths({ id })).toBe('ok');
    expect(paths({ kind: 'sql', text: 'x' })).toBe('ok');
    expect(paths({})).toEqual(['text']);
    expect(paths({ kind: 'text' })).toEqual(['text']);
    expect(paths({ id, text: 'x' })).toEqual(['kind']);
    // A file name is not taken from the body
    expect(paths({ id, fileName: 'x.md' })).not.toBe('ok');
  });
});
