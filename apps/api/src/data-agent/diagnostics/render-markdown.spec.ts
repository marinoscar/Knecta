import { buildBundle } from './build-bundle';
import { redactBundle } from './redact';
import { renderBundleMarkdown, renderBundlesJsonl } from './render-markdown';
import {
  ALL_FIXTURES,
  PLANTED,
  SENSITIVE,
  inputFor,
  researchInput,
  standardInput,
  standardMetadata,
} from './__fixtures__/bundle.fixtures';

const headings = (md: string) => {
  // Headings inside fenced blocks (stored prompts) are not sections
  let fence: string | null = null;
  const out: string[] = [];
  for (const line of md.split('\n')) {
    const mark = /^(`{3,}|~{3,})/.exec(line)?.[1];
    if (mark) {
      if (!fence) fence = mark;
      else if (mark[0] === fence[0] && mark.length >= fence.length) fence = null;
      continue;
    }
    if (!fence && line.startsWith('## ')) out.push(line.slice(3));
  }
  return out;
};

describe('renderBundleMarkdown', () => {
  it('writes the sections of a data answer in order', () => {
    expect(headings(renderBundleMarkdown(buildBundle(standardInput())))).toEqual([
      'Question',
      'Signals',
      'Timeline',
      'Grounding',
      'Plan',
      'Steps',
      'Executed queries',
      'Checks and caveats',
      'Feedback',
      'Review',
      'Tool calls',
      'Model calls',
      'Answer',
      'Redaction',
    ]);
  });

  it('writes a Research section for Deep research', () => {
    const list = headings(renderBundleMarkdown(buildBundle(researchInput())));
    expect(list.indexOf('Research')).toBe(list.indexOf('Checks and caveats') + 1);
  });

  it('fences SQL and puts model calls in <details>', () => {
    const md = renderBundleMarkdown(buildBundle(standardInput()));
    expect(md).toMatch(/```sql\nSELECT "region"/);
    expect((md.match(/<details>/g) ?? []).length).toBeGreaterThanOrEqual(12);
    expect((md.match(/<details>/g) ?? []).length).toBe((md.match(/<\/details>/g) ?? []).length);
    expect(md).toContain('### Call 1: router / route');
  });

  it('writes the review with its SQL and note, and no section without one (#545)', () => {
    const full = renderBundleMarkdown(buildBundle(standardInput()));
    expect(full).toContain('| wrong_filter_or_date | answer | orders, customers | Customer | true | 2026-12-20T11:00:06.000Z |');
    expect(full).toContain('**Corrected SQL:**');
    expect(full).toContain(PLANTED.reviewNote);
    const shareable = renderBundleMarkdown(redactBundle(buildBundle(standardInput()), { sensitiveValues: SENSITIVE }));
    expect(shareable).toContain('| wrong_filter_or_date | answer | orders, customers | Customer | true |');
    expect(shareable).toContain('**Note:** _[redacted: omitted]_');
    expect(headings(renderBundleMarkdown(buildBundle(inputFor(standardMetadata(), { review: null }))))).not.toContain('Review');
  });

  it('renders redaction markers', () => {
    const md = renderBundleMarkdown(redactBundle(buildBundle(standardInput()), { sensitiveValues: SENSITIVE }));
    expect(md).toContain('_[redacted: contains_result_values]_');
    expect(md).toContain('_[redacted: omitted]_');
    expect(md).not.toContain('[object Object]');
    expect(md).toContain('Level: shareable');
  });

  it('says when the traces were purged', () => {
    const md = renderBundleMarkdown(buildBundle(inputFor(standardMetadata(), { traces: [] })));
    expect(md).toContain('The traces of this message were deleted (retention): prompts and responses are no longer stored.');
  });

  it.each(ALL_FIXTURES)('%s renders without object or undefined artefacts', (_name, make) => {
    const md = renderBundleMarkdown(buildBundle(make()));
    expect(md).not.toContain('[object Object]');
    expect(md).not.toMatch(/\bundefined\b/);
  });
});

describe('renderBundlesJsonl', () => {
  it('writes one valid JSON object per line', () => {
    const bundles = ALL_FIXTURES.map(([, make]) => buildBundle(make()));
    const lines = renderBundlesJsonl(bundles).split('\n').filter(Boolean);
    expect(lines).toHaveLength(bundles.length);
    expect(lines.map((l) => JSON.parse(l))).toEqual(JSON.parse(JSON.stringify(bundles)));
    expect(renderBundlesJsonl([])).toBe('');
  });
});
