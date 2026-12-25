import { afterEach, describe, expect, it, vi } from 'vitest';
import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { SemanticModelDeletionCard } from '../../../../components/semantic-models/deletion/SemanticModelDeletionCard';
import { modelDeletionErrorText, modelDeletionStartedText, modelJobStatus, modelsDeletedText } from '../../../../components/semantic-models/deletion/deletionText';
import { modelDeletion, stoppedModelDeletion } from '../../../helpers/modelDeletion';
import { render } from '../../../utils/test-utils';
import { mockViewportWidth } from '../../../utils/viewport';

describe('SemanticModelDeletionCard', () => {
  let restore: () => void = () => undefined;
  afterEach(() => restore());
  const show = (props: Partial<Parameters<typeof SemanticModelDeletionCard>[0]> = {}) =>
    render(<SemanticModelDeletionCard deletion={modelDeletion()} canDelete continuing={false} onContinue={() => undefined} {...props} />);

  it('shows the step, the percentage and every step with its state', () => {
    show();
    expect(screen.getByRole('heading', { name: 'Deleting this semantic model' })).toBeInTheDocument();
    expect(screen.getByRole('progressbar', { name: 'Progress of the deletion' })).toHaveAttribute('aria-valuenow', '58');
    expect(screen.getByRole('status')).toHaveTextContent('Step 2 of 4: Delete the review history');
    const steps = within(screen.getByRole('list', { name: 'Steps of the deletion' })).getAllByRole('listitem');
    expect(steps).toHaveLength(4);
    expect(steps[0]).toHaveTextContent('Take it out of useDone');
    expect(steps[1]).toHaveTextContent('1,310 of 2,264');
    expect(steps[2]).toHaveTextContent('Delete runs and AI tracesWaitingGeneration runs, suggestions and drafts');
    expect(steps[3]).toHaveTextContent('Delete the modelWaiting');
    expect(screen.getByText(/It cannot be stopped or undone/)).toBeInTheDocument();
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
  });

  it('is shorter on a phone', () => {
    restore = mockViewportWidth(390);
    show();
    expect(screen.queryByText('Generation runs, suggestions and drafts')).not.toBeInTheDocument();
    expect(screen.getByText('1,310 of 2,264')).toBeInTheDocument();
  });

  it('stopped: why, how far it got, and "Continue deleting"', async () => {
    const onContinue = vi.fn();
    show({ deletion: stoppedModelDeletion(), onContinue });
    expect(screen.getByRole('heading', { name: 'The deletion stopped before the end' })).toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent('The database did not answer as expected after 3 tries.');
    expect(screen.getByText('Stopped at 1,310 of 2,264')).toBeInTheDocument();
    expect(document.body).not.toHaveTextContent('database_error');
    expect(screen.getByRole('link', { name: 'Back to Semantic models' })).toHaveAttribute('href', '/semantic-models');
    await userEvent.click(screen.getByRole('button', { name: 'Continue deleting' }));
    expect(onContinue).toHaveBeenCalledTimes(1);
  });

  it('stopped, without semantic_models:delete: whom to ask, but no button', () => {
    show({ deletion: stoppedModelDeletion(), canDelete: false });
    expect(screen.getByText(/Ask someone who can delete semantic models to continue it/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /continue/i })).not.toBeInTheDocument();
  });
});

describe('deletionText', () => {
  it('never shows an unknown code', () => {
    expect(modelDeletionErrorText('something_new')).toBe(modelDeletionErrorText('internal'));
    expect(modelDeletionErrorText(null)).toMatch(/^Something went wrong/);
  });

  it('names who started it, when it is known', () => {
    expect(modelDeletionStartedText(modelDeletion())).toMatch(/^Started by María López at /);
    expect(modelDeletionStartedText(modelDeletion({ startedBy: null }))).toMatch(/^Started at /);
  });

  it('gives a model that is not being deleted only its chip', () => {
    expect(modelJobStatus({ name: 'Ventas', status: 'ready', deletion: null })).toEqual({ status: 'ready' });
    expect(modelJobStatus({ name: 'Ventas', status: 'deleting' })).toEqual({ status: 'deleting' });
  });

  it('says the end of one or several', () => {
    expect(modelsDeletedText(['Ventas'])).toBe('“Ventas” was deleted.');
    expect(modelsDeletedText(['Ventas', 'Compras'])).toBe('“Ventas”, “Compras” were deleted.');
  });
});
