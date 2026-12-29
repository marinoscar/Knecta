import { ConflictException, ForbiddenException, HttpException, NotFoundException, ServiceUnavailableException, UnprocessableEntityException } from '@nestjs/common';
import { HistoryUnreadableError } from '../../../change-history/change-store';
import { salesDocument } from '../../../change-history/__tests__/fixtures';
import { setSourceKey } from '../../sources/dataset-source';
import type { RunSource } from '../../sources/run-sources';
import { missingParts, missingSource, missingSourcesOf, refusal, refusalException, refusalOf, refusalOfCheck, refusalsOfQueries, RESTORE_REFUSALS } from '../restore-refusals';

/** CH.6 (#1167): what an older state cannot come back to, by the refusal table of the spec. */
const check = (status: string, reasonCode: string | null = null, evidence = {}) => ({ status, reasonCode, evidence });
const source = (key: string, databaseName: string) => ({ key, connectionId: key, databaseName, dbType: 'postgresql', position: 0 }) as unknown as RunSource;

describe('missingParts', () => {
  const document = salesDocument();
  const join = document.semantic_model[0].relationships[0];

  it('finds nothing for an element whose parts are in the model, also under a name that is taken', () => {
    expect(missingParts(document, 'relationship', join)).toEqual([]);
    expect(missingParts(document, 'field', { name: 'x' }, join.from)).toEqual([]);
    expect(missingParts(document, 'dataset', { name: 'x' })).toEqual([]);
    expect(missingParts(document, 'metric', { name: 'x' })).toEqual([]);
  });

  it('names the dataset of a field, and tells a missing end of a join from a missing column', () => {
    expect(missingParts(document, 'field', { name: 'x' }, 'gone')).toMatchObject([{ code: 'RESTORE_PARENT_MISSING', details: { missing: ['gone'] } }]);
    expect(missingParts(document, 'relationship', { ...join, to: 'gone' })).toMatchObject([{ code: 'RESTORE_PARENT_MISSING', details: { missing: ['gone'] } }]);
    expect(missingParts(document, 'relationship', { ...join, from_columns: ['gone'] })).toMatchObject([
      { code: 'RESTORE_REFERENCE_MISSING', details: { missing: [`${join.from}.gone`] } },
    ]);
  });
});

describe('missingSource', () => {
  const dataset = { name: 'orders', source: 'shop.public.orders' };

  it('takes a dataset of a source of the model, stated or told by its database', () => {
    const stated = structuredClone(dataset);
    setSourceKey(stated, 'south');
    expect(missingSource(stated, [source('north', 'a'), source('south', 'b')])).toEqual([]);
    expect(missingSource(dataset, [source('north', 'a'), source('south', 'shop')])).toEqual([]);
  });

  it('refuses one the model no longer reads', () => {
    const stated = structuredClone(dataset);
    setSourceKey(stated, 'gone');
    expect(missingSource(stated, [source('north', 'a')])).toMatchObject([{ code: 'RESTORE_SOURCE_MISSING', details: { dataset: 'orders', sourceKey: 'gone' } }]);
    const document = { version: '0.1.1', semantic_model: [{ name: 'sales', datasets: [stated, { ...dataset, name: 'other' }] }] };
    expect(missingSourcesOf(document, [source('north', 'a'), source('south', 'b')]).map((r) => r.details.dataset)).toEqual(['orders', 'other']);
  });
});

describe('refusalOfCheck', () => {
  it.each([
    ['field', check('failed', 'COLUMN_NOT_FOUND', { missingColumns: ['region'] }), 'RESTORE_COLUMN_MISSING', ['region']],
    ['dataset', check('failed', 'SOURCE_NOT_FOUND'), 'RESTORE_COLUMN_MISSING', []],
    ['dataset', check('failed', 'QUERY_COLUMN_MISSING', { missingColumns: ['region'] }), 'RESTORE_COLUMN_MISSING', ['region']],
    ['metric', check('failed', 'column_missing', { missingColumns: ['orders.amount'] }), 'RESTORE_REFERENCE_MISSING', ['orders.amount']],
  ] as const)('a %s whose part is gone is refused (%o)', (kind, outcome, code, missing) => {
    expect(refusalOfCheck(kind, outcome)).toMatchObject({ code, details: { missing } });
  });

  it.each([
    ['metric', check('failed', 'dry_run_failed')],
    ['relationship', check('failed', 'low_match')],
    ['dataset', check('failed', 'KEY_NOT_UNIQUE')],
    ['field', check('inconclusive', 'COLUMN_NOT_FOUND')],
    ['field', check('passed')],
  ] as const)('a %s with %o is not refused', (kind, outcome) => {
    expect(refusalOfCheck(kind, outcome)).toBeNull();
  });
});

describe('refusalsOfQueries', () => {
  const problem = (code: string | undefined, pointer = '/semantic_model/0/datasets/0/source') => ({ source: 'knecta' as const, severity: 'error' as const, pointer, message: `About ${code}`, code });

  it('gives one refusal per code, with its problems', () => {
    const problems = [problem('QUERY_TOO_LONG', '/a'), problem('QUERY_NOT_READ_ONLY'), problem('QUERY_TOO_LONG', '/b')];
    expect(refusalsOfQueries(problems)).toEqual([
      { code: 'QUERY_TOO_LONG', message: 'About QUERY_TOO_LONG', details: { problems: [problems[0], problems[2]], truncated: false } },
      { code: 'QUERY_NOT_READ_ONLY', message: 'About QUERY_NOT_READ_ONLY', details: { problems: [problems[1]], truncated: false } },
    ]);
    expect(refusalsOfQueries([])).toEqual([]);
  });

  it('knows a missing source, calls any other problem invalid, and lists at most 100', () => {
    expect(refusalsOfQueries([problem('SOURCE_REQUIRED'), problem('OTHER')]).map((r) => r.code)).toEqual(['RESTORE_SOURCE_MISSING', 'RESTORE_INVALID']);
    const [many] = refusalsOfQueries(Array.from({ length: 101 }, () => problem('QUERY_TOO_LONG')));
    expect([(many.details.problems as unknown[]).length, many.details.truncated]).toEqual([100, true]);
  });
});

describe('refusalOf', () => {
  const body = (code: string, details?: object) => ({ code, message: 'Message', ...(details ? { details } : {}) });

  it.each([
    [new ConflictException(body('ELEMENT_EXISTS', { kind: 'metric', key: 'revenue', pointer: '/name' })), 'RESTORE_NAME_TAKEN', { kind: 'metric', key: 'revenue' }],
    [new NotFoundException(body('DATASET_NOT_FOUND')), 'RESTORE_PARENT_MISSING', { missing: [] }],
    [new ConflictException(body('QUERY_DROPS_FIELDS', { fields: ['amount'] })), 'RESTORE_COLUMN_MISSING', { missing: ['amount'] }],
    [new UnprocessableEntityException(body('SOURCE_REQUIRED')), 'RESTORE_SOURCE_MISSING', {}],
    [new UnprocessableEntityException(body('SOURCE_NOT_FOUND', { sourceKey: 'gone' })), 'RESTORE_SOURCE_MISSING', { sourceKey: 'gone' }],
    [new UnprocessableEntityException(body('MODEL_INVALID', { problems: [1] })), 'RESTORE_INVALID', { problems: [1] }],
    [new UnprocessableEntityException(body('OSSIE_SCHEMA_INVALID')), 'RESTORE_INVALID', {}],
    [new ForbiddenException(body('QUERY_DATASETS_DISABLED')), 'QUERY_DATASETS_DISABLED', {}],
    [new UnprocessableEntityException(body('QUERY_TOO_LONG')), 'QUERY_TOO_LONG', {}],
    [new ConflictException(body('RUN_IN_PROGRESS', { runId: 'r1' })), 'RUN_IN_PROGRESS', { runId: 'r1' }],
    [new HistoryUnreadableError(3, 'hash_differs'), 'HISTORY_UNREADABLE', {}],
  ])('%o is %s', (error, code, details) => {
    expect(refusalOf(error)).toMatchObject({ code, details });
  });

  it('says that the source of an older query cannot be told, not that it is gone, when the model has several', () => {
    const several = refusalOf(new UnprocessableEntityException(body('SOURCE_REQUIRED', { sourceKeys: ['shop', 'crm'] })))!;
    expect(several).toMatchObject({ code: 'RESTORE_SOURCE_MISSING', details: { sourceKeys: ['shop', 'crm'] } });
    expect(several.message).toContain('does not say which connection');
    expect(refusalOf(new UnprocessableEntityException(body('SOURCE_REQUIRED', { sourceKeys: [] })))!.message).toContain('no longer reads');
  });

  it('leaves an error that says nothing about the element to the caller', () => {
    for (const error of [
      new Error('x'),
      new HttpException('Too many', 429),
      new ConflictException(body('MODEL_VERSION_STALE')),
      new ServiceUnavailableException(body('CONNECTION_UNAVAILABLE')),
    ]) {
      expect(refusalOf(error)).toBeNull();
    }
  });

  it('answers each code with its status', () => {
    for (const [code, status] of Object.entries(RESTORE_REFUSALS)) {
      const error = refusalException(refusal(code as keyof typeof RESTORE_REFUSALS, 'Message', { missing: [] }));
      expect([error.getStatus(), error.getResponse()]).toEqual([status, { code, message: 'Message', details: { missing: [] } }]);
    }
  });
});
