import { beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

vi.mock('../../../services/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../services/api')>()),
  getSemanticModels: vi.fn(),
  createOntology: vi.fn(),
}));

import { render } from '../../utils/test-utils';
import { CreateOntologyDialog } from '../../../components/ontologies/CreateOntologyDialog';
import { createOntology, getSemanticModels } from '../../../services/api';

const FROM_MODEL = /^From a semantic model/;
const FROM_BUSINESS = /^From the business/;
const models = (...names: string[]) => ({ items: names.map((name, i) => ({ id: `m-${i + 1}`, name })), total: names.length, page: 1, pageSize: 100, totalPages: 1 }) as never;

function open() {
  const onClose = vi.fn();
  const onCreated = vi.fn();
  render(<CreateOntologyDialog open onClose={onClose} onCreated={onCreated} />);
  return { onClose, onCreated, user: userEvent.setup(), submit: () => screen.getByRole('button', { name: 'Create ontology' }) };
}

describe('CreateOntologyDialog (#1229)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(getSemanticModels).mockResolvedValue(models('Purchasing', 'Sites'));
  });

  it('starts from a semantic model by default and sends the model', async () => {
    const created = { id: 'o-1', semanticModelId: 'm-2' };
    vi.mocked(createOntology).mockResolvedValue(created as never);
    const { user, onCreated, onClose, submit } = open();
    expect(screen.getByRole('radio', { name: FROM_MODEL })).toBeChecked();
    await user.type(screen.getByLabelText(/^Name/), 'Sites');
    const select = await screen.findByRole('combobox', { name: /Semantic Model/ });
    expect(submit()).toBeDisabled();
    await user.click(select);
    await user.click(screen.getByRole('option', { name: 'Sites' }));
    await user.click(submit());
    await waitFor(() => expect(onCreated).toHaveBeenCalledWith(created));
    expect(createOntology).toHaveBeenCalledWith({ name: 'Sites', semanticModelId: 'm-2' });
    expect(getSemanticModels).toHaveBeenCalledWith({ status: 'ready', pageSize: 100 });
    expect(onClose).toHaveBeenCalled();
  });

  it('starts from the business with a name and a description, and sends no model', async () => {
    const created = { id: 'o-2', semanticModelId: null };
    vi.mocked(createOntology).mockResolvedValue(created as never);
    const { user, onCreated, submit } = open();
    await user.click(screen.getByRole('radio', { name: FROM_BUSINESS }));
    expect(screen.queryByRole('combobox')).not.toBeInTheDocument();
    expect(screen.getByText(/What needs data starts when data is connected/)).toBeInTheDocument();
    expect(submit()).toBeDisabled();
    await user.type(screen.getByLabelText(/^Name/), 'Supplier management');
    await user.type(screen.getByLabelText('Description'), ' How we choose suppliers ');
    await user.click(submit());
    await waitFor(() => expect(onCreated).toHaveBeenCalledWith(created));
    expect(createOntology).toHaveBeenCalledWith({ name: 'Supplier management', description: 'How we choose suppliers' });
  });

  it('leaves out a model picked before the person changed the start', async () => {
    vi.mocked(createOntology).mockResolvedValue({ id: 'o-2', semanticModelId: null } as never);
    const { user, submit } = open();
    await user.type(screen.getByLabelText(/^Name/), 'Sites');
    await user.click(await screen.findByRole('combobox', { name: /Semantic Model/ }));
    await user.click(screen.getByRole('option', { name: 'Sites' }));
    await user.click(screen.getByRole('radio', { name: FROM_BUSINESS }));
    await user.click(submit());
    await waitFor(() => expect(createOntology).toHaveBeenCalledWith({ name: 'Sites' }));
  });

  it('starts from the business when no semantic model is ready', async () => {
    vi.mocked(getSemanticModels).mockResolvedValue(models());
    open();
    expect(await screen.findByText('No semantic model is ready yet.')).toBeInTheDocument();
    expect(screen.getByRole('radio', { name: FROM_MODEL })).toBeDisabled();
    expect(screen.getByRole('radio', { name: FROM_BUSINESS })).toBeChecked();
  });

  it('offers a retry when the models could not be read, and the business start still works', async () => {
    vi.mocked(getSemanticModels).mockRejectedValueOnce(new Error('The list could not be read'));
    const { user, submit } = open();
    expect(await screen.findByText('The list could not be read')).toBeInTheDocument();
    await user.click(screen.getByRole('radio', { name: FROM_BUSINESS }));
    expect(screen.queryByText('The list could not be read')).not.toBeInTheDocument();
    await user.type(screen.getByLabelText(/^Name/), 'Safety');
    expect(submit()).toBeEnabled();
    await user.click(screen.getByRole('radio', { name: FROM_MODEL }));
    await user.click(screen.getByRole('button', { name: 'Retry' }));
    expect(await screen.findByRole('combobox', { name: /Semantic Model/ })).toBeInTheDocument();
  });

  it('keeps what was typed and says why when the ontology was not created', async () => {
    vi.mocked(createOntology).mockRejectedValue(new Error('An ontology has this name'));
    const { user, onCreated, onClose, submit } = open();
    await user.click(screen.getByRole('radio', { name: FROM_BUSINESS }));
    await user.type(screen.getByLabelText(/^Name/), 'Safety');
    await user.click(submit());
    expect(await screen.findByText('An ontology has this name')).toBeInTheDocument();
    expect(screen.getByLabelText(/^Name/)).toHaveValue('Safety');
    expect(onCreated).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
  });
});
