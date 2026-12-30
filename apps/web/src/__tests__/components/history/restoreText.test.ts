import { describe, expect, it } from 'vitest';
import { canRestoreEntry, canUndo, impactTouches, insteadOfUndo, refusalText, restoreChoices, restoreErrorText, unlinkedReminder } from '../../../components/history/restoreText';
import { BUSINESS_KINDS, MODEL_KINDS, isStaleRestore } from '../../../services/changeHistory';
import { ApiError } from '../../../services/http';
import { historyElement, historyTimeline, timelineEntry } from '../../helpers/historyElements';
import { QUERIES, SALES, impact, restoreChange } from '../../helpers/historyRestore';

const HISTORY_KINDS = [...MODEL_KINDS, ...BUSINESS_KINDS];
const REJECTED = { fragment: null, row: { reviewStatus: 'rejected', inModel: false, proposal: { fragment: { name: 'net_revenue' } } } };
const at = (version: number, current = false, previousVersion: number | null = version - 1) => ({ version, current, previousVersion });
const versions = (...args: Parameters<typeof restoreChoices>) => restoreChoices(...args).map((c) => c.version);

describe('what can be brought back', () => {
  it('offers the two versions a page shows, without how it is now and without one where the element was not there', () => {
    expect(versions(historyElement(), at(47))).toEqual([46, 47]);
    expect(versions(historyElement(), at(48, true))).toEqual([47]);
    expect(versions(historyElement({ change: 'added', before: null }), at(47))).toEqual([47]);
    expect(versions(historyElement({ change: 'added', before: null }), at(48, true))).toEqual([]);
    expect(versions(historyElement({ change: 'removed', after: null }), at(48, true))).toEqual([47]);
    expect(versions(historyElement({ fields: ['review_status'], after: REJECTED }), at(47))).toEqual([46]);
    expect(versions(historyElement({ change: 'removed', after: null }), at(41, false, null))).toEqual([]);
    // The version before was removed by age: an older one is not the state shown as "before"
    expect(versions(historyElement(), at(47, false, 40))).toEqual([47]);
  });

  it('offers no way back to the same content when only a status changed', () => {
    expect(versions(historyElement({ fields: ['check_status'], affectedOnly: true }), at(47))).toEqual([47]);
    expect(versions(historyElement({ fields: ['review_status'] }), at(48, true))).toEqual([]);
  });

  it('knows which entry of a timeline is how the element is now', () => {
    const [now, older] = [timelineEntry(), timelineEntry({ version: 44 })];
    expect(canRestoreEntry(now, historyTimeline([now, older]))).toBe(false);
    expect(canRestoreEntry(older, historyTimeline([now, older]))).toBe(true);
    // A later version does not list its elements, so the newest entry is not surely how it is now
    expect(canRestoreEntry(now, historyTimeline([now], { omittedVersions: [50] }))).toBe(true);
    const removed = timelineEntry({ version: 45, change: 'removed', after: null });
    expect(canRestoreEntry(removed, historyTimeline([now, removed]))).toBe(false);
  });

  it('offers an undo only where the element was there before', () => {
    expect(canUndo([restoreChange()], 'l-net')).toBe(true);
    expect(canUndo([restoreChange({ change: 'added', before: null })], 'l-net')).toBe(false);
    expect(canUndo([restoreChange({ before: REJECTED })], 'l-net')).toBe(false);
    expect(canUndo([restoreChange({ before: REJECTED, after: REJECTED })], 'l-net')).toBe(true);
    expect(canUndo([], 'l-net')).toBe(false);
    const part = restoreChange({ kind: 'context', change: 'added', before: null });
    expect(canUndo([part], 'l-net')).toBe(false);
    expect(canUndo([part, restoreChange({ kind: 'context', lineageId: 'l-2', after: null, change: 'removed' })], 'l-net')).toBe(true);
  });
});

describe('the way back without an undo', () => {
  const WHOLE = 'restore the whole business ontology to version 48, on the page of that version.';
  it.each([
    ['metric', 'model', 'The metric was not in the model before, so there is no earlier state to go back to. To take it out again, reject it.'],
    ['context', 'model', 'There was no generation context before. To take it out again, clear it in the model.'],
    ['concept', 'business', `The concept was not there before, so there is no earlier state to go back to. To take it out again, ${WHOLE}`],
    ['mapping', 'business', `The mapping was not there before, so there is no earlier state to go back to. To take it out again, ${WHOLE}`],
    [
      'concept_relationship',
      'business',
      'The relationship was not there before, so there is no earlier state to go back to. To take it out again, remove it in the YAML of its concept. If the mapping of that concept links it to data, remove the link first.',
    ],
  ] as const)('names what the web app can do for a %s', (kind, layer, expected) => {
    expect(insteadOfUndo(kind, layer, 49)).toBe(expected);
  });

  it.each(HISTORY_KINDS)('never tells a person to delete a %s: the web has no such action', (kind) => {
    const layer = (BUSINESS_KINDS as readonly string[]).includes(kind) ? 'business' : 'model';
    expect(insteadOfUndo(kind, layer, 49)).not.toMatch(/delete/i);
    expect(refusalText({ code: 'RESTORE_ELEMENT_ABSENT', message: '' }, { layer, kind, version: 5 })).not.toMatch(/delete/i);
  });
});

describe('refusals', () => {
  const model = { layer: 'model', kind: 'metric', version: 44 } as const;
  it.each([
    ['RESTORE_PARENT_MISSING', { missing: ['orders'] }, 'The table it belongs to, orders, is not in the model now. Restore the table first.'],
    ['RESTORE_REFERENCE_MISSING', { missing: ['orders.discount', 'orders.tax'] }, 'In version 44 it uses orders.discount and orders.tax, which the model does not have now. Restore that first.'],
    ['RESTORE_COLUMN_MISSING', { missing: ['discount'] }, 'The data source no longer has what it reads: discount.'],
    ['RESTORE_COLUMN_MISSING', { missing: [] }, 'The data source no longer has the table it reads.'],
    ['RESTORE_NAME_TAKEN', { kind: 'metric', key: 'net_revenue', pointer: '/name' }, 'Another metric is named net_revenue now. Rename that one first.'],
    ['RESTORE_NAME_TAKEN', { kind: 'dataset', key: 'orders', pointer: '/source' }, 'The table orders already reads this table of the database or query.'],
    ['RESTORE_INVALID', { problems: [{ message: 'A name is empty' }] }, 'The model would not be valid after it. A name is empty.'],
    ['RESTORE_ELEMENT_ABSENT', {}, 'It was not in the model in version 44. To take it out of the model, reject it.'],
    ['RESTORE_NOTHING_TO_CHANGE', {}, 'It is already as it was in version 44.'],
    ['RUN_IN_PROGRESS', { runId: 'r-1' }, 'A generation run is changing this model. Try again when it has ended.'],
    ['SOMETHING_NEW', {}, 'The API says why.'],
  ])('%s', (code, details, text) => {
    expect(refusalText({ code, message: 'The API says why', details }, model)).toBe(text);
  });

  it('speaks of a business ontology where it is one', () => {
    expect(refusalText({ code: 'RESTORE_ELEMENT_ABSENT', message: '' }, { layer: 'business', kind: 'concept', version: 5 })).toBe(
      'It was not there in version 5. To take it away, restore the whole business ontology to version 5, on the page of that version.',
    );
    expect(refusalText({ code: 'RESTORE_NAME_TAKEN', message: '', details: { name: 'Customer' } }, { layer: 'business', kind: 'concept', version: 5 })).toBe('Another concept is named Customer now. Rename that one first.');
    expect(refusalText({ code: 'RESTORE_NOTHING_TO_CHANGE', message: '' }, { layer: 'business', kind: null, version: 5 })).toBe('The business ontology is already as it was in version 5.');
  });
});

describe('errors', () => {
  it('knows a changed subject in both layers', () => {
    expect(isStaleRestore(new ApiError('Changed', 409, 'MODEL_VERSION_STALE'))).toBe(true);
    expect(isStaleRestore(new ApiError('Changed', 409, undefined, { reason: 'stale', currentVersion: 7 }))).toBe(true);
    expect(isStaleRestore(new ApiError('Changed', 409, undefined, { reason: 'concurrent_write' }))).toBe(true);
    expect(isStaleRestore(new ApiError('No column', 409, 'RESTORE_COLUMN_MISSING', { reason: 'column_missing' }))).toBe(false);
  });

  it('does not say that nothing was restored when no answer came', () => {
    expect(restoreErrorText(new ApiError('Offline', 0, undefined, undefined, 'network'), true)).toMatch(/not known whether it was restored/);
    expect(restoreErrorText(new ApiError('It took too long', 503, 'BULK_TIMEOUT'), true)).toBe('It took too long. Nothing was restored.');
    expect(restoreErrorText(new ApiError('Slow down', 429, 'TOO_MANY_REQUESTS', { retryAfterSeconds: 20 }), false)).toMatch(/Try again in 20 seconds/);
  });
});

describe('what else it touches', () => {
  const of = { layer: 'model', kind: 'metric', version: 44 } as const;
  const text = (over: Parameters<typeof impact>[0]) => impactTouches(impact(over), of).map((t) => `${t.chip} | ${t.title} | ${t.text}`);

  it('says that a check could not tell, or was not made, and never that it passed then', () => {
    expect(text({ check: { type: 'metric_dry_run', status: 'inconclusive', reasonCode: 'dry_run_error' }, warnings: [{ code: 'CHECK_NOT_RUN', message: '' }] })).toEqual([
      'Not known | The formula of version 44 | The check could not finish, so nobody knows whether it works today. The warehouse did not answer the dry run (a timeout or a permission error), so the result was not checked.',
    ]);
    expect(text({ check: { type: 'catalog', status: 'not_checked', reasonCode: 'computed_field' } })[0]).toMatch(/^Not checked \| .* They were not checked on the data source/);
    expect(text({ check: null, warnings: [{ code: 'CHECK_NOT_RUN', message: '' }] })).toEqual([expect.stringMatching(/^Not checked \| Nothing is checked on the data source/)]);
  });

  it('shows that a whole restore checks nothing as information, and lists unconnected concepts once', () => {
    const rows = impactTouches(
      impact({
        check: null,
        concepts: [{ ontologyId: 'o-1', name: 'Return rate', effect: 'not_connected' }],
        warnings: [{ code: 'CHECK_NOT_RUN', message: '', details: { fromVersion: 46 } }, { code: 'MAPPING_TARGET_MISSING', message: 'Missing', details: { concepts: 1 } }],
      }),
      { layer: 'model', kind: null, version: 46 },
    );
    expect(rows.map(({ chip, tone, title }) => [chip, tone, title])).toEqual([
      ['No data', 'warning', 'A concept without data: Return rate'],
      ['Not checked', 'info', 'Nothing is checked on the data source'],
    ]);
  });

  it('says that a failed metric comes back for a review', () => {
    expect(text({ check: { type: 'metric_dry_run', status: 'failed', reasonCode: 'dry_run_failed' } })[0]).toMatch(/^Check failed .*comes back as "Needs review", not as accepted/);
  });

  it('lists what follows, the queries, the concepts and the ontologies, and calls no query valid', () => {
    const rows = text({
      dependents: [
        { kind: 'metric', key: 'margin', effect: 'check_reset' },
        { kind: 'metric', key: 'share', effect: 'needs_edit' },
      ],
      verifiedQueries: QUERIES,
      concepts: [{ ontologyId: 'o-1', name: 'Net revenue', effect: 'mapping_affected' }],
      ontologiesOutOfDate: [SALES],
    });
    expect(rows.map((r) => r.split(' | ').slice(0, 2).join(' | '))).toEqual([
      'Checked | The formula of version 44',
      'Needs an edit | 1 other metric: share',
      'Not checked | 1 other metric: margin',
      '2 queries | Verified queries use it',
      '1 concept | A business concept maps to it: Net revenue',
      'Rebuild | Ontology "Sales" needs a rebuild',
    ]);
    expect(rows.join(' ')).not.toMatch(/valid\b/);
  });

  it.each([
    ['its full name', { relationship: 'Order.placed_by' }],
    ['its full name and its concept', { concept: 'Order', relationship: 'Order.placed_by' }],
    ['its own name and its concept', { concept: 'Order', relationship: 'placed_by' }],
    ['its full name beside another concept', { concept: 'Customer', relationship: 'Order.placed_by' }],
  ])('says that a relationship comes back without its link to data, given %s', (_what, details) => {
    const warning = { code: 'LINK_MAPPING_NOT_RESTORED', message: 'From the API', details };
    expect(text({ check: null, warnings: [warning] })).toEqual([
      'Not linked | The relationship Order.placed_by | The relationship comes back, but its link to data does not. Add the link in the mapping of Order after the restore.',
    ]);
    expect(unlinkedReminder(warning)).toBe('The relationship Order.placed_by came back without its link to data. Add the link in the mapping of Order.');
  });

  it('keeps what the API says when it does not name the relationship', () => {
    const warning = { code: 'LINK_MAPPING_NOT_RESTORED', message: 'A link was not restored' };
    expect(text({ check: null, warnings: [warning] })).toEqual(['Not linked | A relationship without its link to data | A link was not restored.']);
    expect(unlinkedReminder(warning)).toBe('A link was not restored.');
  });

  it('says that the connected semantic model stays', () => {
    expect(text({ check: null, warnings: [{ code: 'CONNECTION_NOT_CHANGED', message: 'From the API' }] })).toEqual([
      'Stays | The connected semantic model | A restore does not change it: the ontology keeps the semantic model it has now.',
    ]);
  });

  it('keeps a warning it does not know', () => {
    expect(text({ check: null, warnings: [{ code: 'NEW_ONE', message: 'Something to know' }] })).toEqual(['Note | Good to know | Something to know.']);
    expect(text({ check: null, warnings: [{ code: 'NEW_ONE', message: '' }] })).toEqual(['Note | Good to know | Knecta says no more about it than its code, NEW_ONE.']);
  });
});
