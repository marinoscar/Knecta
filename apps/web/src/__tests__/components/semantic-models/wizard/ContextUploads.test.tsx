/** Files of the step "Context", uploaded into the draft (#1340): what each says, and what the later steps say of them. */
import { describe, expect, it, vi } from 'vitest';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { delay, http } from 'msw';
import { server } from '../../../mocks/server';
import {
  DRAFT_ID, click, draftOf, fail, fileRead, findStep, ok, ref, renderWizard, serveCatalog, type SeededDraft, type StoredPart,
} from './fixtures';

vi.mock('../../../../components/semantic-models/runs/RunProgressView', () => ({ RunProgressView: () => <div data-testid="run-view" /> }));

const wait = { timeout: 5000 };
const list = () => screen.getByRole('list', { name: 'Added to the context' });
const add = (...names: string[]) =>
  userEvent.setup({ applyAccept: false }).upload(screen.getByLabelText('Files to add'), names.map((name) => new File(['select 1'], name)));
const stored = (id: string, over: Partial<StoredPart> = {}): StoredPart => ({ id, kind: 'file', title: id, text: '', fileName: id, readStatus: 'read', ...over });
const says = (over: Record<string, unknown>) =>
  server.use(http.get('*/api/semantic-models/drafts/:id/context/files/:fileId', ({ params }) => ok(fileRead(String(params.fileId), { fileName: 'manual.pdf', ...over }))));

async function at(step: 'context' | 'generate', draft: SeededDraft = {}) {
  const log = serveCatalog();
  renderWizard({ draft: draftOf([ref('orders')], { ...draft, step }) });
  await findStep(step === 'context' ? 'Context' : 'Generate');
  return log;
}

describe('a file added in the step "Context"', () => {
  it('is uploaded into the draft, read, and saved as its id', async () => {
    const log = await at('context');
    await add('a.md', 'q.sql');
    await waitFor(() => expect(within(list()).getAllByText('Read')).toHaveLength(2), wait);
    expect(log.uploads).toEqual(['file-1', 'file-2']);
    fireEvent.change(screen.getByRole('textbox', { name: 'Your notes' }), { target: { value: 'Notes.' } });
    await waitFor(() => expect(log.contexts.at(-1)).toEqual([{ kind: 'text', title: '', text: 'Notes.' }, { id: 'file-1' }, { id: 'file-2' }]), wait);
  });

  it('says that it is being uploaded, and holds the warning on closing the page', async () => {
    await at('context');
    server.use(http.post('*/api/semantic-models/drafts/:id/context/files', async () => (await delay(600), fail(500, undefined, undefined, 'The server is busy'))));
    await add('a.md');
    expect(await within(list()).findByText(/^(Uploading( \d+%)?|Waiting to upload)$/)).toBeInTheDocument();
    expect(window.dispatchEvent(new Event('beforeunload', { cancelable: true }))).toBe(false);
    expect(await within(list()).findByText('Not uploaded', {}, wait)).toBeInTheDocument();
    expect(list()).toHaveTextContent('The server is busy');
  });

  it.each([
    ['its pages', { readStatus: null, pages: 214, pagesRead: 12 }, 'Reading page 12 of 214'],
    ['a part of it', { readStatus: 'partial', pages: 10, pagesWithoutText: 3 }, 'Read in part'],
    ['nothing', { readStatus: 'unreadable', readCode: 'NO_TEXT' }, 'Cannot be read'],
  ])('says what was read: %s', async (_label, status, words) => {
    await at('context');
    says(status);
    await add('manual.pdf');
    expect(await within(list()).findByText(words, {}, wait)).toBeInTheDocument();
  });

  it('is refused before it is sent when Knecta does not read its type', async () => {
    const log = await at('context');
    await add('a.docx');
    expect(await screen.findByText(/a\.docx was not added: Knecta reads/)).toBeInTheDocument();
    expect(log.uploads).toEqual([]);
  });

  it('is removed from the draft at once', async () => {
    const log = await at('context', { parts: [stored('a.md'), stored('b.md')] });
    fireEvent.click(within(list()).getAllByRole('button', { name: /remove/i })[0]);
    const dialog = screen.queryByRole('dialog');
    if (dialog) fireEvent.click(within(dialog).getByRole('button', { name: /remove/i }));
    await waitFor(() => expect(log.removedFiles).toEqual(['a.md']));
    expect(within(list()).getAllByRole('listitem')).toHaveLength(1);
  });

  it('stays with the draft while the other steps are visited', async () => {
    await at('context');
    await add('a.md');
    await within(list()).findByText('Read', {}, wait);
    click('Next: connections');
    await findStep('Connections');
    click('Back');
    await findStep('Context');
    expect(within(list()).getAllByRole('listitem')).toHaveLength(1);
  });
});

describe('what "Generate" says of the files', () => {
  it('counts them, and warns of one that will not be used', async () => {
    await at('generate', { parts: [stored('a.md'), stored('scan.pdf', { readStatus: 'unreadable', readCode: 'NO_TEXT' }), stored('q.sql', { kind: 'sql' as StoredPart['kind'] })] });
    expect(await screen.findByText('scan.pdf will not be used: it has no text.')).toBeInTheDocument();
    const summary = screen.getByRole('region', { name: 'Summary' });
    expect(within(summary).getByText('SQL files').nextElementSibling).toHaveTextContent('1');
  });

  it('says that one is still being read, leads to it, and drops the warning once it is read', async () => {
    let status: string | null = null;
    server.use(http.get('*/api/semantic-models/drafts/:id/context/files/:fileId', ({ params }) => ok(fileRead(String(params.fileId), { fileName: 'manual.pdf', readStatus: status }))));
    const log = await at('generate', { parts: [stored('manual.pdf', { readStatus: null })] });
    expect(await screen.findByText('manual.pdf is still being read. You can start when that is done.')).toBeInTheDocument();
    click('See the files');
    await findStep('Context');
    status = 'read';
    expect(await within(list()).findByText('Read', {}, wait)).toBeInTheDocument();
    click('Next: connections');
    await findStep('Connections');
    click('Next: tables');
    await findStep('Tables');
    click('Next: generate');
    await findStep('Generate');
    expect(screen.queryByText(/is still being read/)).not.toBeInTheDocument();
    await waitFor(() => expect(screen.getByRole('button', { name: 'Generate' })).toBeEnabled());
    click('Generate');
    await screen.findByTestId('run-view');
    expect(log.runs).toEqual([{ draftId: DRAFT_ID }]);
  });
});
