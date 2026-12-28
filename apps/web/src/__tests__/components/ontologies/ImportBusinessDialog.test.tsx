import { describe, it, expect, vi, beforeEach } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { server } from '../../mocks/server';
import { render } from '../../utils/test-utils';
import { ImportBusinessDialog } from '../../../components/ontologies/business/ImportBusinessDialog';

let bodies: Array<Record<string, unknown>>;
let dryRunProblems: unknown[];

beforeEach(() => {
  bodies = [];
  dryRunProblems = [];
  server.use(
    http.post('*/api/ontologies/:id/business/import', async ({ request }) => {
      const body = (await request.json()) as Record<string, unknown>;
      bodies.push(body);
      const errors = (dryRunProblems as Array<{ severity: string }>).some((p) => p.severity === 'error');
      return HttpResponse.json({
        data: { dryRun: body.dryRun === true, added: ['Rig', 'Basin'], changed: ['Well'], removed: ['OldThing'], domains: { added: ['Drilling'], changed: [], removed: ['Old area'] }, problems: dryRunProblems, valid: !errors, layerVersion: 4 },
      });
    }),
  );
});

function file(name: string, text: string) {
  return new File([text], name, { type: 'application/yaml' });
}

async function setup() {
  const user = userEvent.setup();
  const onImported = vi.fn();
  const onClose = vi.fn();
  render(<ImportBusinessDialog open ontologyId="onto-1" onClose={onClose} onImported={onImported} />);
  const dialog = await screen.findByRole('dialog', { name: 'Import business model' });
  return { user, dialog, onImported, onClose };
}

/** The dialog reads the file asynchronously: the pick is done only once it shows the name (and enables Check). */
async function pick(user: ReturnType<typeof userEvent.setup>, dialog: HTMLElement, name: string, text: string) {
  await user.upload(within(dialog).getByLabelText('Ontology file'), file(name, text));
  expect(await within(dialog).findByText(name)).toBeInTheDocument();
}

describe('ImportBusinessDialog', () => {
  it('shows the dry run (added, changed, removed) before anything is written', async () => {
    const { user, dialog, onImported } = await setup();
    const importButton = within(dialog).getByRole('button', { name: 'Import' });
    expect(importButton).toBeDisabled();
    expect(within(dialog).getByRole('button', { name: 'Check' })).toBeDisabled();

    await pick(user, dialog, 'upstream.ontology.yaml', 'name: Upstream\nconcepts: []\n');
    await user.click(within(dialog).getByRole('radio', { name: /Replace/ }));
    await user.click(within(dialog).getByRole('button', { name: 'Check' }));

    const preview = await within(dialog).findByTestId('import-preview');
    expect(preview).toHaveTextContent('Dry run: 2 added, 1 changed, 1 removed. Nothing is written yet.');
    expect(within(preview).getByText('Added · 2')).toBeInTheDocument();
    expect(within(preview).getByText('Rig')).toBeInTheDocument();
    expect(within(preview).getByText('Changed · 1')).toBeInTheDocument();
    expect(within(preview).getByText('Removed · 1')).toBeInTheDocument();
    expect(within(preview).getByText('OldThing')).toBeInTheDocument();
    expect(bodies).toEqual([{ mode: 'replace', dryRun: true, ontology: 'name: Upstream\nconcepts: []\n', mapping: null }]);
    expect(onImported).not.toHaveBeenCalled();

    await user.click(within(dialog).getByRole('button', { name: 'Import' }));
    await waitFor(() => expect(onImported).toHaveBeenCalledWith(expect.objectContaining({ dryRun: false, added: ['Rig', 'Basin'] })));
    expect(bodies[1]).toMatchObject({ mode: 'replace', dryRun: false });
  });

  it('keeps Import disabled when the dry run has errors, and lists them', async () => {
    dryRunProblems = [{ severity: 'error', code: 'unknown_reference', message: '"Feild" is not a concept.', path: '/concepts/0', document: 'ontology', concept: 'Well' }];
    const { user, dialog } = await setup();
    await pick(user, dialog, 'o.yaml', 'name: X\n');
    await user.click(within(dialog).getByRole('button', { name: 'Check' }));
    expect(await within(dialog).findByText('The import has errors: fix the file and check again.')).toBeInTheDocument();
    expect(within(dialog).getByText('"Feild" is not a concept.')).toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: 'Import' })).toBeDisabled();
  });

  it('shows the changes of domains', async () => {
    const { user, dialog } = await setup();
    await pick(user, dialog, 'o.yaml', 'name: X\n');
    await user.click(within(dialog).getByRole('button', { name: 'Check' }));
    const preview = await within(dialog).findByTestId('import-preview');
    expect(within(preview).getByText('Domains added · 1')).toBeInTheDocument();
    expect(within(preview).getByText('Drilling')).toBeInTheDocument();
    expect(within(preview).getByText('Domains changed · 0')).toBeInTheDocument();
    expect(within(preview).getByText('Domains removed · 1')).toBeInTheDocument();
  });

  it('checks a file it was given by itself, in Merge', async () => {
    render(<ImportBusinessDialog open ontologyId="onto-1" initialFile={file('rig.yaml', 'name: Rig\n')} onClose={vi.fn()} onImported={vi.fn()} />);
    const dialog = await screen.findByRole('dialog', { name: 'Import business model' });
    await within(dialog).findByTestId('import-preview');
    expect(within(dialog).getByText('rig.yaml')).toBeInTheDocument();
    expect(bodies).toEqual([{ mode: 'merge', dryRun: true, ontology: 'name: Rig\n', mapping: null }]);
    expect(within(dialog).getByRole('button', { name: 'Import' })).toBeEnabled();
  });

  it('a new file or mode needs a new check', async () => {
    const { user, dialog } = await setup();
    await pick(user, dialog, 'o.yaml', 'name: X\n');
    await user.click(within(dialog).getByRole('button', { name: 'Check' }));
    await within(dialog).findByTestId('import-preview');
    expect(within(dialog).getByRole('button', { name: 'Import' })).toBeEnabled();
    await user.click(within(dialog).getByRole('radio', { name: /Replace/ }));
    expect(within(dialog).queryByTestId('import-preview')).not.toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: 'Import' })).toBeDisabled();
  });
});
