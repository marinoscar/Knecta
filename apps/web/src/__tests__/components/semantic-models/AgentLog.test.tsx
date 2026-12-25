/** #822: the "Activity" section under the card of a run: collapsed, fed by the stream, silent without it. */
import { StrictMode } from 'react';
import { describe, it, expect, vi, beforeEach, afterEach, type MockInstance } from 'vitest';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { server } from '../../mocks/server';
import { render } from '../../utils/test-utils';
import { AgentLog } from '../../../components/semantic-models/AgentLog';

type Event = Record<string, unknown>;
const STEP = { type: 'step_start', step: 'describe_datasets', label: 'Describing Datasets' };
const table = (tableName: string, over: Event = {}): Event => ({ type: 'progress', tableName, phase: 'discover', ...over });

let posts: number;
let cancel: MockInstance;
let controller: ReadableStreamDefaultController<Uint8Array>;
const send = (event: Event) => controller.enqueue(new TextEncoder().encode(`data: ${JSON.stringify(event)}\n\n`));

/** A stream that sends `events` and stays open unless `close`. */
function serveStream(events: Event[], close = false) {
  server.use(
    http.post('*/api/semantic-models/runs/r1/stream', () => {
      posts += 1;
      return new HttpResponse(
        new ReadableStream<Uint8Array>({
          start(c) {
            controller = c;
            events.forEach(send);
            if (close) c.close();
          },
        }),
      );
    }),
  );
}

beforeEach(() => {
  posts = 0;
  cancel = vi.spyOn(ReadableStreamDefaultReader.prototype, 'cancel');
});
afterEach(() => {
  cancel.mockRestore();
  vi.useRealTimers();
});

const show = (props: Partial<Parameters<typeof AgentLog>[0]> = {}) => render(<StrictMode><AgentLog runId="r1" live {...props} /></StrictMode>);
const open = async () => fireEvent.click(await screen.findByRole('button', { name: 'Activity' }));
const line = (name: string) => screen.getByText(name).closest('.MuiTypography-root')!.parentElement!;

describe('the Activity section', () => {
  it('is collapsed, at 44 px, and opens to the steps and the text of the AI model', async () => {
    serveStream([STEP, { type: 'text', content: 'Found **5 tables**' }, { type: 'step_end', step: 'describe_datasets' }, { type: 'step_start', step: 'check', label: 'Checking Metrics' }, { type: 'text', content: 'Trying revenue' }]);
    show();
    const toggle = await screen.findByRole('button', { name: 'Activity' });
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    expect(toggle).toHaveStyle({ minHeight: '44px' });
    expect(screen.queryByText('Describing Datasets')).not.toBeInTheDocument();
    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute('aria-expanded', 'true');
    expect(await screen.findByText('Trying revenue')).toBeInTheDocument();
    expect(screen.getByText('5 tables').tagName).toBe('STRONG');
    expect(within(line('Describing Datasets')).getByTestId('CheckCircleIcon')).toBeInTheDocument();
    expect(within(line('Checking Metrics')).getByRole('progressbar')).toBeInTheDocument();
    expect(posts).toBe(1);
  });

  it('has one line per table, with its state and why it failed', async () => {
    serveStream([
      STEP,
      table('public.orders'), table('public.orders', { phase: 'generate' }), { type: 'table_complete', tableName: 'public.orders' },
      table('public.returns'), { type: 'table_error', tableName: 'public.returns', error: 'No answer in time' },
      table('public.customers'),
      table('public.products', { phase: 'generate' }),
      // Counts and tokens are the card's
      { type: 'table_profiled', tableName: 'public.orders', profiledTables: 1, totalTables: 4 }, { type: 'token_update', tokensUsed: { prompt: 1, completion: 2, total: 3 } }, { type: 'run_progress', status: 'executing', progress: {} },
    ]);
    show();
    await open();
    expect(await screen.findByText('Failed: No answer in time')).toBeInTheDocument();
    expect(screen.getAllByText('public.orders')).toHaveLength(1);
    expect(line('public.orders')).toHaveTextContent('Complete');
    expect(line('public.customers')).toHaveTextContent('Discovering...');
    expect(line('public.products')).toHaveTextContent('Generating...');
    expect(screen.queryByText(/%|Overall Progress|in · /)).not.toBeInTheDocument();
  });

  it('shows what happens in a step that began before the stream opened', async () => {
    serveStream([{ type: 'text', content: 'In the middle' }]);
    show();
    await open();
    expect(await screen.findByText('In the middle')).toBeInTheDocument();
  });

  it('names that step from the progress of the run, and keeps what happened in it', async () => {
    const steps = [{ key: 'profile_tables', state: 'done' }, { key: 'describe_datasets', state: 'running' }];
    serveStream([{ type: 'run_start' }, { type: 'run_progress', status: 'executing', progress: { steps } }, table('public.orders'), STEP, { type: 'run_progress', status: 'executing', progress: { steps } }]);
    show();
    await open();
    expect(await screen.findByText('Describing Datasets')).toBeInTheDocument();
    expect(screen.getAllByText('Describe tables and fields')).toHaveLength(1);
    expect(line('public.orders')).toHaveTextContent('Discovering...');
  });

  it('skips a line it cannot read and keeps the others', async () => {
    serveStream([STEP]);
    show();
    await open();
    await act(async () => {
      controller.enqueue(new TextEncoder().encode('data: {not json\n\n: ping\n\n'));
      send({ type: 'text', content: 'After it' });
    });
    expect(await screen.findByText('After it')).toBeInTheDocument();
  });

  it('is not there while the stream has nothing to say, or is refused; only the polls go on', async () => {
    server.use(http.post('*/api/semantic-models/runs/r1/stream', () => HttpResponse.json({ code: 'FORBIDDEN', message: 'refused' }, { status: 403 })));
    const onStreamEnded = vi.fn();
    show({ onStreamEnded });
    await waitFor(() => expect(onStreamEnded).toHaveBeenCalledTimes(1));
    expect(document.body).not.toHaveTextContent(/Activity|refused/);
  });

  it('asks for a read of the run at its last event, once, and reads no further', async () => {
    serveStream([STEP]);
    const onStreamEnded = vi.fn();
    show({ onStreamEnded });
    await open();
    expect(onStreamEnded).not.toHaveBeenCalled();
    await act(async () => send({ type: 'run_complete', semanticModelId: 'm1' }));
    await waitFor(() => expect(onStreamEnded).toHaveBeenCalledTimes(1));
    expect(cancel).toHaveBeenCalled();
    // Its last step was not told to be done: neither turning nor done
    expect(within(line('Describing Datasets')).getByTestId('RemoveCircleOutlineIcon')).toBeInTheDocument();
  });

  it('does not ask when the run is over', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    serveStream([STEP]);
    show({ live: false });
    await act(() => vi.advanceTimersByTimeAsync(1000));
    expect(posts).toBe(0);
  });

  it('closes the stream when the view is left, and says nothing of it', async () => {
    serveStream([STEP]);
    const onStreamEnded = vi.fn();
    const { unmount } = show({ onStreamEnded });
    await screen.findByRole('button', { name: 'Activity' });
    expect(cancel).not.toHaveBeenCalled();
    unmount();
    await waitFor(() => expect(cancel).toHaveBeenCalled());
    expect(onStreamEnded).not.toHaveBeenCalled();
  });
});
