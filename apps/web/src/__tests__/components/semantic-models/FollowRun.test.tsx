/**
 * #816, #822: the view of a generation run when its stream drops, ends early,
 * stays silent or is refused. Only the polled run decides how far it is and
 * how it ended.
 */
import { StrictMode } from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { server } from '../../mocks/server';
import { render } from '../../utils/test-utils';
import { RunProgressView } from '../../../components/semantic-models/runs/RunProgressView';
import { liveRun, progressAt, stoppedRun } from '../../../components/semantic-models/runs/__tests__/fixtures';
import type { RunWithReport } from '../../../services/semanticModelRuns';
import { userWith } from './wizard/fixtures';

const RUN = liveRun({ percent: 40 }, { id: 'r1', name: 'Ventas', startedAt: '2026-01-01T00:00:00Z' });
const DONE: Partial<RunWithReport> = {
  status: 'completed',
  semanticModelId: 'm1',
  completedAt: '2026-01-01T00:01:00Z',
  progress: progressAt({ status: 'completed', percent: 100, at: 'done', canCancel: false }),
};
const STEP = { type: 'step_start', step: 'profile_tables', label: 'Profiling Tables' };

let run: RunWithReport;
let gets: number;
let posts: number;
/** What `GET …/runs/r1` answers instead of the run. */
let getStatus: number;
let onStream: () => Response;
let controller: ReadableStreamDefaultController<Uint8Array>;

const encode = (event: object) => new TextEncoder().encode(`data: ${JSON.stringify(event)}\n\n`);
/** A stream that sends `events` and then stays open, unless `after` says what happens next. */
const streaming = (events: object[], after?: 'close' | 'break') => () => {
  let pulled = false;
  return new Response(
    new ReadableStream<Uint8Array>({
      start(c) {
        controller = c;
        events.forEach((e) => c.enqueue(encode(e)));
        if (after === 'close') c.close();
      },
      pull(c) {
        if (after !== 'break') return;
        // The second pull, so the events above arrive first
        if (pulled) c.error(new TypeError('network'));
        pulled = true;
      },
    }),
  );
};
const answer = (status: number, code: string) => () => HttpResponse.json({ code, message: `refused with ${code}` }, { status }) as Response;
const refused = answer(403, 'FORBIDDEN');
const advance = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));

beforeEach(() => {
  run = { ...RUN };
  gets = posts = 0;
  getStatus = 200;
  onStream = refused;
  vi.useFakeTimers({ shouldAdvanceTime: true });
  server.use(
    http.get('*/api/semantic-models/runs/r1', () => {
      gets += 1;
      return getStatus === 200 ? HttpResponse.json({ data: run }) : HttpResponse.json({ message: 'no' }, { status: getStatus });
    }),
    http.post('*/api/semantic-models/runs/r1/stream', () => {
      posts += 1;
      return onStream();
    }),
  );
});
afterEach(() => vi.useRealTimers());

function follow() {
  const onEnded = vi.fn();
  const onRetry = vi.fn();
  const view = render(
    <StrictMode>
      <RunProgressView runId="r1" onEnded={onEnded} onStartAgain={onRetry} />
    </StrictMode>,
    { wrapperOptions: { user: userWith() } },
  );
  return { ...view, outcomes: () => onEnded.mock.calls.map(([end]) => end.outcome) };
}

const noRetry = () => expect(screen.queryByRole('button', { name: 'Start again' })).not.toBeInTheDocument();

describe('a stream that drops', () => {
  it('rejects mid-read: no error, the run is polled and its completion shown, once', async () => {
    onStream = streaming([STEP], 'break');
    const { outcomes } = follow();

    expect(await screen.findByText('46 of 120, 2 failed')).toBeInTheDocument();
    expect(screen.getByText('40%')).toBeInTheDocument();
    noRetry();

    run = { ...run, ...DONE };
    await advance(3100);
    expect(await screen.findByText('The model is ready')).toBeInTheDocument();
    await advance(20_000);
    expect(outcomes()).toEqual(['completed']);
    expect(posts).toBe(1);
  });

  it('ends cleanly with no final event: polls until the run ends', async () => {
    onStream = streaming([STEP], 'close');
    const { outcomes } = follow();

    expect(await screen.findByText('46 of 120, 2 failed')).toBeInTheDocument();
    // The end of the stream asks for a read
    await advance(500);
    const before = gets;
    run = { ...run, progress: progressAt({ at: 'check_metrics', percent: 80 }) };
    await advance(3100);
    expect(gets).toBe(before + 1);
    expect(screen.getByRole('status')).toHaveTextContent('Step 5 of 6: Propose and check metrics');
    expect(screen.getByText('80%')).toBeInTheDocument();

    run = { ...run, ...DONE };
    await advance(3100);
    expect(await screen.findByText('The model is ready')).toBeInTheDocument();
    expect(outcomes()).toEqual(['completed']);
    expect(posts).toBe(1);
  });

  it('opened in the middle of a step: the card shows that step at once, and the log names it once (#821)', async () => {
    onStream = streaming([{ type: 'run_start' }, { type: 'run_progress', status: 'executing', progress: RUN.progress }]);
    follow();
    expect(await screen.findByText('46 of 120, 2 failed')).toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent('Step 2 of 6: Describe tables and fields');
    // Before the first poll was due
    expect(gets).toBeLessThanOrEqual(2);

    fireEvent.click(await screen.findByRole('button', { name: 'Activity' }));
    const activity = within(screen.getByRole('region', { name: 'Activity' }));
    expect(activity.getByText('Describe tables and fields')).toBeInTheDocument();
    await act(async () => {
      controller.enqueue(encode({ type: 'step_start', step: 'propose_metrics', label: 'Proposing Metrics' }));
      // The stored progress can be a step behind
      controller.enqueue(encode({ type: 'run_progress', status: 'executing', progress: RUN.progress }));
    });
    expect(await activity.findByText('Proposing Metrics')).toBeInTheDocument();
    expect(activity.queryByText('Describe tables and fields')).not.toBeInTheDocument();
    expect(posts).toBe(1);
  });

  it('stays silent: the run is polled all the same', async () => {
    onStream = streaming([STEP]);
    const { outcomes } = follow();
    expect(await screen.findByText('46 of 120, 2 failed')).toBeInTheDocument();
    // Nothing of the log until it is asked for
    expect(screen.queryByText('Profiling Tables')).not.toBeInTheDocument();
    expect(await screen.findByRole('button', { name: 'Activity' })).toBeInTheDocument();

    run = { ...run, ...DONE };
    await advance(3100);
    expect(await screen.findByText('The model is ready')).toBeInTheDocument();
    expect(outcomes()).toEqual(['completed']);
  });

  it('says the connection is lost after three failed polls, keeps the card, and recovers', async () => {
    onStream = streaming([STEP], 'break');
    const { outcomes } = follow();
    expect(await screen.findByText('46 of 120, 2 failed')).toBeInTheDocument();
    await advance(200);

    getStatus = 500;
    await advance(9500);
    expect(screen.queryByText('Connection lost.')).not.toBeInTheDocument();
    await advance(13_000);
    const notice = screen.getByText('Connection lost.').closest('[role="status"]')!;
    expect(notice).toHaveTextContent('This does not stop the run.');
    const card = screen.getByRole('region', { name: 'Generation run' });
    expect(card).toContainElement(notice as HTMLElement);
    expect(card).toHaveTextContent(/Step 2 of 6.* · last update at \d\d:\d\d:\d\d/);
    expect(card).toHaveTextContent('46 of 120, 2 failed');
    noRetry();

    getStatus = 200;
    await advance(15_500);
    await waitFor(() => expect(screen.queryByText('Connection lost.')).not.toBeInTheDocument());
    run = { ...run, ...DONE };
    await advance(3100);
    expect(await screen.findByText('The model is ready')).toBeInTheDocument();
    expect(outcomes()).toEqual(['completed']);
  });

  it('ends sooner by its own last event: the run is read at once, told once, and nothing is polled after', async () => {
    onStream = streaming([STEP]);
    const { outcomes } = follow();
    await screen.findByRole('button', { name: 'Activity' });
    run = { ...run, ...DONE };
    await act(async () => controller.enqueue(encode({ type: 'run_complete', semanticModelId: 'm1' })));
    expect(await screen.findByText('The model is ready')).toBeInTheDocument();
    const read = gets;
    await advance(20_000);
    expect(gets).toBe(read);
    expect(outcomes()).toEqual(['completed']);
  });

  it('that says a run ended which the API does not is not believed', async () => {
    onStream = streaming([STEP, { type: 'run_error', message: 'broken' }], 'close');
    const { outcomes } = follow();
    expect(await screen.findByText('46 of 120, 2 failed')).toBeInTheDocument();
    await advance(500);
    expect(document.body).not.toHaveTextContent('broken');
    expect(outcomes()).toEqual([]);
  });
});

describe('a stream the API refuses', () => {
  it('polls, with no error and no second request', async () => {
    const { outcomes } = follow();
    expect(await screen.findByText('46 of 120, 2 failed')).toBeInTheDocument();
    expect(document.body).not.toHaveTextContent('refused with');
    noRetry();

    run = { ...run, ...DONE };
    await advance(3100);
    expect(await screen.findByText('The model is ready')).toBeInTheDocument();
    expect(outcomes()).toEqual(['completed']);
    expect(posts).toBe(1);
  });

  it('offers Start again only once the API says the run failed', async () => {
    onStream = () => HttpResponse.error() as Response;
    const { outcomes } = follow();
    expect(await screen.findByText('46 of 120, 2 failed')).toBeInTheDocument();
    noRetry();
    run = stoppedRun('failed', { errorCode: 'interrupted', steps: { describe_datasets: { state: 'failed', done: 46, total: 120, errorCode: 'interrupted' } } }, { id: 'r1' });
    await advance(3300);
    expect(await screen.findByText(/^Knecta restarted while the run worked: start again\. No model was saved\./)).toBeInTheDocument();
    expect(screen.getByText('The run stopped at step 2')).toBeInTheDocument();
    expect(screen.getByText('Stopped at 46 of 120, 2 failed')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Start again' })).toBeInTheDocument();
    expect(screen.queryByText(/You can leave this page/)).not.toBeInTheDocument();
    expect(outcomes()).toEqual(['failed']);
  });

  it('a run that is gone (404) is said so, with no Start again, and is neither read again nor streamed', async () => {
    onStream = answer(404, 'NOT_FOUND');
    getStatus = 404;
    const { outcomes } = follow();
    expect(await screen.findByText('This run was deleted while it was open here.')).toBeInTheDocument();
    noRetry();
    const read = gets;
    await advance(20_000);
    expect(gets).toBe(read);
    expect(posts).toBe(0);
    expect(outcomes()).toEqual(['gone']);
  });
});

describe('leaving and cancelling', () => {
  it('closing the view is not a drop: the run is neither read nor started again', async () => {
    onStream = streaming([STEP]);
    const { unmount, outcomes } = follow();
    await screen.findByRole('button', { name: 'Activity' });
    unmount();
    const read = gets;
    await advance(60_000);
    expect(gets).toBe(read);
    expect(posts).toBe(1);
    expect(outcomes()).toEqual([]);
  });

  it('a cancelled run ends once, and nothing is read after', async () => {
    onStream = streaming([STEP]);
    server.use(
      http.post('*/api/semantic-models/runs/r1/cancel', () => {
        run = stoppedRun('cancelled', {}, { id: 'r1' });
        return HttpResponse.json({ data: run }, { status: 202 });
      }),
    );
    const { outcomes } = follow();
    fireEvent.click(await screen.findByRole('button', { name: 'Stop the run' }));
    fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Stop the run' }));

    expect(await screen.findByText('The run was cancelled')).toBeInTheDocument();
        await advance(20_000);
    expect(outcomes()).toEqual(['cancelled']);
    expect(screen.getByRole('button', { name: 'Start again' })).toBeInTheDocument();
  });
});
