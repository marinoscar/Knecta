import { deriveMode, deriveOutcome, DIAGNOSTIC_MODES, DIAGNOSTIC_OUTCOMES } from './outcome';

/**
 * DIAG.4 (#518): the outcome and mode of an answer. The list's SQL filter
 * mirrors these (`admin-diagnostics.sql.ts`); the PostgreSQL spec compares the two.
 */
describe('deriveOutcome', () => {
  it('has the five outcomes', () => {
    expect([...DIAGNOSTIC_OUTCOMES]).toEqual(['answer', 'clarification', 'cannot_answer', 'error', 'stopped']);
  });

  it('a failed status is an error whatever the metadata says', () => {
    expect(deriveOutcome('failed', null)).toBe('error');
    expect(deriveOutcome('failed', { cannotAnswer: { reason: 'x' } })).toBe('error');
  });

  it('a cancelled answer is stopped whatever the metadata says (#817)', () => {
    expect(deriveOutcome('cancelled', null)).toBe('stopped');
    expect(deriveOutcome('cancelled', { error: 'boom' })).toBe('stopped');
  });

  it('clarification_needed is a clarification whatever the metadata says', () => {
    expect(deriveOutcome('clarification_needed', undefined)).toBe('clarification');
    expect(deriveOutcome('clarification_needed', { cannotAnswer: {}, error: 'boom' })).toBe('clarification');
  });

  it('cannotAnswer wins over error', () => {
    expect(deriveOutcome('complete', { cannotAnswer: { reason: 'x' }, error: 'boom' })).toBe('cannot_answer');
  });

  it('a recorded error on a complete message is an error', () => {
    expect(deriveOutcome('complete', { error: 'boom' })).toBe('error');
  });

  it('anything else is an answer', () => {
    expect(deriveOutcome('complete', null)).toBe('answer');
    expect(deriveOutcome('complete', undefined)).toBe('answer');
    expect(deriveOutcome('complete', {})).toBe('answer');
  });

  it.each([
    ['null', null],
    ['undefined', undefined],
    ['false', false],
    ['zero', 0],
    ['an empty string', ''],
  ])('%s is not set, for cannotAnswer and for error', (_name, value) => {
    expect(deriveOutcome('complete', { cannotAnswer: value })).toBe('answer');
    expect(deriveOutcome('complete', { error: value })).toBe('answer');
  });

  it.each([
    ['an empty object', {}],
    ['an empty array', []],
    ['true', true],
    ['a non-zero number', 1],
    ['a string', 'false'],
  ])('%s is set', (_name, value) => {
    expect(deriveOutcome('complete', { cannotAnswer: value })).toBe('cannot_answer');
    expect(deriveOutcome('complete', { error: value })).toBe('error');
  });
});

describe('deriveMode', () => {
  it('has the two modes', () => {
    expect([...DIAGNOSTIC_MODES]).toEqual(['standard', 'deep_research']);
  });

  it('is deep research when the mode says so or a research record exists', () => {
    expect(deriveMode({ mode: 'deep_research' })).toBe('deep_research');
    expect(deriveMode({ research: {} })).toBe('deep_research');
    expect(deriveMode({ mode: 'standard', research: { scopeOutcome: 'briefed' } })).toBe('deep_research');
  });

  it('is standard otherwise', () => {
    expect(deriveMode(null)).toBe('standard');
    expect(deriveMode(undefined)).toBe('standard');
    expect(deriveMode({})).toBe('standard');
    expect(deriveMode({ mode: 'standard' })).toBe('standard');
    for (const research of [null, [], 'yes', 1, false]) expect(deriveMode({ research })).toBe('standard');
  });
});
