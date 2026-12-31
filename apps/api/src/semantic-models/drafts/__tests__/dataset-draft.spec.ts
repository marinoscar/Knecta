import { shopModel, field, expr } from '../../elements/__tests__/fixtures';
import { ALL_EMPTY_DESCRIPTION } from '../../agent/describe/describe-output';
import { batchColumns } from '../../agent/prompts/describe-dataset-prompt';
import { applyDescribeAnswer, profileFromFragment, readDescribeAnswer } from '../dataset-draft';
import { buildDatasetDraftPrompt } from '../prompts/dataset-draft.prompt';

const DENY = ['ssn', 'salary'];
const noEvidence = { dataset: new Map<string, unknown>(), field: new Map<string, unknown>() };
const samples = (name: string, values: unknown[], extra: Record<string, unknown> = {}) =>
  field(name, { ai_context: { synonyms: [], data_type: 'text', sample_data: values }, ...extra });

const people = () => ({
  name: 'people',
  source: 'db.public.people',
  primary_key: ['person_id'],
  fields: [
    field('person_id'),
    samples('city', ['Lima', 'Quito', 'Cali', 'Bogota', 'x'.repeat(60)]),
    samples('ssn', ['SECRET-NAME-1']),
    // A renamed field reads the denied column behind it
    samples('tax_code', ['SECRET-RENAMED-2'], { expression: expr('ssn') }),
    // A computed field reads a denied column
    samples('band', ['SECRET-COMPUTED-3'], { expression: expr('CASE WHEN salary > 1 THEN 1 END') }),
  ],
});

const build = (dataset: any, extra: Partial<Parameters<typeof profileFromFragment>[1]> = {}) =>
  profileFromFragment(dataset, {
    doc: shopModel(),
    evidence: noEvidence,
    evidenceName: null,
    facts: { maxSampleValues: 3, denyPatterns: DENY },
    maxFields: 400,
    ...extra,
  });

const prompt = (profile: ReturnType<typeof build>, extra: Record<string, unknown> = {}) =>
  buildDatasetDraftPrompt({
    profile,
    databaseName: 'db',
    modelName: 'shop',
    batch: batchColumns(profile.columns, 40)[0],
    mode: 'grounded',
    context: null,
    request: '',
    ...extra,
  });

const answerFor = (columns: string[], extra: Record<string, unknown> = {}) => ({
  dataset: { name: 'people', label: 'People', description: 'Registered people.', synonyms: ['persons'], instructions: 'Filter on city.' },
  fields: columns.map((name) => ({ name, label: `L ${name}`, description: `About ${name}.`, is_time: true, synonyms: [`syn ${name}`] })),
  ...extra,
});

describe('profileFromFragment (SMA.4)', () => {
  it('sends at most maxSampleValues values, each cut to 25 characters', () => {
    const city = build(people()).columns.find((c) => c.name === 'city')!;
    expect(city.sampleValues).toEqual(['Lima', 'Quito', 'Cali']);
    const long = build({ ...people(), fields: [samples('city', ['y'.repeat(60)])] }).columns[0];
    expect(long.sampleValues).toEqual(['y'.repeat(25)]);
  });

  it('sends none when maxSampleValues is 0', () => {
    expect(build(people(), { facts: { maxSampleValues: 0, denyPatterns: DENY } }).columns.flatMap((c) => c.sampleValues)).toEqual([]);
  });

  it('never puts a sample of a deny-pattern column in the prompt, also renamed or computed', () => {
    const text = prompt(build(people()));
    expect(text).toContain('Lima');
    expect(text).not.toContain('SECRET');
  });

  it('does so for a column whose name has a space or a hyphen, and not for `table.column` (#738)', () => {
    const dataset = {
      ...people(),
      fields: [
        samples('E-Mail', ['SECRET-4']),
        samples('contact', ['SECRET-5'], { expression: expr('"E-Mail"') }),
        samples('greeting', ['SECRET-6'], { expression: expr('UPPER("Full Name")') }),
        samples('segment', ['retail'], { expression: expr('UPPER(customer.name)') }),
      ],
    };
    const profile = build(dataset, { facts: { maxSampleValues: 3, denyPatterns: ['e_?mail', '(full|customer)_?name'] } });
    expect(profile.columns.map((c) => c.sampleValues)).toEqual([[], [], [], ['retail']]);
  });

  it('reads an unsaved dataset as profile unavailable and a stored one with its counts', () => {
    const unsaved = build({ ...people(), fields: [field('person_id')] });
    expect(unsaved.columns[0]).toMatchObject({ status: 'inconclusive', distinctCount: null, isPrimaryKey: true });
    const stored = build(people(), {
      evidence: {
        dataset: new Map([['people', { rowCountEstimate: 50, sampledRows: 40 }]]),
        field: new Map([['people.person_id', { distinctCount: 40, isUnique: true }]]),
      },
      evidenceName: 'people',
    });
    expect(stored).toMatchObject({ rowCountEstimate: 50, sampledRows: 40 });
    expect(stored.columns[0]).toMatchObject({ status: 'profiled', distinctCount: 40, isUnique: true });
  });

  it('carries the joins of the model as references and stops at maxFields', () => {
    const orders = shopModel().semantic_model[0].datasets[1];
    const profile = build(orders, { evidenceName: 'orders', maxFields: 2 });
    expect(profile.columns.map((c) => c.name)).toEqual(['order_id', 'customer_id']);
    expect(profile.foreignKeys).toEqual([expect.objectContaining({ toTable: 'customers', fromColumns: ['customer_id'] })]);
  });
});

describe('dataset draft prompt (SMA.4)', () => {
  it('adds the context, the person request and the creative note to the instructions', () => {
    const profile = build(people());
    const grounded = prompt(profile);
    expect(grounded).toContain('A person is editing this dataset by hand');
    expect(grounded).not.toContain('only hints at');
    expect(grounded).not.toContain('The person asks:');
    const creative = prompt(profile, { mode: 'creative', context: 'Fiscal year starts in July.', request: 'Say it is about staff' });
    expect(creative).toContain('Fiscal year starts in July.');
    expect(creative).toContain('only hints at');
    expect(creative).toContain('The person asks: Say it is about staff');
  });
});

describe('readDescribeAnswer (SMA.4)', () => {
  it('lists unknown and unanswered fields', () => {
    const read = readDescribeAnswer(answerFor(['city', 'ghost']), 'people', ['city', 'ssn'])!;
    expect(read.value.fields.map((f) => f.name)).toEqual(['city']);
    expect(read.dropped).toEqual([
      { what: 'people.ghost', reason: 'The dataset has no such field' },
      { what: 'people.ssn', reason: 'The model gave no text for it' },
    ]);
  });

  it('is null for an answer that cannot be read', () => {
    expect(readDescribeAnswer({ nope: 1 }, 'people', ['city'])).toBeNull();
    expect(readDescribeAnswer(null, 'people', ['city'])).toBeNull();
  });
});

describe('applyDescribeAnswer (SMA.4)', () => {
  const structure = (d: any) => ({
    name: d.name,
    source: d.source,
    primary_key: d.primary_key,
    fields: d.fields.map((f: any) => ({ name: f.name, expression: f.expression, dimension: f.dimension })),
  });

  it('writes texts only, whatever the model tries to change', () => {
    const dataset = people();
    const before = JSON.stringify(dataset);
    const columns = dataset.fields.map((f) => f.name);
    const hostile = answerFor(columns, {
      dataset: { ...answerFor(columns).dataset, name: 'hacked', source: 'db.evil.t', primary_key: ['city'] },
      fields: [
        ...answerFor(columns).fields.map((f) => ({ ...f, expression: 'DROP', data_type: 'integer' })),
        { name: 'new_column', label: 'New', description: 'x', is_time: false, synonyms: [] },
      ],
    });
    const read = readDescribeAnswer(hostile, 'people', columns)!;
    const { fragment, reason } = applyDescribeAnswer(dataset, build(dataset), [read.value]);
    expect(structure(fragment)).toEqual(structure(dataset));
    expect(JSON.stringify(dataset)).toBe(before);
    expect(fragment.fields.every((f: any) => f.ai_context.data_type === 'text')).toBe(true);
    expect(fragment.fields[1]).toMatchObject({ label: 'L city', description: 'About city.' });
    expect(fragment.ai_context).toMatchObject({ synonyms: ['persons'], instructions: 'Filter on city.' });
    expect(fragment.description).toBe('Registered people.');
    expect(fragment.label).toBeUndefined();
    expect(JSON.stringify(fragment.custom_extensions)).toContain('People');
    expect(reason).toBe('Drafted from the names and data types. 5 of 5 fields have a description.');
  });

  it('stores no field instruction the model gives, and keeps the one a field has (#1556)', () => {
    const dataset = {
      name: 'people',
      source: 'db.public.people',
      fields: [field('city'), field('country', { ai_context: { synonyms: [], instructions: 'Written by a person.' } })],
    };
    const answer = answerFor(['city', 'country']);
    const read = readDescribeAnswer(
      { ...answer, fields: answer.fields.map((f) => ({ ...f, instructions: 'From the model.' })) },
      'people',
      ['city', 'country'],
    )!;
    const { fragment } = applyDescribeAnswer(dataset, build(dataset), [read.value]);
    expect(fragment.fields[0].ai_context).not.toHaveProperty('instructions');
    expect(fragment.fields[1].ai_context.instructions).toBe('Written by a person.');
    expect(JSON.stringify(fragment)).not.toContain('From the model.');
  });

  it('keeps the current text where the model gives none, and merges synonyms', () => {
    const dataset: any = {
      name: 'people',
      source: 'db.public.people',
      description: 'Kept',
      ai_context: 'Only active people.',
      fields: [field('city', { description: 'City kept', ai_context: { synonyms: ['town'] } })],
    };
    const answer = {
      dataset: { name: 'people', label: ' ', description: null, synonyms: ['persons'], instructions: null },
      fields: [{ name: 'city', label: ' ', description: null, is_time: false, synonyms: ['Town', 'municipality'] }],
    };
    const { fragment } = applyDescribeAnswer(dataset, build(dataset), [answer as any]);
    expect(fragment.description).toBe('Kept');
    expect(fragment.ai_context).toEqual({ instructions: 'Only active people.', synonyms: ['persons'] });
    expect(fragment.fields[0].label).toBe('city');
    expect(fragment.fields[0].description).toBe('City kept');
    expect(fragment.fields[0].ai_context.synonyms).toEqual(['town', 'municipality']);
  });

  it('never describes an all-empty column from the model', () => {
    const dataset = { name: 'people', source: 'db.public.people', fields: [field('city')] };
    const profile = build(dataset, {
      evidence: { dataset: new Map(), field: new Map([['people.city', { allEmpty: true, distinctCount: 0 }]]) },
      evidenceName: 'people',
    });
    const read = readDescribeAnswer(answerFor(['city']), 'people', ['city'])!;
    const { fragment, reason } = applyDescribeAnswer(dataset, profile, [read.value]);
    expect(fragment.fields[0].description).toBe(ALL_EMPTY_DESCRIPTION);
    expect(reason).toContain('the stored profile');
  });
});
