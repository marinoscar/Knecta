/** #1339: what a run read of its context and what it could not use, in the run report and in the progress of a run. */
import { describe, it, expect } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { server } from '../../../../__tests__/mocks/server';
import { render, mockUser } from '../../../../__tests__/utils/test-utils';
import type { RunContextReport } from '../../../../services/semanticModelRuns';
import type { JobProgressStep } from '../../../../types/jobProgress';
import { RunReportView } from '../RunReportView';
import { contextNotUsed, contextRows, namedParts } from '../evidenceText';
import { runSteps } from '../runReport';
import { stepDetail, stepStateText, stepTitle } from '../runText';
import { CLEAN_REPORT, EVIDENCE, progressAt, run } from './fixtures';

const user = { ...mockUser, permissions: [...mockUser.permissions, 'semantic_models:read'] };

const WHOLE: RunContextReport = {
  mode: 'whole',
  estimatedTokens: 900,
  windowTokens: 128000,
  notes: { parts: 1 },
  files: { total: 2, read: 2, notRead: [] },
  sections: null,
  steps: [],
  notInRun: { sections: 0, partIds: [] },
};
const SELECTED: RunContextReport = {
  mode: 'selected',
  estimatedTokens: 90000,
  windowTokens: 128000,
  notes: { parts: 1 },
  files: { total: 3, read: 2, notRead: [{ partId: 'f-scan', code: 'NO_TEXT' }] },
  sections: { total: 40, general: 6, targeted: 34 },
  steps: [
    { step: 'describe_datasets', calls: 13, sent: 20, heldBack: 12 },
    { step: 'prove_relationships', calls: 1, sent: 3, heldBack: 0 },
    { step: 'check_metrics', calls: 1, sent: 4, heldBack: 1 },
  ],
  notInRun: { sections: 3, partIds: ['f-dict'] },
};

/** Counts the requests for the context, whose parts hold the file names. */
function serveNames(answer: () => Response = () => HttpResponse.json({ data: { parts: [{ id: 'f-scan', kind: 'file', title: 'x', fileName: 'escaneo.pdf' }, { id: 'f-dict', kind: 'file', title: 'diccionario.md' }] } })) {
  const asked: string[] = [];
  server.use(
    http.get('*/api/semantic-models/:id/context', ({ params }) => {
      asked.push(String(params.id));
      return answer();
    }),
  );
  return asked;
}

const show = (context: RunContextReport | null | undefined, over: Partial<typeof CLEAN_REPORT> = {}, modelId: string | null = 'model-1') =>
  render(<RunReportView run={run({ report: { ...CLEAN_REPORT, ...over, context } })} modelId={modelId} isLatest={false} canWrite />, { wrapperOptions: { user } });
const read = () => screen.getByRole('region', { name: 'What the agent read' });
const notUsed = () => screen.getByRole('region', { name: 'What it could not use' });
const lines = () => within(notUsed()).getAllByRole('listitem').map((li) => li.textContent);
const settle = () => new Promise((resolve) => setTimeout(resolve, 30));

describe('"What the agent read"', () => {
  it('says that every step read a small context whole, asks for no name and has nothing it could not use', async () => {
    const asked = serveNames();
    show(WHOLE);
    expect(read().textContent).toContain('Tables5Your notesread by every stepYour files2Every step read all of the context.');
    expect(read()).not.toHaveTextContent('Parts of your files');
    expect(screen.queryByRole('region', { name: 'What it could not use' })).not.toBeInTheDocument();
    await settle();
    expect(asked).toEqual([]);
  });

  it('counts the parts of a large context and says what each step read', () => {
    serveNames();
    show(SELECTED);
    expect(read().textContent).toContain(
      'Tables5Your notesread by every stepYour files2 of 3Parts of your files40General parts6, read by every stepParts about tables34' +
        'The context is large, so each step read your notes, the general parts and the parts about its tables.',
    );
  });

  it('leaves out the notes and the files of a context without them', () => {
    expect(contextRows({ ...WHOLE, notes: { parts: 0 } })).toEqual([['Your files', '2']]);
    expect(contextRows({ ...WHOLE, files: { total: 0, read: 0, notRead: [] } })).toEqual([['Your notes', 'read by every step']]);
  });

  it('is one section with the views and SQL files', () => {
    serveNames();
    server.use(http.get('*/api/semantic-models/model-1/evidence/summary', () => HttpResponse.json({}, { status: 500 })));
    show(WHOLE, { evidence: EVIDENCE });
    expect(screen.getAllByRole('region', { name: 'What the agent read' })).toHaveLength(1);
    expect(within(read()).getByText('Every step read all of the context.')).toBeInTheDocument();
    expect(within(read()).getByRole('list', { name: 'Views and SQL files' })).toBeInTheDocument();
  });

  it.each([['an older run', undefined], ['a run without a context', null]] as const)('has only the tables for %s, and nothing is asked', async (_name, context) => {
    const asked = serveNames();
    show(context);
    expect(read().textContent).toBe('What the agent readTables5');
    expect(screen.queryByRole('region', { name: 'What it could not use' })).not.toBeInTheDocument();
    expect(screen.queryByText('Read your context')).not.toBeInTheDocument();
    await settle();
    expect(asked).toEqual([]);
  });
});

describe('"What it could not use"', () => {
  it('names the file that was not read, counts what was held back per step and what is about other tables', async () => {
    const asked = serveNames();
    show(SELECTED);
    await within(notUsed()).findByText(/escaneo\.pdf/);
    expect(lines()).toEqual([
      'escaneo.pdf: no text in the file. Add a version with selectable text to use it.',
      '12 parts of your files did not fit in the step that describes tables.',
      '1 part of your files did not fit in the step that proposes metrics.',
      'To use them, shorten the files, or ask an administrator for a model that reads more.',
      '3 parts of diccionario.md are about tables that are not in this run.',
    ]);
    expect(asked).toEqual(['model-1']);
  });

  it('is one section, the context first, then the views and SQL files', async () => {
    serveNames();
    server.use(http.get('*/api/semantic-models/model-1/evidence/summary', () => HttpResponse.json({}, { status: 500 })));
    show(SELECTED, { evidence: EVIDENCE });
    expect(screen.getAllByRole('region', { name: 'What it could not use' })).toHaveLength(1);
    expect(within(read()).getAllByText('Tables')).toHaveLength(1);
    const [context, sql] = within(notUsed()).getAllByRole('list');
    expect(context).toHaveAccessibleName('Context that was not used');
    expect(within(context).getAllByRole('listitem')).toHaveLength(5);
    expect(sql).toHaveAccessibleName('Views and SQL files that were not used');
    expect(within(sql).getAllByRole('listitem').length).toBeGreaterThan(0);
  });

  it('says "A file" when the names cannot be read', async () => {
    const asked = serveNames(() => HttpResponse.json({}, { status: 500 }));
    show(SELECTED);
    await waitFor(() => expect(asked).toHaveLength(1));
    await settle();
    expect(lines()[0]).toBe('A file: no text in the file. Add a version with selectable text to use it.');
    expect(lines().at(-1)).toBe('3 parts of your files are about tables that are not in this run.');
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('asks for no name when no file is named', async () => {
    const asked = serveNames();
    show({ ...SELECTED, files: { total: 1, read: 1, notRead: [] }, notInRun: { sections: 0, partIds: [] } });
    expect(lines()).toHaveLength(3);
    await settle();
    expect(asked).toEqual([]);
  });

  it('says one part about other tables, names no file when they are of several, and no reason code', () => {
    const names = new Map([['a', 'a.md'], ['b', 'b.md']]);
    const one = contextNotUsed({ ...WHOLE, notInRun: { sections: 1, partIds: ['a'] } }, names);
    expect(one).toEqual([{ text: '1 part of a.md is about tables that are not in this run.', warning: false }]);
    const two = contextNotUsed({ ...WHOLE, notInRun: { sections: 2, partIds: ['a', 'b'] } }, names);
    expect(two[0].text).toBe('2 parts of your files are about tables that are not in this run.');
    const unknown = contextNotUsed({ ...SELECTED, files: { total: 1, read: 0, notRead: [{ partId: 'a', code: 'constructor' }] }, steps: [{ step: 'something_new', calls: 1, sent: 0, heldBack: 2 }], notInRun: { sections: 0, partIds: [] } }, names);
    expect(unknown.map((n) => n.text).slice(0, 2)).toEqual(['a.md: Knecta could not read it. Add it in another form to use it.', '2 parts of your files did not fit in another step.']);
    expect(namedParts(SELECTED)).toEqual(['f-scan', 'f-dict']);
  });
});

describe('the tables that could not be listed', () => {
  const lead = 'Every step may have read parts about tables that are not in this run: Knecta could not list those tables';
  const withCode = (namesCode: string | null, sections = 0): RunContextReport => ({ ...WHOLE, notInRun: { sections, partIds: sections ? ['a'] : [], namesCode } });

  it.each([
    ['permission_denied', `${lead}, because the login may not see them.`],
    ['discovery_failed', `${lead}, because the data source did not answer as expected.`],
    ['no_warehouse', `${lead}, because no warehouse was running.`],
    ['unity_catalog_required', `${lead}, because they are not in Unity Catalog.`],
    ['timed_out', `${lead}, because the data source did not answer in time.`],
    ['something_new', `${lead}.`],
    ['constructor', `${lead}.`],
  ])('says why for %s, also when no part was left out', (code, text) => {
    expect(contextNotUsed(withCode(code), new Map())).toEqual([{ text, warning: false }]);
  });

  it('shows the section for it alone, and asks for no file name', async () => {
    const asked = serveNames();
    show(withCode('no_warehouse'));
    expect(lines()).toEqual([`${lead}, because no warehouse was running.`]);
    await settle();
    expect(asked).toEqual([]);
  });

  it('comes after what is about tables not in the run', () => {
    const texts = contextNotUsed(withCode('timed_out', 2), new Map([['a', 'a.md']])).map((n) => n.text);
    expect(texts).toEqual(['2 parts of a.md are about tables that are not in this run.', `${lead}, because the data source did not answer in time.`]);
  });

  it('says nothing when they were listed, or for a run from before the field', () => {
    expect(contextNotUsed(withCode(null), new Map())).toEqual([]);
    expect(contextNotUsed(WHOLE, new Map())).toEqual([]);
    expect(WHOLE.notInRun).not.toHaveProperty('namesCode');
  });
});

describe('the step "Read your context"', () => {
  const step = (over: Partial<JobProgressStep> = {}): JobProgressStep => ({ key: 'read_context', state: 'done', done: 3, total: 3, errorCode: null, ...over });
  const at = progressAt();

  it('has its title and what it does', () => {
    expect(stepTitle('read_context', [])).toBe('Read your context');
    expect(stepDetail(step(), at)).toBe('Your notes and files, matched to the tables of the run');
  });

  it('counts the sources read, all or part of them', () => {
    expect(stepStateText(step(), at)).toBe('Done · 3 sources read');
    expect(stepStateText(step({ done: 1, total: 1 }), at)).toBe('Done · 1 source read');
    expect(stepStateText(step({ done: 2 }), at)).toBe('Done · 2 of 3 sources read');
    expect(stepStateText(step({ state: 'running', done: 1 }), at)).toBe('1 of 3 sources');
  });

  it('says that a run without a context has none, and otherwise why it was skipped', () => {
    const skipped = step({ state: 'skipped', done: null, total: null, errorCode: 'nothing_to_do' });
    expect(stepStateText(skipped, at)).toBe('Skipped');
    expect(stepDetail(skipped, at)).toBe('This run has no context.');
    expect(stepDetail(step({ state: 'skipped', errorCode: 'switched_off' }), at)).toBe('This step is switched off in the settings.');
    expect(stepDetail({ ...skipped, key: 'check_metrics' }, at)).toBe('There was nothing to do in this step.');
  });

  it.each([['done', 'Done'], ['partial', 'Partly done'], ['skipped', 'Skipped']] as const)('is first in the report when %s', (status, chip) => {
    const phases = [{ ...CLEAN_REPORT.phases[0], name: 'read_context', status }, ...CLEAN_REPORT.phases];
    expect(runSteps({ ...CLEAN_REPORT, phases })[0]).toMatchObject({ label: 'Read your context', chip });
  });

  it('is not listed for a run that never had it', () => {
    expect(runSteps(CLEAN_REPORT).map((s) => s.label)).not.toContain('Read your context');
  });
});
