import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, screen, within } from '@testing-library/react';
import { render } from '../../../utils/test-utils';
import { failedBuild, ontologyBuild, partialBuild } from '../../../helpers/ontologyBuild';
import { OntologyBuildCard } from '../../../../components/ontologies/build/OntologyBuildCard';
import { conceptGapsText, errorText, rebuildReport, retryStepNumber } from '../../../../components/ontologies/build/buildText';

const steps = () => within(screen.getByRole('list', { name: 'Steps of the build' })).getAllByRole('listitem');

describe('OntologyBuildCard', () => {
  beforeEach(() => {
    vi.useFakeTimers({ now: new Date('2026-12-23T10:01:20Z') });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  describe('running', () => {
    it('shows the step, the percentage, real counts and both bars', () => {
      render(<OntologyBuildCard build={ontologyBuild()} opensWhenDone />);

      expect(screen.getByRole('heading', { name: 'Building the ontology' })).toBeInTheDocument();
      expect(screen.getByText('27%')).toBeInTheDocument();
      expect(screen.getByRole('progressbar', { name: 'Progress of the build' })).toHaveAttribute('aria-valuenow', '27');
      expect(screen.getByRole('progressbar', { name: 'Make data searchable' })).toHaveAttribute('aria-valuenow', '61');
      expect(screen.getByText(/The graph, glossary and Data Agent open when all five steps are done/)).toBeInTheDocument();

      const [load, embed, seed] = steps();
      expect(load).toHaveTextContent('Done · 10,501 items');
      expect(load).toHaveTextContent('The data graph: tables and fields');
      expect(embed).toHaveAttribute('aria-current', 'step');
      expect(embed).toHaveTextContent('6,400 of 10,500');
      expect(embed).toHaveTextContent('So questions find the right table and field');
      expect(seed).toHaveTextContent('Waiting');
      expect(seed).not.toHaveTextContent('Drafts you can edit later');
      expect(steps()).toHaveLength(5);
    });

    it('counts the time from the start the API recorded, and ticks', () => {
      render(<OntologyBuildCard build={ontologyBuild({ startedAt: '2026-12-23T10:00:00Z' })} />);
      expect(screen.getByText(/Running for 1 min 20 s/)).toBeInTheDocument();
      act(() => vi.advanceTimersByTime(3_000));
      expect(screen.getByText(/Running for 1 min 23 s/)).toBeInTheDocument();
    });

    it('announces a step change only: neither the count nor the time is in the live region', () => {
      const { rerender } = render(<OntologyBuildCard build={ontologyBuild()} />);
      const live = screen.getByRole('status');
      const before = live.textContent;
      expect(before).toBe('Step 2 of 5: Make data searchable');

      rerender(<OntologyBuildCard build={ontologyBuild({ percent: 31, steps: { embed_graph: { done: 8_400 } } })} />);
      act(() => vi.advanceTimersByTime(2_000));
      expect(screen.getByRole('status')).toBe(live);
      expect(live.textContent).toBe(before);

      rerender(<OntologyBuildCard build={ontologyBuild({ percent: 35, stepIndex: 3, steps: { embed_graph: { state: 'done', done: 10_500 }, seed_concepts: { state: 'running' } } })} />);
      expect(screen.getByRole('status')).toBe(live);
      expect(live.textContent).toBe('Step 3 of 5: Create business concepts');
    });

    it('says "Working", without a bar of its own, for a step with no count yet', () => {
      render(<OntologyBuildCard build={ontologyBuild({ steps: { embed_graph: { done: 0, total: 0 } } })} />);
      expect(steps()[1]).toHaveTextContent('Working');
      expect(screen.getAllByRole('progressbar')).toHaveLength(1);
    });

    it('says why a step was skipped', () => {
      render(<OntologyBuildCard build={ontologyBuild({ stepIndex: 3, steps: { embed_graph: { state: 'skipped', errorCode: 'no_embedding_provider' }, seed_concepts: { state: 'running', done: 1, total: 4 } } })} />);
      expect(steps()[1]).toHaveTextContent('Skipped');
      expect(steps()[1]).toHaveTextContent('No embedding provider is set up');
      expect(within(steps()[1]).getByTestId('step-icon-skipped')).toBeInTheDocument();
    });

    it('words a rebuild as one, and does not promise pages that are already open', () => {
      render(<OntologyBuildCard build={ontologyBuild({ kind: 'rebuild' })} />);
      expect(screen.getByRole('heading', { name: 'Rebuilding from the semantic model' })).toBeInTheDocument();
      expect(steps()[2]).toHaveTextContent('Check business concepts');
      expect(screen.getByText(/Chats and preferences are kept\. Questions asked while it rebuilds may fail\./)).toBeInTheDocument();
      expect(screen.queryByText(/open when all five steps are done/)).not.toBeInTheDocument();
    });
  });

  it('partial: names what is missing, why, and what did not start', () => {
    render(<OntologyBuildCard build={partialBuild()} />);
    expect(screen.getByRole('heading', { name: 'Ready, but business concepts are not connected' })).toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent('The graph works and you can ask questions. Answers will not use your business terms until this step succeeds.');
    const all = steps();
    expect(all[3]).toHaveTextContent('Failed');
    expect(all[3]).toHaveTextContent('The graph database ran out of memory');
    expect(within(all[3]).getByTestId('step-icon-failed')).toBeInTheDocument();
    expect(all[4]).toHaveTextContent('Not started');
    expect(screen.queryByRole('progressbar')).not.toBeInTheDocument();
    expect(screen.queryByText(/%/)).not.toBeInTheDocument();
    expect(screen.queryByText(/You can leave this page/)).not.toBeInTheDocument();
  });

  it('partial: names both parts when steps 2 and 5 failed', () => {
    const failed = { state: 'failed', errorCode: 'embedding_failed' } as const;
    const done = { state: 'done' } as const;
    render(<OntologyBuildCard build={ontologyBuild({ status: 'partial', stepIndex: 5, steps: { embed_graph: failed, seed_concepts: done, project_concepts: done, embed_concepts: failed } })} />);
    expect(screen.getByRole('heading', { name: 'Ready, but data is not searchable and business concepts are not searchable' })).toBeInTheDocument();
  });

  it('failed: says at which step, why and how far it got', () => {
    render(<OntologyBuildCard build={failedBuild()} />);
    expect(screen.getByRole('heading', { name: 'The build stopped at step 1' })).toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent(/ran out of memory.*Your semantic model is unchanged\./);
    expect(steps()[0]).toHaveTextContent('Failed');
    expect(steps()[0]).toHaveTextContent('16,000 of 42,001');
  });

  it.each([partialBuild, failedBuild])('gives an unknown error code a general sentence, never the code', (build) => {
    const { container } = render(<OntologyBuildCard build={build('flux_capacitor_down')} />);
    expect(container).toHaveTextContent('This step did not finish');
    expect(container).not.toHaveTextContent('flux_capacitor_down');
    expect(errorText('constructor')).toBe(errorText(null));
  });

  // A failed step is retried; a skipped one runs again only in a rebuild.
  it.each([
    ...['graph_out_of_memory', 'graph_unavailable', 'embedding_failed', 'timeout', 'invalid_model', 'interrupted', 'internal'].map((code) => [code, /^[^.]+try again[^.]*\.$/] as const),
    ...['no_embedding_provider', 'no_datasets'].map((code) => [code, /^[^.]+rebuild[^.]*\.$/] as const),
  ])('has one sentence with a next action for %s', (code, sentence) => {
    expect(errorText(code)).not.toBe(errorText('unknown'));
    expect(errorText(code)).toMatch(sentence);
  });

  it('words a retry: the ontology is usable meanwhile, unless its graph is being loaded', () => {
    const build = ontologyBuild({ kind: 'retry' });
    const { rerender } = render(<OntologyBuildCard build={build} />);
    expect(screen.getByRole('heading', { name: 'Trying the build again' })).toBeInTheDocument();
    expect(screen.getByText(/You can use the ontology and ask questions meanwhile\./)).toBeInTheDocument();
    rerender(<OntologyBuildCard build={build} opensWhenDone />);
    expect(screen.queryByText(/meanwhile/)).not.toBeInTheDocument();
    expect(screen.getByText(/open when all five steps are done/)).toBeInTheDocument();
  });

  it('does not say that a retry creates concepts: it may only check them', () => {
    render(<OntologyBuildCard build={ontologyBuild({ kind: 'retry', stepIndex: 3, steps: { embed_graph: { state: 'done' }, seed_concepts: { state: 'done', done: 41 } } })} />);
    expect(steps()[2]).toHaveTextContent('Check business concepts');
    expect(steps()[2]).toHaveTextContent('Your concepts are kept; drafts are created if there are none');
    expect(screen.queryByText('Create business concepts')).not.toBeInTheDocument();
  });

  it('gives the step a retry starts from: the first that failed', () => {
    const failed = { state: 'failed', errorCode: 'embedding_failed' } as const;
    expect(retryStepNumber(partialBuild())).toBe(4);
    expect(retryStepNumber(ontologyBuild({ status: 'partial', stepIndex: 5, steps: { embed_graph: failed, embed_concepts: failed } }))).toBe(2);
    expect(retryStepNumber(ontologyBuild({ steps: { load_graph: failed } }))).toBeNull(); // running
    expect(retryStepNumber(ontologyBuild({ status: 'completed', steps: { embed_graph: { state: 'done' } } }))).toBeNull();
    expect(retryStepNumber(null)).toBeNull();
  });

  it.each([
    ['no report', null],
    ['an empty report', {}],
    ['nothing to act on', { verifiedQueries: { checked: 4, disabled: [] }, concepts: { checked: 9, gaps: [] } }],
    ['parts of another shape', { verifiedQueries: 3, concepts: { gaps: 'Order' } }],
  ])('has nothing to say about a rebuild with %s', (_name, report) => {
    expect(rebuildReport(ontologyBuild({ kind: 'rebuild', status: 'completed', report: report as never }))).toBeNull();
  });

  it('names the first concepts that lost their data', () => {
    expect(conceptGapsText(['Order'])).toBe('A business concept points to a table or field that the semantic model no longer has: Order.');
    expect(conceptGapsText(['Order', 'Invoice', 'Store'])).toMatch(/: Order, Invoice and Store\.$/);
    expect(conceptGapsText(['Order', 'Invoice', 'Store', 'Return', 'Region'])).toMatch(/: Order, Invoice, Store and 2 more\.$/);
  });

  it('places buttons and extra content given by the page', () => {
    render(
      <OntologyBuildCard build={partialBuild()} actions={<button>Retry</button>}>
        <p>Report</p>
      </OntologyBuildCard>,
    );
    expect(screen.getByRole('button', { name: 'Retry' })).toBeInTheDocument();
    expect(screen.getByText('Report')).toBeInTheDocument();
  });
});

describe('OntologyBuildCard at the daily AI budget (#998)', () => {
  const failedIcon = () => within(screen.getByRole('list', { name: 'Steps of the build' })).getByTestId('step-icon-failed');

  it('draws the failed step as a warning, not as an error like another failure', () => {
    const { unmount } = render(<OntologyBuildCard build={failedBuild('TOKEN_BUDGET_EXCEEDED')} />);
    expect(within(failedIcon()).getByTestId('WarningAmberIcon')).toBeInTheDocument();
    unmount();
    render(<OntologyBuildCard build={failedBuild()} />);
    expect(within(failedIcon()).getByTestId('ErrorOutlinedIcon')).toBeInTheDocument();
  });

  it.each([
    ['failed', failedBuild('TOKEN_BUDGET_EXCEEDED'), 'Your semantic model is unchanged.'],
    ['partial', partialBuild('TOKEN_BUDGET_EXCEEDED'), 'The graph works.'],
  ])('%s: says "Stopped", why, and what is kept', (_name, build, kept) => {
    render(<OntologyBuildCard build={build} />);
    const status = screen.getByRole('status');
    expect(status).toHaveTextContent(/^Stopped\. It stopped because you reached today's AI budget\. You can retry at 12:00 AM UTC\./);
    expect(status).toHaveTextContent(kept);
  });
});
