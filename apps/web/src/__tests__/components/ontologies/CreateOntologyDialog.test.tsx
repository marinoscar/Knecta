import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

vi.mock('../../../services/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../services/api')>()),
  getSemanticModels: vi.fn(),
  createOntology: vi.fn(),
}));
vi.mock('../../../services/excelWorkbooks', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../services/excelWorkbooks')>()),
  startExcelCheck: vi.fn(),
  downloadExcelTemplate: vi.fn(() => Promise.resolve('t.xlsx')),
}));
vi.mock('../../../services/businessOntology', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../services/businessOntology')>()),
  downloadStarterOntology: vi.fn(() => Promise.resolve()),
}));

import { render } from '../../utils/test-utils';
import { CreateOntologyDialog } from '../../../components/ontologies/CreateOntologyDialog';
import { ApiError, createOntology, getSemanticModels } from '../../../services/api';
import { downloadExcelTemplate, startExcelCheck } from '../../../services/excelWorkbooks';
import { downloadStarterOntology } from '../../../services/businessOntology';
import { takePendingImport } from '../../../components/ontologies/pendingImport';
import { nameFromFile } from '../../../components/ontologies/fileRules';
import { mockViewportWidth } from '../../utils/viewport';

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
    expect(screen.getByRole('note')).toHaveTextContent(
      'To answer with data, you will choose a semantic model later. It describes the tables of your databases. Definitions, relationships and search work without it.',
    );
    expect(submit()).toBeDisabled();
    await user.type(screen.getByLabelText(/^Name/), 'Supplier management');
    await user.type(screen.getByLabelText('Description'), ' How we choose suppliers ');
    await user.click(submit());
    await waitFor(() => expect(onCreated).toHaveBeenCalledWith(created));
    expect(createOntology).toHaveBeenCalledWith({ name: 'Supplier management', description: 'How we choose suppliers' });
  });

  it('says for a start from a file that a model is chosen later, and not for a start from a model', async () => {
    const { user } = open();
    expect(screen.queryByText(/you will choose a semantic model later/)).not.toBeInTheDocument();
    await user.click(screen.getByRole('radio', { name: /^From a file/ }));
    expect(screen.getByText('To answer with data, you will choose a semantic model later.')).toBeInTheDocument();
    expect(screen.queryByRole('combobox')).not.toBeInTheDocument();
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

const FROM_FILE = /^From a file/;
const workbook = (name = 'workplace-safety.xlsx', size = 31 * 1024) => {
  const f = new File(['x'], name);
  Object.defineProperty(f, 'size', { value: size });
  return f;
};

describe('CreateOntologyDialog from a file (#1295)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(getSemanticModels).mockResolvedValue(models('Purchasing'));
    vi.mocked(createOntology).mockResolvedValue({ id: 'o-9', semanticModelId: null } as never);
    vi.mocked(startExcelCheck).mockResolvedValue({ jobId: 'j 1' } as never);
  });

  async function fromFile() {
    const ctx = open();
    await ctx.user.click(screen.getByRole('radio', { name: FROM_FILE }));
    const create = () => screen.getByRole('button', { name: 'Create and check the file' });
    return { ...ctx, create };
  }
  const name = () => screen.getByLabelText(/^Name/);

  it('turns a file name into a name', () => {
    expect(nameFromFile('workplace-safety.xlsx')).toBe('Workplace safety');
    expect(nameFromFile('supplier_management.v2.yaml')).toBe('Supplier management.v2');
  });

  it('creates the ontology, uploads the workbook and says where to open it', async () => {
    const { user, create, onCreated } = await fromFile();
    expect(screen.getByText('Drop your workbook here')).toBeInTheDocument();
    expect(screen.getByText('An .xlsx file of at most 10 MB')).toBeInTheDocument();
    expect(create()).toBeDisabled();
    await user.upload(screen.getByLabelText('Excel workbook file'), workbook());
    expect(name()).toHaveValue('Workplace safety');
    expect(screen.getByText('Taken from the file name. Change it if you like.')).toBeInTheDocument();
    expect(screen.getByText('31 KB')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Change the file' })).toBeInTheDocument();
    await user.click(create());
    await waitFor(() => expect(onCreated).toHaveBeenCalledWith({ id: 'o-9', semanticModelId: null }, '/ontologies/o-9?excel=j%201'));
    expect(createOntology).toHaveBeenCalledWith({ name: 'Workplace safety' });
    expect(startExcelCheck).toHaveBeenCalledWith(
      expect.objectContaining({ base: '/ontologies/o-9/business/excel' }),
      { file: expect.any(File), mode: 'merge' },
    );
  });

  it('after a failed upload, "Upload again" uploads only: one ontology', async () => {
    vi.mocked(startExcelCheck).mockRejectedValueOnce(new ApiError('Payload too large', 413));
    const { user, create, onCreated, onClose } = await fromFile();
    await user.upload(screen.getByLabelText('Excel workbook file'), workbook());
    await user.click(create());
    expect(await screen.findByText(/The ontology was created, but the file was not uploaded\./)).toBeInTheDocument();
    expect(name()).toBeDisabled();
    expect(screen.getByLabelText('Description')).toBeDisabled();
    expect(screen.getByRole('radio', { name: FROM_BUSINESS })).toBeDisabled();
    expect(onCreated).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
    await user.click(screen.getByRole('button', { name: 'Upload again' }));
    await waitFor(() => expect(onCreated).toHaveBeenCalledWith(expect.anything(), '/ontologies/o-9?excel=j%201'));
    expect(createOntology).toHaveBeenCalledTimes(1);
    expect(startExcelCheck).toHaveBeenCalledTimes(2);
  });

  it('"Close" after a failed upload opens the empty ontology', async () => {
    vi.mocked(startExcelCheck).mockRejectedValue(new Error('No connection'));
    const { user, create, onCreated, onClose } = await fromFile();
    await user.upload(screen.getByLabelText('Excel workbook file'), workbook());
    await user.click(create());
    await screen.findByRole('button', { name: 'Upload again' });
    const closes = screen.getAllByRole('button', { name: 'Close' });
    await user.click(closes[closes.length - 1]);
    expect(onCreated).toHaveBeenCalledWith({ id: 'o-9', semanticModelId: null }, '/ontologies/o-9');
    expect(onClose).toHaveBeenCalled();
  });

  it('does not create twice when pressed twice, and cannot be closed while working', async () => {
    let finish: (v: never) => void = () => undefined;
    vi.mocked(createOntology).mockReturnValue(new Promise((r) => (finish = r)) as never);
    const { user, create } = await fromFile();
    await user.upload(screen.getByLabelText('Excel workbook file'), workbook());
    await user.dblClick(create());
    expect(screen.getByRole('button', { name: 'Creating…' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Cancel' })).toBeDisabled();
    expect(createOntology).toHaveBeenCalledTimes(1);
    finish({ id: 'o-9', semanticModelId: null } as never);
    await waitFor(() => expect(startExcelCheck).toHaveBeenCalledTimes(1));
  });

  it.each(['rig-data.yaml', 'rig-data.json'])('hands %s over to the page without uploading', async (fileName) => {
    const { user, create, onCreated } = await fromFile();
    await user.click(screen.getByRole('button', { name: 'YAML or JSON' }));
    expect(screen.getByText('An Ossie 0.3 file: .yaml, .yml or .json, at most 10 MB')).toBeInTheDocument();
    const file = new File(['{}'], fileName);
    await user.upload(screen.getByLabelText('Ontology file'), file);
    expect(name()).toHaveValue('Rig data');
    await user.click(create());
    await waitFor(() => expect(onCreated).toHaveBeenCalledWith(expect.anything(), '/ontologies/o-9'));
    expect(startExcelCheck).not.toHaveBeenCalled();
    expect(takePendingImport('o-9')).toBe(file);
    expect(takePendingImport('o-9')).toBeUndefined();
  });

  it('never overwrites a typed name, and forgets the file but not the name', async () => {
    const { user, create } = await fromFile();
    await user.type(name(), 'My safety');
    await user.upload(screen.getByLabelText('Excel workbook file'), workbook());
    expect(name()).toHaveValue('My safety');
    await user.click(screen.getByRole('button', { name: 'YAML or JSON' }));
    expect(name()).toHaveValue('My safety');
    expect(create()).toBeDisabled();
  });

  it('changes a name taken from a file with another file, and drops it with the file', async () => {
    const { user } = await fromFile();
    const input = () => screen.getByLabelText('Excel workbook file');
    await user.upload(input(), workbook('first-one.xlsx'));
    await user.upload(input(), workbook('second_one.xlsx'));
    expect(name()).toHaveValue('Second one');
    await user.click(screen.getByRole('radio', { name: FROM_BUSINESS }));
    expect(name()).toHaveValue('');
  });

  it('says at the field why a file is not taken', async () => {
    const { create } = await fromFile();
    const user = userEvent.setup({ applyAccept: false });
    const input = () => screen.getByLabelText('Excel workbook file');
    await user.upload(input(), new File(['x'], 'a.yaml'));
    expect(screen.getByRole('alert')).toHaveTextContent('Use “YAML or JSON” above');
    await user.upload(input(), workbook('big.xlsx', 11 * 1024 * 1024));
    expect(screen.getByRole('alert')).toHaveTextContent('10 MB');
    expect(create()).toBeDisabled();
    await user.click(screen.getByRole('button', { name: 'YAML or JSON' }));
    await user.upload(screen.getByLabelText('Ontology file'), workbook());
    expect(screen.getByRole('alert')).toHaveTextContent('Use “Excel workbook” above');
  });

  it('takes a dropped file, and its button answers the keyboard', async () => {
    const { user } = await fromFile();
    const area = screen.getByRole('group', { name: 'Drop your workbook here' });
    const clicked = vi.spyOn(HTMLInputElement.prototype, 'click').mockImplementation(() => undefined);
    screen.getByRole('button', { name: 'Choose a file' }).focus();
    await user.keyboard('{Enter}');
    expect(clicked).toHaveBeenCalled();
    clicked.mockRestore();
    fireEvent.drop(area, { dataTransfer: { files: [workbook()] } });
    expect(name()).toHaveValue('Workplace safety');
  });

  it('downloads the blank workbook and the starter files', async () => {
    const { user } = await fromFile();
    await user.click(screen.getByRole('button', { name: 'Download a blank template' }));
    expect(downloadExcelTemplate).toHaveBeenCalledWith(expect.objectContaining({ template: '/ontologies/excel/template' }));
    await user.click(screen.getByRole('button', { name: 'YAML or JSON' }));
    await user.click(screen.getByRole('button', { name: 'YAML' }));
    await user.click(screen.getByRole('button', { name: 'JSON' }));
    expect(vi.mocked(downloadStarterOntology).mock.calls).toEqual([['yaml'], ['json']]);
  });
});

// jsdom has no layout: what is checked is which form of the dialog a width gets.
// That it fits and scrolls is in tests/e2e/specs/ontology-start.spec.ts.
describe('CreateOntologyDialog by width (#1295)', () => {
  let restore: () => void = () => undefined;
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(getSemanticModels).mockResolvedValue(models('Purchasing'));
  });
  afterEach(() => restore());

  it.each([
    { width: 390, fullScreen: true, submit: 'Create and check', drop: 'Choose your workbook' },
    { width: 600, fullScreen: false, submit: 'Create and check the file', drop: 'Drop your workbook here' },
  ])('at $width px: full screen $fullScreen, "$submit"', async ({ width, fullScreen, submit, drop }) => {
    restore = mockViewportWidth(width);
    const { user } = open();
    await user.click(screen.getByRole('radio', { name: FROM_FILE }));
    const paper = screen.getByRole('dialog', { name: 'New ontology' });
    expect(paper.classList.contains('MuiDialog-paperFullScreen')).toBe(fullScreen);
    expect(screen.getByRole('button', { name: submit })).toBeInTheDocument();
    expect(screen.getByText(drop)).toBeInTheDocument();
  });
});
