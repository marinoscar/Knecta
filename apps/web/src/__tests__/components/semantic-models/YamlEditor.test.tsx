import { describe, it, expect, vi, beforeEach } from 'vitest';
import { screen, waitFor, fireEvent, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { render } from '../../utils/test-utils';
import { YamlEditor } from '../../../components/semantic-models/YamlEditor';
import * as apiModule from '../../../services/api';
import * as interchange from '../../../services/semanticModelInterchange';
import type { LocatedProblem, ValidateResult } from '../../../services/semanticModelInterchange';

// Mock CodeMirror
vi.mock('@uiw/react-codemirror', () => ({
  default: ({ value, onChange, readOnly }: any) => (
    <textarea
      data-testid="yaml-editor"
      value={value}
      onChange={(e) => onChange?.(e.target.value)}
      readOnly={readOnly}
    />
  ),
}));

// Mock @codemirror/lang-yaml
vi.mock('@codemirror/lang-yaml', () => ({
  yaml: () => ({}),
}));

// Sample YAML content for tests
const validYaml = `semantic_model:
  - name: Test Model
    datasets:
      - name: orders
        source: public.orders
        fields:
          - name: id
            expression:
              dialects:
                - dialect: ANSI_SQL
                  expression: orders.id
`;

const invalidYaml = `this: is: not: valid:
  - [yaml
`;

const updatedYaml = `semantic_model:
  - name: Updated Model
    datasets:
      - name: orders
        source: public.orders
`;

const VALID: ValidateResult = {
  stored: false,
  modelVersion: 3,
  validatedAt: '2026-12-21T16:00:00.000Z',
  ossie: { specVersion: '0.1.1', valid: true, problems: [], truncated: false },
  knecta: { valid: true, problems: [], warnings: [], fixedIssues: [], sources: { status: 'checked', checked: 1, missing: [], unchecked: [] } },
};
const result = (over: Partial<ValidateResult>): ValidateResult => ({ ...VALID, ...over });
const problem = (over: Partial<LocatedProblem>): LocatedProblem => ({ source: 'knecta', severity: 'error', pointer: '/semantic_model/0', message: 'Problem', ...over });

describe('YamlEditor', () => {
  const mockOnSaveSuccess = vi.fn();
  const defaultProps = {
    initialYaml: validYaml,
    fileName: 'test-model.yaml',
    modelId: 'model-123',
    onSaveSuccess: mockOnSaveSuccess,
  };

  beforeEach(() => {
    vi.clearAllMocks();

    // Mock clipboard API
    Object.defineProperty(navigator, 'clipboard', {
      value: {
        writeText: vi.fn().mockResolvedValue(undefined),
      },
      writable: true,
      configurable: true,
    });

    // Mock URL.createObjectURL and URL.revokeObjectURL for download tests
    global.URL.createObjectURL = vi.fn(() => 'blob:mock-url');
    global.URL.revokeObjectURL = vi.fn();
  });

  describe('Rendering', () => {
    it('should render the editor with initial YAML content', () => {
      render(<YamlEditor {...defaultProps} />);

      const editor = screen.getByTestId('yaml-editor');
      expect(editor).toBeInTheDocument();
      expect(editor).toHaveValue(validYaml);
    });

    it('should render toolbar buttons', () => {
      render(<YamlEditor {...defaultProps} />);

      expect(screen.getByRole('button', { name: /save/i })).toBeInTheDocument();
      expect(screen.getByRole('button', { name: /validate/i })).toBeInTheDocument();
      expect(screen.getByRole('button', { name: /cancel/i })).toBeInTheDocument();
      expect(screen.getByRole('button', { name: /copy/i })).toBeInTheDocument();
      expect(screen.getByRole('button', { name: /download/i })).toBeInTheDocument();
    });

    it('should not show dirty indicator on initial render', () => {
      render(<YamlEditor {...defaultProps} />);

      expect(screen.queryByText('Unsaved changes')).not.toBeInTheDocument();
    });

    it('should render in read-only mode when readOnly prop is true', () => {
      render(<YamlEditor {...defaultProps} readOnly />);

      const editor = screen.getByTestId('yaml-editor');
      expect(editor).toHaveAttribute('readonly');
    });
  });

  describe('Dirty State Tracking', () => {
    it('should show dirty indicator when content changes', async () => {
      const user = userEvent.setup();
      render(<YamlEditor {...defaultProps} />);

      const editor = screen.getByTestId('yaml-editor');
      await user.clear(editor);
      await user.type(editor, updatedYaml);

      await waitFor(() => {
        expect(screen.getByText('Unsaved changes')).toBeInTheDocument();
      });
    });

    it('should disable Save button when content has not changed', () => {
      render(<YamlEditor {...defaultProps} />);

      const saveButton = screen.getByRole('button', { name: /save/i });
      expect(saveButton).toBeDisabled();
    });

    it('should enable Save button when content changes', async () => {
      const user = userEvent.setup();
      render(<YamlEditor {...defaultProps} />);

      const editor = screen.getByTestId('yaml-editor');
      await user.type(editor, ' ');

      await waitFor(() => {
        const saveButton = screen.getByRole('button', { name: /save/i });
        expect(saveButton).not.toBeDisabled();
      });
    });

    it('should disable Cancel button when content has not changed', () => {
      render(<YamlEditor {...defaultProps} />);

      const cancelButton = screen.getByRole('button', { name: /cancel/i });
      expect(cancelButton).toBeDisabled();
    });

    it('should enable Cancel button when content changes', async () => {
      const user = userEvent.setup();
      render(<YamlEditor {...defaultProps} />);

      const editor = screen.getByTestId('yaml-editor');
      await user.type(editor, ' ');

      await waitFor(() => {
        const cancelButton = screen.getByRole('button', { name: /cancel/i });
        expect(cancelButton).not.toBeDisabled();
      });
    });
  });

  describe('Cancel Button', () => {
    it('should revert to initial content when Cancel is clicked', async () => {
      const user = userEvent.setup();
      render(<YamlEditor {...defaultProps} />);

      const editor = screen.getByTestId('yaml-editor');

      // Change content
      await user.clear(editor);
      await user.type(editor, updatedYaml);

      // Click Cancel
      const cancelButton = screen.getByRole('button', { name: /cancel/i });
      await user.click(cancelButton);

      await waitFor(() => {
        expect(editor).toHaveValue(validYaml);
        expect(screen.queryByText('Unsaved changes')).not.toBeInTheDocument();
      });
    });

    it('should clear validation results when Cancel is clicked', async () => {
      const user = userEvent.setup();
      vi.spyOn(interchange, 'validateSemanticModelDocument').mockResolvedValue(
        result({ knecta: { ...VALID.knecta, valid: false, problems: [problem({ message: 'Test error' })] } }),
      );

      render(<YamlEditor {...defaultProps} />);

      const editor = screen.getByTestId('yaml-editor');
      await user.clear(editor);
      await user.type(editor, updatedYaml);

      await user.click(screen.getByRole('button', { name: /validate/i }));
      await waitFor(() => {
        expect(screen.getByText('Test error')).toBeInTheDocument();
      });

      await user.click(screen.getByRole('button', { name: /cancel/i }));
      await waitFor(() => {
        expect(screen.queryByText('Test error')).not.toBeInTheDocument();
      });
    });
  });

  describe('Read-Only Mode', () => {
    it('should hide Save, Validate and Cancel in read-only mode (no semantic_models:write)', () => {
      render(<YamlEditor {...defaultProps} readOnly />);

      expect(screen.queryByRole('button', { name: /save/i })).not.toBeInTheDocument();
      expect(screen.queryByRole('button', { name: /validate/i })).not.toBeInTheDocument();
      expect(screen.queryByRole('button', { name: /cancel/i })).not.toBeInTheDocument();
      expect(screen.getByText('Read only')).toBeInTheDocument();
    });

    it('should allow Copy button in read-only mode', () => {
      render(<YamlEditor {...defaultProps} readOnly />);

      const copyButton = screen.getByRole('button', { name: /copy/i });
      expect(copyButton).not.toBeDisabled();
    });

    it('should allow Download button in read-only mode', () => {
      render(<YamlEditor {...defaultProps} readOnly />);

      const downloadButton = screen.getByRole('button', { name: /download/i });
      expect(downloadButton).not.toBeDisabled();
    });
  });

  describe('Copy Button', () => {
    it('should copy content to clipboard when Copy is clicked', async () => {
      const user = userEvent.setup();
      const writeTextSpy = vi.fn().mockResolvedValue(undefined);
      Object.defineProperty(navigator, 'clipboard', {
        value: {
          writeText: writeTextSpy,
        },
        writable: true,
        configurable: true,
      });

      render(<YamlEditor {...defaultProps} />);

      const copyButton = screen.getByRole('button', { name: /copy/i });
      await user.click(copyButton);

      expect(writeTextSpy).toHaveBeenCalledWith(validYaml);
    });

    it('should show success message after copying', async () => {
      const user = userEvent.setup();
      render(<YamlEditor {...defaultProps} />);

      const copyButton = screen.getByRole('button', { name: /copy/i });
      await user.click(copyButton);

      await waitFor(() => {
        expect(screen.getByText('Copied to clipboard!')).toBeInTheDocument();
      });
    });

    it('should show error message if copy fails', async () => {
      const user = userEvent.setup();
      Object.defineProperty(navigator, 'clipboard', {
        value: {
          writeText: vi.fn().mockRejectedValue(new Error('Copy failed')),
        },
        writable: true,
        configurable: true,
      });

      render(<YamlEditor {...defaultProps} />);

      const copyButton = screen.getByRole('button', { name: /copy/i });
      await user.click(copyButton);

      await waitFor(() => {
        expect(screen.getByText('Failed to copy to clipboard')).toBeInTheDocument();
      });
    });
  });

  describe('Download Button', () => {
    it('should be enabled and clickable', async () => {
      render(<YamlEditor {...defaultProps} />);

      const downloadButton = screen.getByRole('button', { name: /download/i });
      expect(downloadButton).not.toBeDisabled();
    });

    it('should be enabled even when content is dirty', async () => {
      const user = userEvent.setup();
      render(<YamlEditor {...defaultProps} />);

      const editor = screen.getByTestId('yaml-editor');
      await user.type(editor, ' ');

      const downloadButton = screen.getByRole('button', { name: /download/i });
      expect(downloadButton).not.toBeDisabled();
    });
  });

  describe('Save Functionality', () => {
    it('should call updateSemanticModel API on save', async () => {
      const user = userEvent.setup();
      const mockUpdate = vi.spyOn(apiModule, 'updateSemanticModel').mockResolvedValue({
        id: 'model-123',
        name: 'Test Model',
        model: { semantic_model: [{ name: 'Test Model' }] },
      });

      render(<YamlEditor {...defaultProps} />);

      const editor = screen.getByTestId('yaml-editor');
      await user.type(editor, ' ');

      const saveButton = screen.getByRole('button', { name: /save/i });
      await user.click(saveButton);

      await waitFor(() => {
        expect(mockUpdate).toHaveBeenCalledWith('model-123', {
          model: expect.any(Object),
        }, undefined);
      });
    });

    it('should send the model version it was loaded at (If-Match)', async () => {
      const user = userEvent.setup();
      const mockUpdate = vi.spyOn(apiModule, 'updateSemanticModel').mockResolvedValue({
        id: 'model-123',
        name: 'Test Model',
        model: { semantic_model: [{ name: 'Test Model' }] },
      } as any);

      render(<YamlEditor {...defaultProps} modelVersion={7} />);
      await user.type(screen.getByTestId('yaml-editor'), ' ');
      await user.click(screen.getByRole('button', { name: /save/i }));

      await waitFor(() => {
        expect(mockUpdate).toHaveBeenCalledWith('model-123', { model: expect.any(Object) }, 7);
      });
    });

    it('should say the model changed when the version is stale (409) and offer Reload', async () => {
      const user = userEvent.setup();
      const onReload = vi.fn();
      vi.spyOn(apiModule, 'updateSemanticModel').mockRejectedValue(
        new apiModule.ApiError('The semantic model changed since you loaded it', 409, 'MODEL_VERSION_STALE'),
      );

      render(<YamlEditor {...defaultProps} modelVersion={7} onReload={onReload} />);
      await user.type(screen.getByTestId('yaml-editor'), ' ');
      await user.click(screen.getByRole('button', { name: /save/i }));

      expect(await screen.findByText(/Someone changed this model since you opened it/)).toBeInTheDocument();
      await user.click(screen.getByRole('button', { name: 'Reload' }));
      expect(onReload).toHaveBeenCalled();
    });

    it('should call onSaveSuccess after successful save', async () => {
      const user = userEvent.setup();
      vi.spyOn(apiModule, 'updateSemanticModel').mockResolvedValue({
        id: 'model-123',
        name: 'Test Model',
        model: { semantic_model: [{ name: 'Test Model' }] },
      });

      render(<YamlEditor {...defaultProps} />);

      const editor = screen.getByTestId('yaml-editor');
      await user.type(editor, ' ');

      const saveButton = screen.getByRole('button', { name: /save/i });
      await user.click(saveButton);

      await waitFor(() => {
        expect(mockOnSaveSuccess).toHaveBeenCalled();
      });
    });

    it('should show success message after save', async () => {
      const user = userEvent.setup();
      vi.spyOn(apiModule, 'updateSemanticModel').mockResolvedValue({
        id: 'model-123',
        name: 'Test Model',
        model: { semantic_model: [{ name: 'Test Model' }] },
      });

      render(<YamlEditor {...defaultProps} />);

      const editor = screen.getByTestId('yaml-editor');
      await user.type(editor, ' ');

      const saveButton = screen.getByRole('button', { name: /save/i });
      await user.click(saveButton);

      await waitFor(() => {
        expect(screen.getByText('Model saved successfully')).toBeInTheDocument();
      });
    });

    it('should reset dirty state after successful save', async () => {
      const user = userEvent.setup();
      vi.spyOn(apiModule, 'updateSemanticModel').mockResolvedValue({
        id: 'model-123',
        name: 'Test Model',
        model: { semantic_model: [{ name: 'Test Model' }] },
      });

      render(<YamlEditor {...defaultProps} />);

      const editor = screen.getByTestId('yaml-editor');
      await user.type(editor, ' ');

      await waitFor(() => {
        expect(screen.getByText('Unsaved changes')).toBeInTheDocument();
      });

      const saveButton = screen.getByRole('button', { name: /save/i });
      await user.click(saveButton);

      await waitFor(() => {
        expect(screen.queryByText('Unsaved changes')).not.toBeInTheDocument();
      });
    });

    it('should show validation warnings on save with auto-fixes', async () => {
      const user = userEvent.setup();
      vi.spyOn(apiModule, 'updateSemanticModel').mockResolvedValue({
        id: 'model-123',
        name: 'Test Model',
        model: { semantic_model: [{ name: 'Test Model' }] },
        validation: {
          fixedIssues: ['Fixed duplicate field name'],
          warnings: ['Consider adding a description'],
        },
      });

      render(<YamlEditor {...defaultProps} />);

      const editor = screen.getByTestId('yaml-editor');
      await user.type(editor, ' ');

      const saveButton = screen.getByRole('button', { name: /save/i });
      await user.click(saveButton);

      await waitFor(() => {
        expect(screen.getByText('Fixed duplicate field name')).toBeInTheDocument();
        expect(screen.getByText('Consider adding a description')).toBeInTheDocument();
      });
    });
  });

  describe('Save Error Handling', () => {
    it('should show YAML syntax error without API call', async () => {
      const user = userEvent.setup();
      const mockUpdate = vi.spyOn(apiModule, 'updateSemanticModel');

      render(<YamlEditor {...defaultProps} />);

      const editor = screen.getByTestId('yaml-editor') as HTMLTextAreaElement;

      // Simulate changing the textarea value using fireEvent
      fireEvent.change(editor, { target: { value: invalidYaml } });

      await waitFor(() => {
        const saveButton = screen.getByRole('button', { name: /save/i });
        expect(saveButton).not.toBeDisabled();
      });

      const saveButton = screen.getByRole('button', { name: /save/i });
      await user.click(saveButton);

      await waitFor(() => {
        expect(screen.getByText(/YAML syntax error/i)).toBeInTheDocument();
      });

      expect(mockUpdate).not.toHaveBeenCalled();
    });

    it('should show validation errors on 422 response', async () => {
      const user = userEvent.setup();
      // The API client's error: the 422 body's details
      const error = new apiModule.ApiError('Semantic model validation failed', 422, undefined, {
        fatalIssues: ['Missing required field: name'],
        warnings: ['Consider adding relationships'],
      });
      vi.spyOn(apiModule, 'updateSemanticModel').mockRejectedValue(error);

      render(<YamlEditor {...defaultProps} />);

      const editor = screen.getByTestId('yaml-editor');
      await user.type(editor, ' ');

      const saveButton = screen.getByRole('button', { name: /save/i });
      await user.click(saveButton);

      await waitFor(() => {
        expect(screen.getByText('Missing required field: name')).toBeInTheDocument();
        expect(screen.getByText('Consider adding relationships')).toBeInTheDocument();
      });
    });

    it('should list Ossie schema problems of a 422', async () => {
      const user = userEvent.setup();
      vi.spyOn(apiModule, 'updateSemanticModel').mockRejectedValue(
        new apiModule.ApiError('The model does not match the Ossie 0.1.1 schema', 422, 'OSSIE_SCHEMA_INVALID', {
          problems: [{ pointer: '/semantic_model/0/name', message: 'must be string' }],
          fatalIssues: [],
          warnings: [],
        }),
      );

      render(<YamlEditor {...defaultProps} />);
      await user.type(screen.getByTestId('yaml-editor'), ' ');
      await user.click(screen.getByRole('button', { name: /save/i }));

      expect(await screen.findByText('/semantic_model/0/name: must be string')).toBeInTheDocument();
    });

    it('should show generic error message on non-422 failure', async () => {
      const user = userEvent.setup();
      vi.spyOn(apiModule, 'updateSemanticModel').mockRejectedValue({
        message: 'Network error',
      });

      render(<YamlEditor {...defaultProps} />);

      const editor = screen.getByTestId('yaml-editor');
      await user.type(editor, ' ');

      const saveButton = screen.getByRole('button', { name: /save/i });
      await user.click(saveButton);

      await waitFor(() => {
        expect(screen.getByText('Network error')).toBeInTheDocument();
      });
    });
  });

  describe('Validate Functionality (SMQ.15: POST /semantic-models/:id/validate with the unsaved text)', () => {
    it('sends the text in the editor as the document, so nothing is stored', async () => {
      const user = userEvent.setup();
      const mockValidate = vi.spyOn(interchange, 'validateSemanticModelDocument').mockResolvedValue(VALID);

      render(<YamlEditor {...defaultProps} />);
      fireEvent.change(screen.getByTestId('yaml-editor'), { target: { value: updatedYaml } });
      await user.click(screen.getByRole('button', { name: /validate/i }));

      await waitFor(() => {
        expect(mockValidate).toHaveBeenCalledWith('model-123', { document: updatedYaml, format: 'yaml' });
      });
      expect(await screen.findByText('Validation passed')).toBeInTheDocument();
      expect(screen.getByText('Valid against the Ossie 0.1.1 schema.')).toBeInTheDocument();
      expect(screen.getByText('The check ran on the text in the editor. Nothing was saved.')).toBeInTheDocument();
    });

    it('lists Ossie schema problems and Knecta problems with their pointers and lines', async () => {
      const user = userEvent.setup();
      vi.spyOn(interchange, 'validateSemanticModelDocument').mockResolvedValue(
        result({
          ossie: { specVersion: '0.1.1', valid: false, truncated: false, problems: [problem({ source: 'ossie', pointer: '/semantic_model/0/datasets/0/source', message: 'must be string' })] },
          knecta: { ...VALID.knecta, valid: false, problems: [problem({ message: 'Field name is required', element: { kind: 'field', key: 'orders.id' } })] },
        }),
      );

      render(<YamlEditor {...defaultProps} />);
      await user.click(screen.getByRole('button', { name: /validate/i }));

      const schema = await screen.findByRole('list', { name: 'Ossie schema problems' });
      expect(within(schema).getByText('/semantic_model/0/datasets/0/source')).toBeInTheDocument();
      // The pointer is found in the text: source is on line 5
      expect(within(schema).getByText('line 5')).toBeInTheDocument();
      const knecta = screen.getByRole('list', { name: 'Knecta problems' });
      expect(within(knecta).getByText(/Field name is required/)).toBeInTheDocument();
      expect(within(knecta).getByRole('link', { name: 'Go to field orders.id' })).toHaveAttribute(
        'href',
        '/semantic-models/model-123/datasets?element=orders.id',
      );
    });

    it('shows an inconclusive source check as inconclusive, never as passed', async () => {
      const user = userEvent.setup();
      vi.spyOn(interchange, 'validateSemanticModelDocument').mockResolvedValue(
        result({
          knecta: {
            ...VALID.knecta,
            sources: { status: 'inconclusive', checked: 1, missing: [], unchecked: [{ dataset: 'orders', source: 'public.orders', pointer: '/semantic_model/0/datasets/0/source', reason: 'listing_failed' }] },
          },
        }),
      );

      render(<YamlEditor {...defaultProps} />);
      await user.click(screen.getByRole('button', { name: /validate/i }));

      const sources = await screen.findByTestId('source-check');
      expect(sources).toHaveTextContent(/Source check inconclusive: 1 source could not be looked up/);
      expect(sources.className).toMatch(/Warning/);
    });

    it('shows a parse error of the text with its line', async () => {
      const user = userEvent.setup();
      vi.spyOn(interchange, 'validateSemanticModelDocument').mockRejectedValue(
        new apiModule.ApiError('The document is not valid YAML', 422, 'IMPORT_UNREADABLE', {
          problems: [problem({ source: 'parse', pointer: '', message: 'bad indentation of a mapping entry', line: 2, column: 3 })],
        }),
      );

      render(<YamlEditor {...defaultProps} />);
      fireEvent.change(screen.getByTestId('yaml-editor'), { target: { value: invalidYaml } });
      await user.click(screen.getByRole('button', { name: /validate/i }));

      expect(await screen.findByText('The text cannot be read')).toBeInTheDocument();
      expect(screen.getByText(/bad indentation of a mapping entry/)).toBeInTheDocument();
      expect(screen.getByText('line 2, column 3')).toBeInTheDocument();
    });

    it('should show error message if validation request fails', async () => {
      const user = userEvent.setup();
      vi.spyOn(interchange, 'validateSemanticModelDocument').mockRejectedValue({ message: 'Server error' });

      render(<YamlEditor {...defaultProps} />);
      await user.click(screen.getByRole('button', { name: /validate/i }));

      await waitFor(() => {
        expect(screen.getByText('Server error')).toBeInTheDocument();
      });
    });

    it('clears the result when the text changes', async () => {
      const user = userEvent.setup();
      vi.spyOn(interchange, 'validateSemanticModelDocument').mockResolvedValue(
        result({ knecta: { ...VALID.knecta, fixedIssues: ['Removed duplicate field'] } }),
      );

      render(<YamlEditor {...defaultProps} />);
      await user.click(screen.getByRole('button', { name: /validate/i }));
      expect(await screen.findByText('Removed duplicate field')).toBeInTheDocument();

      fireEvent.change(screen.getByTestId('yaml-editor'), { target: { value: updatedYaml } });
      expect(screen.queryByText('Removed duplicate field')).not.toBeInTheDocument();
    });
  });

  describe('Ossie 0.3 text (#768)', () => {
    const doc03 = 'version: "0.3.0.dev0"\nname: retail\ndatasets: []\n';

    it('disables Save and says to use Import, until the text is 0.1.1 again', () => {
      render(<YamlEditor {...defaultProps} />);
      fireEvent.change(screen.getByTestId('yaml-editor'), { target: { value: doc03 } });
      expect(screen.getByRole('button', { name: /save/i })).toBeDisabled();
      expect(screen.getByText(/only Ossie 0\.1\.1 can be saved here/)).toBeInTheDocument();
      fireEvent.change(screen.getByTestId('yaml-editor'), { target: { value: updatedYaml } });
      expect(screen.getByRole('button', { name: /save/i })).toBeEnabled();
      expect(screen.queryByText(/only Ossie 0\.1\.1 can be saved here/)).not.toBeInTheDocument();
    });

    it('Validate shows the version and what an import would leave out', async () => {
      const user = userEvent.setup();
      vi.spyOn(interchange, 'validateSemanticModelDocument').mockResolvedValue(
        result({
          ossie: { ...VALID.ossie, specVersion: '0.3.0.dev0' },
          knecta: { ...VALID.knecta, fixedIssues: ['Removed duplicate field'] },
          lossy: [{ pointer: '/a', code: 'hidden_dropped', element: { kind: 'field', key: 'orders.secret' } }],
        }),
      );
      render(<YamlEditor {...defaultProps} />);
      await user.click(screen.getByRole('button', { name: /validate/i }));
      expect(await screen.findByTestId('ossie-03-version')).toHaveTextContent('An import would store the model as Ossie 0.1.1.');
      const leftOut = screen.getByTestId('ossie-03-left-out');
      expect(leftOut).toHaveTextContent('1 item would be left out');
      expect(leftOut).toHaveTextContent('The "hidden" mark.');
      expect(leftOut).toHaveTextContent('orders.secret');
      expect(screen.getByText('Fixed automatically on import')).toBeInTheDocument();
    });

    it('Validate shows no 0.3 notice for 0.1.1, also without a lossy field', async () => {
      const user = userEvent.setup();
      vi.spyOn(interchange, 'validateSemanticModelDocument').mockResolvedValue(VALID);
      render(<YamlEditor {...defaultProps} />);
      await user.click(screen.getByRole('button', { name: /validate/i }));
      await screen.findByText('Validation passed');
      expect(screen.queryByTestId('ossie-03-version')).not.toBeInTheDocument();
      expect(screen.queryByTestId('ossie-03-left-out')).not.toBeInTheDocument();
    });
  });

  describe('Loading States', () => {
    it('should show loading indicator while saving', async () => {
      const user = userEvent.setup();
      vi.spyOn(apiModule, 'updateSemanticModel').mockImplementation(
        () => new Promise((resolve) => setTimeout(resolve, 1000))
      );

      render(<YamlEditor {...defaultProps} />);

      const editor = screen.getByTestId('yaml-editor');
      await user.type(editor, ' ');

      const saveButton = screen.getByRole('button', { name: /save/i });
      await user.click(saveButton);

      // Check for loading state (CircularProgress in button)
      expect(screen.getByRole('button', { name: /save/i })).toBeInTheDocument();
    });

    it('should disable buttons while saving', async () => {
      const user = userEvent.setup();
      vi.spyOn(apiModule, 'updateSemanticModel').mockImplementation(
        () => new Promise((resolve) => setTimeout(resolve, 1000))
      );

      render(<YamlEditor {...defaultProps} />);

      const editor = screen.getByTestId('yaml-editor');
      await user.type(editor, ' ');

      const saveButton = screen.getByRole('button', { name: /save/i });
      await user.click(saveButton);

      // Buttons should be disabled during save
      expect(screen.getByRole('button', { name: /validate/i })).toBeDisabled();
    });

    it('should show loading indicator while validating', async () => {
      const user = userEvent.setup();
      vi.spyOn(interchange, 'validateSemanticModelDocument').mockImplementation(
        () => new Promise((resolve) => setTimeout(resolve, 1000))
      );

      render(<YamlEditor {...defaultProps} />);

      const validateButton = screen.getByRole('button', { name: /validate/i });
      await user.click(validateButton);

      // Check for loading state (CircularProgress in button)
      expect(screen.getByRole('button', { name: /validate/i })).toBeInTheDocument();
    });

    it('should disable buttons while validating', async () => {
      const user = userEvent.setup();
      vi.spyOn(interchange, 'validateSemanticModelDocument').mockImplementation(
        () => new Promise((resolve) => setTimeout(resolve, 5000))
      );

      render(<YamlEditor {...defaultProps} />);

      const validateButton = screen.getByRole('button', { name: /validate/i });
      await user.click(validateButton);

      // Validate button itself should be disabled while validating
      await waitFor(() => {
        expect(validateButton).toBeDisabled();
      });
    });
  });

  describe('Props Updates', () => {
    it('should update content when initialYaml prop changes', () => {
      const { rerender } = render(<YamlEditor {...defaultProps} />);

      const editor = screen.getByTestId('yaml-editor');
      expect(editor).toHaveValue(validYaml);

      const newYaml = 'semantic_model:\n  - name: New Model\n';
      rerender(<YamlEditor {...defaultProps} initialYaml={newYaml} />);

      expect(editor).toHaveValue(newYaml);
    });

    it('should reset dirty state when initialYaml prop changes', async () => {
      const user = userEvent.setup();
      const { rerender } = render(<YamlEditor {...defaultProps} />);

      const editor = screen.getByTestId('yaml-editor');
      await user.type(editor, ' ');

      await waitFor(() => {
        expect(screen.getByText('Unsaved changes')).toBeInTheDocument();
      });

      const newYaml = 'semantic_model:\n  - name: New Model\n';
      rerender(<YamlEditor {...defaultProps} initialYaml={newYaml} />);

      await waitFor(() => {
        expect(screen.queryByText('Unsaved changes')).not.toBeInTheDocument();
      });
    });
  });
});
