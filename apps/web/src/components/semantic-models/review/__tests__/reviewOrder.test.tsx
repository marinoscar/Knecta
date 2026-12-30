/** #1350: the words of a review reason and of a source, the line of "Review first", and the order kept in the address. */
import type { ReactNode } from 'react';
import { describe, it, expect, vi } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import { MemoryRouter, useLocation, useNavigationType } from 'react-router-dom';
import { reviewLine, reviewReason, sourceInShort } from '../reviewReasons';
import { useReviewOrder } from '../useReviewOrder';
import type { ModelElement, ProvenanceEntry } from '../../../../services/semanticModelElements';

type Row = Parameters<typeof reviewLine>[0];
const row = (over: Partial<Row> = {}): Row => ({ kind: 'field', origin: 'generated', checkStatus: 'not_checked', ...over });
const review = (...reasons: string[]): ModelElement['review'] => ({ rank: 'high', reasons, uses: null });

const NAMES = new Map([['part-1', 'consultas.sql']]);
const GONE: ProvenanceEntry = { kind: 'sql_file', partId: 'part-9', statements: 3 };
const QUERIES: ProvenanceEntry = { kind: 'query_history', statements: 14 };

describe('reviewReason', () => {
  it.each([
    ['check_failed', 'its check failed'],
    ['check_inconclusive', 'its check could not decide'],
    ['not_checked', 'not checked on the data'],
    ['fan_out', 'its join repeats rows'],
    ['filter_value_unknown', 'filters on a value the data does not have'],
    ['model_suggested', 'suggested by the AI model'],
    ['inferred', 'not declared in the database'],
    ['names_only', 'from names only'],
    ['used_often', 'used often'],
    ['unused', 'not used in the SQL that was read'],
  ])('says %s in words', (code, words) => {
    expect(reviewReason(code)).toBe(words);
  });

  it('reads an unknown code as its own words, also one that is a property of every object', () => {
    expect(reviewReason('stale_since_last_run')).toBe('stale since last run');
    expect(reviewReason('constructor')).toBe('constructor');
    expect(reviewReason('toString')).toBe('toString');
    expect(reviewReason('has_own_property')).toBe('has own property');
  });
});

describe('sourceInShort', () => {
  it('says nothing for an older API that does not send provenance', () => {
    expect(sourceInShort(row({ provenance: undefined }), NAMES)).toBeNull();
  });

  it.each([
    ['user', 'Added by a person'],
    ['imported', 'Imported from a file'],
    ['declared', 'Declared in the database'],
    ['generated', 'From names only'],
    ['inferred', 'From names only'],
    ['model_suggested', 'From names only'],
  ] as const)('without any source, origin %s reads "%s"', (origin, words) => {
    expect(sourceInShort(row({ origin, provenance: null }), NAMES)).toBe(words);
    expect(sourceInShort(row({ origin, provenance: [] }), NAMES)).toBe(words);
    // The data itself is not a source of the meaning
    expect(sourceInShort(row({ origin, provenance: [{ kind: 'profile' }] }), NAMES)).toBe(words);
  });

  it('names the source, and says so when its part was removed since', () => {
    expect(sourceInShort(row({ provenance: [{ kind: 'sql_file', partId: 'part-1', statements: 9 }] }), NAMES)).toBe('Seen in 9 statements of consultas.sql');
    expect(sourceInShort(row({ provenance: [GONE] }), NAMES)).toBe('From context that was removed since');
    expect(sourceInShort(row({ origin: 'user', provenance: [GONE] }), NAMES)).toBe('From context that was removed since');
    // Names that could not be read do not make a part "removed"
    expect(sourceInShort(row({ provenance: [GONE] }), null)).toBe('Seen in 3 statements of a SQL file');
  });
});

describe('reviewLine', () => {
  it('works for a row without review, and is null when nothing is known', () => {
    expect(reviewLine(row(), null)).toBeNull();
    expect(reviewLine(row({ provenance: null }), null)).toBe('From names only');
    expect(reviewLine(row({ kind: 'relationship', origin: 'declared', provenance: null, checkStatus: 'passed' }), null)).toBe('Declared in the database · proven on the data');
    expect(reviewLine(row({ kind: 'metric', provenance: [QUERIES], checkStatus: 'passed' }), null)).toBe('Seen in 14 queries · runs on the data');
    // A passed check says nothing for a dataset or a field
    expect(reviewLine(row({ provenance: [QUERIES], checkStatus: 'passed' }), null)).toBe('Seen in 14 queries');
  });

  it('gives at most two reasons after the source', () => {
    expect(reviewLine(row({ provenance: [QUERIES], review: review('check_failed', 'fan_out', 'inferred') }), null)).toBe('Seen in 14 queries · its check failed · its join repeats rows');
  });

  it('does not repeat "used often" beside a count', () => {
    expect(reviewLine(row({ provenance: [QUERIES], review: review('used_often', 'inferred') }), null)).toBe('Seen in 14 queries · not declared in the database');
    // Without a count, it is the only thing that says so
    expect(reviewLine(row({ provenance: [{ kind: 'view', viewName: 'ventas' }], review: review('used_often') }), null)).toBe('Used in the view ventas · used often');
  });

  it('does not repeat "names only" beside the source', () => {
    expect(reviewLine(row({ provenance: null, review: review('names_only', 'unused') }), null)).toBe('From names only · not used in the SQL that was read');
    expect(reviewLine(row({ provenance: undefined, review: review('names_only') }), null)).toBe('From names only');
  });
});

describe('useReviewOrder', () => {
  function setup(route: string, sourceParam?: string) {
    const onChange = vi.fn();
    const view = renderHook(() => ({ order: useReviewOrder(onChange, sourceParam), search: useLocation().search, navigation: useNavigationType() }), {
      wrapper: ({ children }: { children: ReactNode }) => <MemoryRouter initialEntries={[route]}>{children}</MemoryRouter>,
    });
    return { ...view, onChange };
  }

  it('is in review order with no filter by default, and reads both from the address', () => {
    expect(setup('/x').result.current.order.query).toEqual({ sort: 'review' });
    expect(setup('/x?sort=other&source=other').result.current.order.query).toEqual({ sort: 'review' });
    const { result } = setup('/x?sort=name&source=names_only');
    expect(result.current.order).toMatchObject({ sort: 'name', namesOnly: true, query: { sort: 'name', source: 'names_only' } });
  });

  it('writes the choice, keeps the other parameters, goes back to page 1 and adds no history entry', () => {
    const { result, onChange } = setup('/x?element=orders');
    act(() => result.current.order.setSort('name'));
    expect(result.current.search).toBe('?element=orders&sort=name');
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(result.current.navigation).toBe('REPLACE');
    act(() => result.current.order.setNamesOnly(true));
    expect(result.current.search).toBe('?element=orders&sort=name&source=names_only');
    expect(result.current.order.query).toEqual({ sort: 'name', source: 'names_only' });
    // Review order and no filter are not written
    act(() => result.current.order.setSort('review'));
    act(() => result.current.order.setNamesOnly(false));
    expect(result.current.search).toBe('?element=orders');
    expect(onChange).toHaveBeenCalledTimes(4);
  });

  it('keeps the same query until the choice changes', () => {
    const { result, rerender } = setup('/x');
    const query = result.current.order.query;
    rerender();
    expect(result.current.order.query).toBe(query);
  });

  it('keeps a second list under its own parameter', () => {
    const { result } = setup('/x?source=names_only', 'fieldSource');
    expect(result.current.order.namesOnly).toBe(false);
    act(() => result.current.order.setNamesOnly(true));
    expect(result.current.search).toBe('?source=names_only&fieldSource=names_only');
  });
});
