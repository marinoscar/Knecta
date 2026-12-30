/** #1370: why a run has no dataset, and where the graph and the steps go from there. */
import { routeAfterDescribe } from '../../graph';
import { stepEnd } from '../../step-end';
import { describeFailure, DESCRIBE_FAILURE_MESSAGE } from '../describe-failure';

const failed = (...reasonCodes: string[]) => reasonCodes.map((reasonCode, i) => ({ table: `public.t${i}`, reasonCode, message: 'm' }));
const state = (over: Record<string, unknown> = {}) =>
  ({ datasets: [], selectedTables: ['public.t0', 'public.t1'], tableProfiles: [{}, {}], failedTableDetails: [], ...over }) as never;

describe('describeFailure', () => {
  it.each([
    ['one refused key among other failures', failed('llm_error', 'llm_key_refused'), 'llm_key_refused'],
    ['a failed call among unusable answers', failed('invalid_response', 'llm_error'), 'llm_error'],
    ['unusable answers only', failed('invalid_response', 'invalid_response'), 'no_tables_described'],
  ])('%s', (_name, failedTableDetails, code) => {
    expect(describeFailure(state({ failedTableDetails }))).toBe(code);
  });

  it('is no_tables_read when no table gave a profile', () => {
    expect(describeFailure(state({ tableProfiles: [], failedTableDetails: failed('discovery_failed') }))).toBe('no_tables_read');
  });

  it('is null while there is a dataset, however many tables failed', () => {
    expect(describeFailure(state({ datasets: [{}], failedTableDetails: failed('llm_key_refused') }))).toBeNull();
  });

  it('is null for a run that has no table to read', () => {
    expect(describeFailure(state({ selectedTables: [], tableProfiles: [] }))).toBeNull();
  });

  it('has a sentence for every code', () => {
    expect(Object.keys(DESCRIBE_FAILURE_MESSAGE).sort()).toEqual(['llm_error', 'llm_key_refused', 'no_tables_described', 'no_tables_read']);
  });
});

describe('after describing', () => {
  it('the graph ends a run without a dataset and goes on with one', () => {
    expect(routeAfterDescribe(state())).toBe('fail_run');
    expect(routeAfterDescribe(state({ datasets: [{}] }))).toBe('discover_relationships');
  });

  it('the failed step has the code of the run', () => {
    const out = { failedTableDetails: failed('llm_key_refused') };
    expect(stepEnd('describe_datasets', 'failed', state(), out, {} as never)).toEqual({ state: 'failed', code: 'llm_key_refused' });
  });
});
