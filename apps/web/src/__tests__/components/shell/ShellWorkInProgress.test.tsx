// "N running" in the top bar and the panel behind it (#830).
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { useLocation } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ShellAppBar } from '../../../components/shell';
import { finishedToday, jobPercent, outcomeOf, runningTitle, stepLine } from '../../../components/shell/workInProgressText';
import { MY_JOBS_IDLE_POLL_MS, MY_JOBS_POLL_MS } from '../../../hooks/useMyJobs';
import { api } from '../../../services/api';
import type { MyJob, MyJobs } from '../../../services/jobs';
import type { JobProgressView, JobStepState } from '../../../types/jobProgress';
import { setPreferredTimeZone } from '../../../ui';
import { server } from '../../mocks/server';
import { render } from '../../utils/test-utils';
import { mockViewportWidth } from '../../utils/viewport';

const MARIA = { id: 'u-1', name: 'María López' };

const steps = (current: number, state: JobStepState, ...keys: string[]) =>
  keys.map((key, i) => ({ key, state: i + 1 < current ? ('done' as const) : i + 1 === current ? state : ('waiting' as const), done: null, total: null, errorCode: null }));

function job(type: string, name: string, progress: Partial<JobProgressView>, over: Partial<MyJob> = {}): MyJob {
  const now = new Date().toISOString();
  return {
    type,
    id: `${type}-1`,
    subject: { kind: 'ontology', id: 's-1', name },
    progress: {
      kind: type, status: 'running', percent: 0, stepIndex: 1, stepCount: progress.steps?.length ?? 0, steps: [], startedAt: now, finishedAt: null, updatedAt: now,
      startedBy: MARIA, errorCode: null, canCancel: false, canRetry: false, ...progress,
    },
    href: '/ontologies/s-1',
    ...over,
  };
}

const generation = (over: Partial<JobProgressView> = {}) =>
  job('semantic_model_run', 'Upstream operations', { kind: 'generate', percent: 31, stepIndex: 2, steps: steps(2, 'running', 'profile_tables', 'describe_datasets', 'prove_relationships'), ...over }, { href: '/semantic-models/runs/r-1' });
const examination = () =>
  job('doctor_check_up', 'Sales', { kind: 'check_up_full', percent: 44, stepIndex: 2, steps: steps(2, 'running', 'loading', 'proving_relationships') }, { href: '/ontologies/s-1?section=doctor' });
const built = (over: Partial<JobProgressView> = {}) => job('ontology_build', 'Sales', { kind: 'create', status: 'completed', percent: 100, finishedAt: new Date().toISOString(), ...over });
const failedRun = (over: Partial<JobProgressView> = {}) =>
  job('semantic_model_run', 'Asset maintenance', { kind: 'generate', status: 'failed', finishedAt: new Date().toISOString(), canRetry: true, ...over }, { id: 'r-2', href: '/semantic-models/runs/r-2' });

let answer: MyJobs | 'fails';
let asked: number;
let restore: () => void;

function Where() {
  const { pathname, search } = useLocation();
  return <output data-testid="where">{pathname + search}</output>;
}

function renderBar(width = 1440) {
  restore = mockViewportWidth(width);
  return render(
    <>
      <ShellAppBar />
      <Where />
    </>,
  );
}

const button = () => screen.findByRole('button', { name: /show work in progress/ });
const noButton = () => expect(screen.queryByRole('button', { name: /show work in progress/ })).toBeNull();
const texts = (el: HTMLElement) => within(el).getAllByRole('listitem').map((li) => li.textContent);

beforeEach(() => {
  answer = { items: [], unavailable: [] };
  asked = 0;
  restore = () => undefined;
  server.use(
    http.get('*/api/jobs/mine', () => {
      asked += 1;
      return answer === 'fails' ? HttpResponse.json({ message: 'boom' }, { status: 500 }) : HttpResponse.json({ data: answer });
    }),
  );
});
afterEach(() => {
  restore();
  vi.useRealTimers();
});

describe('the "N running" button', () => {
  it('is hidden while nothing runs, also when something finished today', async () => {
    answer = { items: [built()], unavailable: [] };
    renderBar();
    await waitFor(() => expect(asked).toBe(1));
    await act(async () => undefined);
    noButton();
  });

  it('counts what runs and says so in its name', async () => {
    answer = { items: [generation(), examination(), built()], unavailable: [] };
    renderBar();
    expect(await button()).toHaveAccessibleName('2 running, show work in progress');
    expect(await button()).toHaveTextContent('2 running');
    expect(await button()).toHaveAttribute('aria-haspopup', 'dialog');
    expect(await button()).toHaveAttribute('aria-expanded', 'false');
  });

  it('shows no error in the header when it cannot be read', async () => {
    answer = 'fails';
    renderBar();
    await waitFor(() => expect(asked).toBe(1));
    await act(async () => undefined);
    noButton();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.queryByText(/connection lost/i)).toBeNull();
  });

  it('asks again when a request started background work, not after another write', async () => {
    server.use(
      http.post('*/api/ontologies', () => HttpResponse.json({ data: {} }, { status: 201 })),
      http.post('*/api/data-agent/chats', () => HttpResponse.json({ data: {} }, { status: 201 })),
      http.post('*/api/connections/c-1/test', () => HttpResponse.json({ data: {} }, { status: 200 })),
    );
    renderBar();
    await waitFor(() => expect(asked).toBe(1));
    await api.post('/data-agent/chats', {});
    await api.post('/connections/c-1/test', {});
    expect(asked).toBe(1);
    answer = { items: [generation()], unavailable: [] };
    await act(async () => void (await api.post('/ontologies', {})));
    expect(await button()).toHaveTextContent('1 running');
    expect(asked).toBe(2);
  });
});

describe('the panel', () => {
  it('lists what runs and what finished today, each a link to its page', async () => {
    answer = { items: [generation(), examination(), failedRun(), built()], unavailable: [] };
    const user = userEvent.setup();
    renderBar();
    await user.click(await button());

    const dialog = await screen.findByRole('dialog', { name: 'Work in progress' });
    const live = within(dialog).getByRole('list', { name: 'Work in progress' });
    expect(texts(live)).toEqual([
      'Generating a semantic model31%Upstream operationsStep 2 of 3 · Describe tables and fields',
      'Examining an ontology44%SalesStep 2 of 2 · Prove relationships',
    ]);
    const finished = within(dialog).getByRole('list', { name: 'Finished today' });
    expect(within(finished).getByRole('link', { name: /Run stopped · Asset maintenance.*Try again/ })).toHaveAttribute('href', '/semantic-models/runs/r-2');
    expect(within(finished).getByRole('link', { name: /Ontology built · Sales.*\d\d:\d\d/ })).toHaveAttribute('href', '/ontologies/s-1');
    expect(within(dialog).queryByText(/could not be listed/)).toBeNull();

    await user.click(within(live).getByRole('link', { name: /Examining an ontology/ }));
    expect(screen.getByTestId('where')).toHaveTextContent('/ontologies/s-1?section=doctor');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it.each([
    ['data_import_run', 'import', 'uploading', 'Importing a file', 'Store the tables'],
    ['semantic_model_deletion', 'semantic_model_deletion', 'delete_review', 'Deleting a semantic model', 'Delete the review history'],
    ['benchmark_suite', 'install', 'load_data', 'Installing a benchmark suite', 'Load the data'],
    ['benchmark_suite', 'reload_data', 'create_database', 'Reloading benchmark data', 'Check the database'],
    ['benchmark_suite', 'restore', 'build_ontology', 'Restoring factory settings', 'Rebuild the ontology'],
    ['benchmark_suite', 'uninstall', 'drop_database', 'Uninstalling a benchmark suite', 'Delete the database'],
    // Not "Generating a semantic model", which has the same kind
    ['benchmark_generated', 'generate', 'generate_model', 'Generating benchmark semantics', 'Write the semantic model'],
    ['benchmark_generated', 'remove_generated', 'delete_model', 'Deleting generated semantics', 'Delete the semantic model'],
    ['benchmark_public_pack', 'pack_install', 'download', 'Installing a public pack', 'Download the files'],
    ['benchmark_public_pack', 'pack_uninstall', 'delete_files', 'Uninstalling a public pack', 'Delete the downloaded files'],
    ['benchmark_checks', 'component_checks', 'join_paths', 'Running component checks', 'Join paths'],
    // The kind "install" is also that of a benchmark suite
    ['sample_data', 'install', 'add_questions', 'Installing sample data', 'Add the verified questions'],
    ['sample_data', 'remove', 'drop_database', 'Removing sample data', 'Delete the database'],
  ])('names a job of type %s, kind %s, and its step', async (type, kind, step, title, stepTitle) => {
    answer = { items: [job(type, 'Compras', { kind, percent: 40, stepIndex: 2, steps: steps(2, 'running', 'before', step) })], unavailable: [] };
    renderBar();
    fireEvent.click(await button());
    const live = within(await screen.findByRole('dialog')).getByRole('list', { name: 'Work in progress' });
    expect(texts(live)).toEqual([`${title}40%ComprasStep 2 of 2 · ${stepTitle}`]);
  });

  it('opens and closes with the keyboard and gives the focus back', async () => {
    answer = { items: [generation()], unavailable: [] };
    const user = userEvent.setup();
    renderBar();
    const opener = await button();
    opener.focus();
    await user.keyboard('{Enter}');
    const dialog = await screen.findByRole('dialog', { name: 'Work in progress' });
    await user.tab();
    expect(within(dialog).getByRole('button', { name: 'Close' })).toHaveFocus();
    await user.tab();
    expect(within(dialog).getByRole('link', { name: /Generating a semantic model/ })).toHaveFocus();
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(opener).toHaveFocus();
  });

  it('says quietly that some work could not be listed', async () => {
    answer = { items: [generation()], unavailable: ['data_import_run'] };
    renderBar();
    fireEvent.click(await button());
    expect(await screen.findByText('Some work could not be listed right now.')).toBeInTheDocument();
    expect(screen.queryByText(/data_import_run/)).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('stays open when the last job ends, and hides the button once it is closed', async () => {
    answer = { items: [generation()], unavailable: [] };
    renderBar();
    const opener = await button();
    answer = { items: [generation({ status: 'completed', percent: 100, finishedAt: new Date().toISOString() })], unavailable: [] };
    // Opening it asks at once
    fireEvent.click(opener);
    expect(await screen.findByText('Nothing is running now.')).toBeInTheDocument();
    expect(screen.getByText('Semantic model generated · Upstream operations')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    noButton();
  });

  it('is a bottom sheet on a phone, where the button shows the number only', async () => {
    answer = { items: [generation()], unavailable: [] };
    renderBar(390);
    const opener = await button();
    expect(opener).toHaveTextContent(/^1$/);
    expect(opener).toHaveAccessibleName('1 running, show work in progress');
    fireEvent.click(opener);
    const dialog = await screen.findByRole('dialog', { name: 'Work in progress' });
    expect(dialog).toHaveClass('MuiDrawer-paperAnchorBottom');
    expect(within(dialog).getByRole('link', { name: /Generating a semantic model/ })).toHaveStyle({ minHeight: '44px' });
  });
});

describe('how often it asks', () => {
  const tick = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));

  it('every 60 s while nothing runs, every 5 s while something does', async () => {
    const get = vi.spyOn(api, 'get').mockImplementation(async () => {
      if (answer === 'fails') throw new Error('boom');
      return answer as never;
    });
    vi.useFakeTimers();
    try {
      renderBar();
      await tick(0);
      expect(get).toHaveBeenCalledTimes(1);
      await tick(MY_JOBS_IDLE_POLL_MS - 1);
      expect(get).toHaveBeenCalledTimes(1);
      answer = { items: [generation()], unavailable: [] };
      await tick(1);
      expect(get).toHaveBeenCalledTimes(2);
      expect(screen.getByRole('button', { name: /^1 running/ })).toBeInTheDocument();
      await tick(MY_JOBS_POLL_MS);
      expect(get).toHaveBeenCalledTimes(3);

      // Failed polls keep the count; only the open panel says that the connection is lost
      answer = 'fails';
      fireEvent.click(screen.getByRole('button', { name: /^1 running/ }));
      await tick(60_000);
      expect(screen.getByRole('button', { name: /^1 running/, hidden: true })).toBeInTheDocument();
      expect(within(screen.getByRole('dialog')).getByText('Connection lost.')).toBeInTheDocument();
    } finally {
      get.mockRestore();
    }
  });
});

describe('the words', () => {
  it('names the operation by its kind, else by its type, and never shows a key', () => {
    expect(runningTitle(job('ontology_deletion', 'Sales', { kind: 'delete' }))).toBe('Deleting an ontology');
    expect(runningTitle(job('something_new', 'Sales', { kind: 'constructor' }))).toBe('Working');
    expect(stepLine(job('something_new', 'Sales', { stepIndex: 1, steps: steps(1, 'running', 'warm_up', 'go') }))).toBe('Step 1 of 2 · Warm up');
    expect(stepLine(job('ontology_build', 'Sales', { kind: 'rebuild', stepIndex: 3, steps: steps(3, 'running', 'load_graph', 'embed_graph', 'seed_concepts') }))).toBe('Step 3 of 3 · Check business concepts');
    expect(stepLine(generation({ status: 'queued' }))).toBe('Waiting to start');
  });

  it('names a rebuild of usage, which has one step', () => {
    const rebuild = (over: Partial<JobProgressView> = {}) => job('usage_rebuild', 'Sales', { steps: steps(1, 'running', 'read_answers'), ...over });
    expect([runningTitle(rebuild()), stepLine(rebuild())]).toEqual(['Rebuilding usage', 'Reading the stored answers']);
    expect(outcomeOf(rebuild({ status: 'completed' })).text).toBe('Usage rebuilt');
    expect(outcomeOf(rebuild({ status: 'cancelled' })).text).toBe('Usage rebuild cancelled');
  });

  it('gives an indexing of values no percentage before its fields are counted', () => {
    const counting = job('value_refresh', 'Sales', { steps: steps(1, 'running', 'index_fields') });
    expect(jobPercent(counting)).toBeNull();
    expect(stepLine(counting)).toBe('Indexing values · counting the fields');
  });

  it.each([
    ['completed', false, 'Ontology built', 'success', null],
    ['partial', true, 'Build finished in part', 'warning', 'Try again'],
    ['failed', true, 'Build stopped', 'error', 'Try again'],
    ['failed', false, 'Build stopped', 'error', 'See why'],
    ['stopped', true, 'Build stopped', 'error', 'Continue'],
    ['cancelled', false, 'Build cancelled', 'neutral', null],
  ] as const)('a build that ended %s (can be retried: %s)', (status, canRetry, text, tone, action) => {
    expect(outcomeOf(built({ status, canRetry }))).toEqual({ text, tone, action });
  });

  it('"today" starts at midnight on the clock of the person', () => {
    const now = new Date(2026, 5, 10, 14, 0);
    const at = (...time: [number, number, number]) => new Date(2026, 5, ...time).toISOString();
    const early = built({ finishedAt: at(10, 0, 1) });
    const late = failedRun({ finishedAt: at(10, 13, 0) });
    const yesterday = built({ finishedAt: at(9, 23, 59) });
    expect(finishedToday([early, yesterday, generation(), late], now)).toEqual([late, early]);
  });
});

describe('"Finished today" in the display zone', () => {
  afterEach(() => setPreferredTimeZone(null));
  const ids = (now: string, zone: string, ...times: string[]) =>
    finishedToday(times.map((finishedAt) => built({ finishedAt })), new Date(now), zone).map((j) => j.progress.finishedAt);

  it.each([
    ['midnight of the zone', 'Asia/Kolkata', '2026-12-26T06:00:00Z', '2026-12-25T18:30:00Z', '2026-12-25T18:29:00Z'],
    ['a day with a clock change', 'America/New_York', '2026-11-02T04:30:00Z', '2026-11-01T04:00:00Z', '2026-11-01T03:59:00Z'],
  ])('starts at %s', (_name, zone, now, first, before) => {
    expect(ids(now, zone, before, first)).toEqual([first]);
  });

  it('shows the end time on the clock of the profile zone', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-26T06:00:00Z'));
    setPreferredTimeZone('Asia/Kolkata');
    answer = { items: [generation(), built({ finishedAt: '2026-12-25T18:40:00Z' })], unavailable: [] };
    renderBar();
    await userEvent.click(await button());
    const finished = await screen.findByRole('list', { name: 'Finished today' });
    expect(within(finished).getByRole('link', { name: /Ontology built · Sales/ })).toHaveTextContent('00:10');
  });
});
