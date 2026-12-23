/**
 * OD.17 (#585): the source changes guard in a diagnostic bundle, at level full
 * and shareable, and in its Markdown.
 */
import { DiagnosticBundleSchema, isRedacted } from './bundle.types';
import { buildBundle } from './build-bundle';
import { redactBundle } from './redact';
import { renderBundleMarkdown } from './render-markdown';
import { PLANTED, SENSITIVE, inputFor, standardInput, standardMetadata } from './__fixtures__/bundle.fixtures';

const OUTCOME = { checked: true, matched: ['orders.amount'], findingCodes: ['column_removed'], runId: 'run-1', ageHours: 3 };
const ELEMENTS = [{ kind: 'column', name: 'orders.amount', findingCode: 'column_removed' }];

function refusedInput(detail = 'I cannot answer this now: amount on orders changed in the source.') {
  const meta = standardMetadata();
  meta.cannotAnswer = { reason: 'source_changed', detail, changedElements: ELEMENTS };
  meta.guards = { sourceChanges: OUTCOME };
  return inputFor(meta, { content: detail });
}

const share = (input: ReturnType<typeof refusedInput>) => redactBundle(buildBundle(input), { sensitiveValues: SENSITIVE });

describe('diagnostic bundle: source changes guard (OD.17)', () => {
  it.each([
    ['full', () => buildBundle(refusedInput())],
    ['shareable', () => share(refusedInput())],
  ])('%s: keeps the code, the outcome and the element names', (_level, make) => {
    const bundle = make();
    expect(DiagnosticBundleSchema.safeParse(bundle).success).toBe(true);
    expect(bundle.outcome.cannotAnswer).toMatchObject({ reason: 'source_changed', changedElements: ELEMENTS });
    expect(bundle.checks.guards.sourceChanges).toEqual({ ...OUTCOME, reason: null });
    const markdown = renderBundleMarkdown(bundle);
    expect(markdown).toContain('orders.amount (column, column_removed)');
    expect(markdown).toContain('findings: column_removed');
  });

  it('shareable removes the detail text and anything planted in it', () => {
    const bundle = share(refusedInput(`I cannot answer this now: ${PLANTED.city} ${PLANTED.errorValue}`));
    expect(isRedacted(bundle.outcome.cannotAnswer!.detail!)).toBe(true);
    const all = `${JSON.stringify(bundle)}\n${renderBundleMarkdown(bundle)}`.toLowerCase();
    for (const planted of Object.values(PLANTED)) expect(all).not.toContain(planted.toLowerCase());
  });

  it('copies only the listed keys of an element and of the outcome', () => {
    const meta = standardMetadata();
    meta.cannotAnswer = { reason: 'source_changed', changedElements: [{ ...ELEMENTS[0], expression: PLANTED.errorValue }, { kind: 'column' }] };
    meta.guards = { sourceChanges: { ...OUTCOME, note: PLANTED.errorValue, checked: false, reason: 'diagnosis_too_old' } };
    const bundle = buildBundle(inputFor(meta));
    expect(bundle.outcome.cannotAnswer!.changedElements).toEqual(ELEMENTS);
    expect(bundle.checks.guards.sourceChanges).not.toHaveProperty('note');
    expect(bundle.checks.guards.sourceChanges!.reason).toBe('diagnosis_too_old');
  });

  it('a message without the guard has neither key', () => {
    const bundle = buildBundle(standardInput());
    expect(bundle.checks.guards).not.toHaveProperty('sourceChanges');
    expect(bundle.outcome.cannotAnswer?.changedElements).toBeUndefined();
    expect(renderBundleMarkdown(bundle)).not.toContain('sourceChanges');
  });
});
