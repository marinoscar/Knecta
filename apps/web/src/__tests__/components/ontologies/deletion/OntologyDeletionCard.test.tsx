import { afterEach, describe, expect, it, vi } from 'vitest';
import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { OntologyDeletionCard } from '../../../../components/ontologies/deletion/OntologyDeletionCard';
import { ontologyDeletion, stoppedDeletion } from '../../../helpers/ontologyDeletion';
import { render } from '../../../utils/test-utils';
import { mockViewportWidth } from '../../../utils/viewport';

describe('OntologyDeletionCard', () => {
  let restore: () => void = () => undefined;
  afterEach(() => restore());
  const show = (props: Partial<Parameters<typeof OntologyDeletionCard>[0]> = {}) =>
    render(<OntologyDeletionCard deletion={ontologyDeletion()} canDelete continuing={false} onContinue={() => undefined} {...props} />);

  it('shows the step, the percentage and every step with its state', () => {
    show();
    expect(screen.getByRole('heading', { name: 'Deleting this ontology' })).toBeInTheDocument();
    expect(screen.getByText('45%')).toBeInTheDocument();
    expect(screen.getByRole('progressbar', { name: 'Progress of the deletion' })).toHaveAttribute('aria-valuenow', '45');
    const steps = within(screen.getByRole('list', { name: 'Steps of the deletion' })).getAllByRole('listitem');
    expect(steps).toHaveLength(5);
    expect(steps[0]).toHaveTextContent('Take it out of useDone');
    expect(steps[1]).toHaveTextContent('8,412 of 14,380');
    expect(steps[1]).toHaveAttribute('aria-current', 'step');
    expect(steps[4]).toHaveTextContent('Delete what is leftWaitingVerified queries, values kept for search and check-up history');
    expect(screen.getByText(/It cannot be stopped or undone/)).toBeInTheDocument();
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
  });

  it('reads out the step, not the counts', () => {
    show();
    expect(screen.getByRole('status')).toHaveTextContent('Step 2 of 5: Delete the data graph');
    expect(screen.getByRole('status')).not.toHaveTextContent('8,412');
  });

  it('is shorter on a phone', () => {
    restore = mockViewportWidth(390);
    show();
    expect(screen.queryByText('Tables, fields, relationships and metrics')).not.toBeInTheDocument();
    expect(screen.getByText('8,412 of 14,380')).toBeInTheDocument();
  });

  it('stopped: why, how far it got, and "Continue deleting"', async () => {
    const onContinue = vi.fn();
    show({ deletion: stoppedDeletion(), onContinue });
    expect(screen.getByRole('heading', { name: 'The deletion stopped before the end' })).toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent('The graph database did not answer after 3 tries.');
    expect(screen.getByText('Stopped at 8,412 of 14,380')).toBeInTheDocument();
    expect(document.body).not.toHaveTextContent('graph_unavailable');
    expect(screen.getByRole('link', { name: 'Back to Ontologies' })).toHaveAttribute('href', '/ontologies');
    await userEvent.click(screen.getByRole('button', { name: 'Continue deleting' }));
    expect(onContinue).toHaveBeenCalledTimes(1);
  });

  it('stopped, without ontologies:delete: the reason and whom to ask, but no button', () => {
    show({ deletion: stoppedDeletion(), canDelete: false });
    expect(screen.getByRole('status')).toHaveTextContent('The graph database did not answer');
    expect(screen.getByText(/Ask someone who can delete ontologies to continue it/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /continue/i })).not.toBeInTheDocument();
  });
});
