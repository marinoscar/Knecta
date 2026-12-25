/**
 * #816: the live view of a generation run when its stream drops, ends early,
 * stays silent or is refused. The polled run decides how the run ended.
 */
import { StrictMode } from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { server } from '../../mocks/server';
import { render } from '../../utils/test-utils';
import { AgentLog } from '../../../components/semantic-models/AgentLog';
import { userWith } from './wizard/fixtures';

const RUN = {
  id: 'r1',
  name: 'Ventas',
  status: 'executing',
  semanticModelId: null as string | null,
  createdAt: '2026-01-01T00:00:00Z',
  startedAt: '2026-01-01T00:00:00Z',
  progress: { currentStep: 'describe_datasets', currentStepLabel: 'Describing Datasets', percentComplete: 40 } as object | null,
};
const DONE = { status: 'completed', semanticModelId: 'm1', completedAt: '2026-01-01T00:01:00Z' };
const STEP = { type: 'step_start', step: 'profile_tables', label: 'Profiling Tables' };

let run: typeof RUN & Record<string, unknown>;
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
  Element.prototype.scrollIntoView = vi.fn();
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
  const onFinished = vi.fn();
  const onRetry = vi.fn();
  const view = render(
    <StrictMode>
      <AgentLog runId="r1" onFinished={onFinished} onRetry={onRetry} onViewModel={vi.fn()} />
    </StrictMode>,
    { wrapperOptions: { user: userWith() } },
  );
  return { ...view, onFinished, onRetry };
}

const noRetry = () => expect(screen.queryByRole('button', { name: /^(Retry|Start again)$/ })).not.toBeInTheDocument();

describe('a stream that drops', () => {
  it('rejects mid-read: no error, the run is polled and its completion shown, once', async () => {
    onStream = streaming([STEP], 'break');
    const { onFinished } = follow();

    expect(await screen.findByText('Describing Datasets')).toBeInTheDocument();
    expect(screen.getByText('40%')).toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    noRetry();

    run = { ...run, ...DONE };
    await advance(3100);
    expect(await screen.findByText(/generated successfully in 60s/)).toBeInTheDocument();
    await advance(20_000);
    expect(onFinished.mock.calls).toEqual([['completed']]);
    expect(posts).toBe(1);
  });

  it('ends cleanly with no final event: polls until the run ends', async () => {
    onStream = streaming([STEP], 'close');
    const { onFinished } = follow();

    expect(await screen.findByText('Describing Datasets')).toBeInTheDocument();
    const before = gets;
    run = { ...run, progress: { currentStep: 'propose_metrics', currentStepLabel: 'Proposing Metrics', percentComplete: 80 } };
    await advance(3100);
    expect(gets).toBe(before + 1);
    expect(screen.getByText('Proposing Metrics')).toBeInTheDocument();
    expect(screen.getByText('80%')).toBeInTheDocument();

    run = { ...run, ...DONE };
    await advance(3100);
    expect(await screen.findByText(/generated successfully/)).toBeInTheDocument();
    expect(onFinished.mock.calls).toEqual([['completed']]);
    expect(posts).toBe(1);
  });

  it('opened while a step runs: shows that step at once, and each step once (#821)', async () => {
    onStream = streaming([{ type: 'run_progress', status: 'executing', progress: RUN.progress }, { type: 'step_start', step: 'describe_datasets', label: 'Describing Datasets' }]);
    follow();
    expect(await screen.findByText('Describing Datasets')).toBeInTheDocument();
    expect(screen.getByText('40%')).toBeInTheDocument();
    expect(gets).toBe(0);

    await act(async () => {
      controller.enqueue(encode({ type: 'step_start', step: 'propose_metrics', label: 'Proposing Metrics' }));
      // The stored progress can be a step behind
      controller.enqueue(encode({ type: 'run_progress', status: 'executing', progress: RUN.progress }));
    });
    expect(await screen.findByText('Proposing Metrics')).toBeInTheDocument();
    expect(screen.getAllByText('Describing Datasets')).toHaveLength(1);
  });

  it('stays silent: the run is still read every 15 seconds', async () => {
    onStream = streaming([STEP]);
    const { onFinished } = follow();
    expect(await screen.findByText('Profiling Tables')).toBeInTheDocument();

    run = { ...run, ...DONE };
    await advance(13_000);
    expect(gets).toBe(0);
    await advance(2500);
    expect(await screen.findByText(/generated successfully/)).toBeInTheDocument();
    expect(gets).toBe(1);
    expect(onFinished.mock.calls).toEqual([['completed']]);
  });

  it('says the connection is lost after three failed polls, and recovers', async () => {
    onStream = streaming([STEP], 'break');
    getStatus = 500;
    const { onFinished } = follow();
    await waitFor(() => expect(gets).toBe(1));

    // Polls at 3 s, then 6 s and 12 s after that: the wait doubles
    await advance(9500);
    expect(gets).toBe(3);
    expect(screen.queryByText('Connection lost.')).not.toBeInTheDocument();
    await advance(12_000);
    expect(screen.getByRole('status')).toHaveTextContent('Connection lost. This does not stop the run.');
    expect(screen.queryByRole('alert', { name: /error/i })).not.toBeInTheDocument();
    expect(document.querySelector('.MuiAlert-colorError, .MuiAlert-standardError')).toBeNull();
    noRetry();

    getStatus = 200;
    await advance(15_500);
    await waitFor(() => expect(screen.queryByText('Connection lost.')).not.toBeInTheDocument());
    run = { ...run, ...DONE };
    await advance(3100);
    expect(await screen.findByText(/generated successfully/)).toBeInTheDocument();
    expect(onFinished.mock.calls).toEqual([['completed']]);
  });

  it('is told by its own last event: told once, and nothing is polled after', async () => {
    onStream = streaming([STEP, { type: 'run_complete', semanticModelId: 'm1' }], 'close');
    const { onFinished } = follow();
    expect(await screen.findByText(/generated successfully/)).toBeInTheDocument();
    await advance(20_000);
    expect(gets).toBe(0);
    expect(onFinished.mock.calls).toEqual([['completed']]);
  });
});

describe('a stream the API refuses', () => {
  it('polls, with no error and no second request', async () => {
    const { onFinished } = follow();
    expect(await screen.findByText('Describing Datasets')).toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    noRetry();

    run = { ...run, ...DONE };
    await advance(3100);
    expect(await screen.findByText(/generated successfully/)).toBeInTheDocument();
    expect(onFinished.mock.calls).toEqual([['completed']]);
    expect(posts).toBe(1);
  });

  it('a run that still waits is followed, and Retry is offered only once the API says it failed (#821)', async () => {
    run = { ...run, status: 'pending', progress: null };
    onStream = () => HttpResponse.error() as Response;
    follow();
    await advance(9500);
    expect(gets).toBeGreaterThan(2);
    expect(posts).toBe(1);
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    noRetry();

    run = { ...run, status: 'failed', errorMessage: 'raw', report: { outcome: 'interrupted' } };
    await advance(3300);
    expect(await screen.findByText(/Knecta restarted while/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Retry' })).toBeInTheDocument();
  });

  it('a run that is gone (404) is said so, with no Retry, and is not read again', async () => {
    onStream = answer(404, 'NOT_FOUND');
    getStatus = 404;
    const { onFinished } = follow();
    expect(await screen.findByText('This run was deleted while it was open here.')).toBeInTheDocument();
    noRetry();
    const read = gets;
    await advance(20_000);
    expect(gets).toBe(read);
    expect(posts).toBe(1);
    expect(onFinished.mock.calls).toEqual([['error']]);
  });
});

describe('leaving and cancelling', () => {
  it('closing the view is not a drop: the run is neither read nor started again', async () => {
    onStream = streaming([STEP]);
    const { unmount, onFinished } = follow();
    expect(await screen.findByText('Profiling Tables')).toBeInTheDocument();
    unmount();
    await advance(60_000);
    expect(gets).toBe(0);
    expect(posts).toBe(1);
    expect(onFinished).not.toHaveBeenCalled();
  });

  it('a cancelled run ends once, though the stream and the polls say so too', async () => {
    onStream = streaming([STEP]);
    server.use(
      http.post('*/api/semantic-models/runs/r1/cancel', () => {
        run = { ...run, status: 'cancelled' };
        return HttpResponse.json({ data: run });
      }),
    );
    const { onFinished } = follow();
    fireEvent.click(await screen.findByRole('button', { name: 'Cancel run' }));
    fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Cancel run' }));

    expect(await screen.findByText('The run was cancelled. The model was not changed.')).toBeInTheDocument();
    await act(async () => controller.enqueue(encode({ type: 'run_cancelled' })));
    await advance(20_000);
    expect(onFinished.mock.calls).toEqual([['cancelled']]);
    expect(screen.getByRole('button', { name: 'Start again' })).toBeInTheDocument();
  });
});
