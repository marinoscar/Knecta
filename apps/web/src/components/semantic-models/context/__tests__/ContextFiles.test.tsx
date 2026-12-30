/** The files of a generation context that the API reads (#1337, mocks 02 and 09). */
import { afterEach, describe, expect, it } from 'vitest';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { render } from '../../../../__tests__/utils/test-utils';
import { mockViewportWidth } from '../../../../__tests__/utils/viewport';
import { ApiError } from '../../../../services/api';
import { createContextDraft, type ContextDraft, type DraftSource } from '../contextDraft';
import { GenerationContextEditor } from '../GenerationContextEditor';
import { fakeOwner, fileStatus } from './fileFixtures';

const stored = (id: string, fileName: string, over: Partial<DraftSource> = {}): DraftSource => ({
  id,
  kind: 'file',
  title: fileName,
  text: '',
  fileName,
  readStatus: 'read',
  addedBy: { name: 'María López' },
  ...over,
});

const show = (draft: ContextDraft, owner = fakeOwner(), marksNew = false) => {
  render(<GenerationContextEditor draft={draft} owner={owner} marksNew={marksNew} label="Context" />);
  return owner;
};
const picker = () => screen.getByLabelText('Files to add') as HTMLInputElement;
const add = (...names: string[]) => userEvent.setup({ applyAccept: false }).upload(picker(), names.map((name) => new File(['x'], name)));
const list = () => screen.getByRole('list', { name: 'Added to the context' });
const rows = () => within(list()).getAllByRole('listitem');
const section = () => screen.getByRole('region', { name: 'Your files' });
const drop = (...names: string[]) => fireEvent.drop(section(), { dataTransfer: { files: names.map((name) => new File(['x'], name)) } });
const later = { timeout: 4000 };

let restore: (() => void) | undefined;
afterEach(() => restore?.());

describe('saved files', () => {
  it('shows each with its size, its state, the reason and who added it', () => {
    show(
      createContextDraft([
        stored('p-1', 'manual.pdf', { pages: 214 }),
        stored('p-2', 'contracts.pdf', { pages: 10, pagesWithoutText: 3, readStatus: 'partial' }),
        stored('p-3', 'scan.pdf', { bytes: 2048, readStatus: 'unreadable', readCode: 'NO_TEXT' }),
      ]),
    );
    const [manual, contracts, scan] = rows();
    expect(manual).toHaveTextContent('manual.pdf · 214 pages · added by María López');
    expect(within(manual).getByText('Read')).toBeInTheDocument();
    expect(within(contracts).getByText('Read in part')).toBeInTheDocument();
    expect(contracts).toHaveTextContent('3 of 10 pages hold no text and are not used.');
    expect(within(scan).getByText('Cannot be read')).toBeInTheDocument();
    expect(scan).toHaveTextContent('It holds pictures of pages, not text.');
    // A saved file is never "New"
    expect(screen.queryByText('New')).not.toBeInTheDocument();
  });
});

describe('uploading', () => {
  it('says the page being read, then that the file is read', async () => {
    const owner = fakeOwner();
    owner.status
      .mockResolvedValueOnce(fileStatus({ fileName: 'manual.pdf', pages: 214, pagesRead: 12 }))
      .mockResolvedValue(fileStatus({ fileName: 'manual.pdf', pages: 214, readStatus: 'read' }));
    show(createContextDraft(), owner);
    await add('manual.pdf');
    expect(await screen.findByText('Reading page 12 of 214', {}, later)).toBeInTheDocument();
    expect(await within(list()).findByText('Read', {}, later)).toBeInTheDocument();
    // Nothing more is asked once it is read
    expect(owner.status).toHaveBeenCalledTimes(2);
  });

  it.each([
    [false, 'Read'],
    [true, 'New'],
  ])('with marksNew %s a file added now says "%s"', async (marksNew, said) => {
    show(createContextDraft(), fakeOwner(), marksNew);
    await add('a.md');
    expect(await within(list()).findByText(said, {}, later)).toBeInTheDocument();
    expect(within(list()).queryByText(said === 'New' ? 'Read' : 'New')).not.toBeInTheDocument();
    expect(list()).not.toHaveTextContent('added by');
  });

  it('a new file that cannot be read says so, not "New"', async () => {
    const owner = fakeOwner();
    owner.status.mockResolvedValue(fileStatus({ fileName: 'a.pdf', readStatus: 'unreadable', readCode: 'ENCRYPTED' }));
    show(createContextDraft(), owner, true);
    await add('a.pdf');
    expect(await screen.findByText('Cannot be read', {}, later)).toBeInTheDocument();
    expect(screen.queryByText('New')).not.toBeInTheDocument();
  });

  it('uploads files dropped on the section', async () => {
    const owner = show(createContextDraft());
    drop('a.md', 'b.sql');
    await waitFor(() => expect(owner.upload).toHaveBeenCalledTimes(2));
    expect(rows()).toHaveLength(2);
  });

  it('does not take a drop on a phone', () => {
    restore = mockViewportWidth(390);
    const owner = show(createContextDraft());
    drop('a.md');
    expect(owner.upload).not.toHaveBeenCalled();
    expect(section()).not.toHaveTextContent('drop');
  });

  it('refuses before the upload what the API cannot read, and notes a name already there', async () => {
    const owner = show(createContextDraft([stored('p-1', 'a.md')]));
    await add('photo.png', 'a.md');
    expect(await screen.findByRole('alert')).toHaveTextContent('photo.png was not added: Knecta reads .pdf');
    expect(screen.getByText('A file named a.md was already added. Remove the one you do not need.')).toBeInTheDocument();
    expect(owner.upload).toHaveBeenCalledTimes(1);
  });

  it('stops asking to remove one of two files once one is removed', async () => {
    show(createContextDraft([stored('p-1', 'a.md'), stored('p-2', 'b.md')]));
    await add('a.md');
    const note = () => screen.queryByText(/^A file named a\.md was already added/);
    expect(note()).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Remove b.md' }));
    expect(note()).toBeInTheDocument();
    fireEvent.click(screen.getAllByRole('button', { name: 'Remove a.md' })[0]);
    expect(note()).not.toBeInTheDocument();
  });

  it('a failed upload can be tried again, and a full context says so', async () => {
    const owner = fakeOwner();
    owner.upload.mockRejectedValueOnce(new ApiError('limit', 409, 'CONTEXT_FILE_LIMIT'));
    show(createContextDraft(), owner);
    await add('a.md');
    expect(await screen.findByText('Not uploaded')).toBeInTheDocument();
    expect(rows()[0]).toHaveTextContent('The context has as many files as it can hold. Remove one, then try again. It is not part of the context.');
    fireEvent.click(screen.getByRole('button', { name: 'Upload a.md again' }));
    expect(await within(list()).findByText('Read', {}, later)).toBeInTheDocument();
    expect(owner.upload).toHaveBeenCalledTimes(2);
  });

  it('offers no retry for a file that is too large', async () => {
    const owner = fakeOwner();
    owner.upload.mockRejectedValueOnce(new ApiError('too large', 413));
    show(createContextDraft(), owner);
    await add('a.md');
    expect(await screen.findByText('Not uploaded')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /again/ })).not.toBeInTheDocument();
  });

  it('says so while the files cannot be asked about', async () => {
    const owner = fakeOwner();
    owner.status.mockRejectedValue(new ApiError('down', 503));
    show(createContextDraft(), owner);
    await add('a.md');
    expect(await screen.findByText(/The files are still being read/, {}, { timeout: 15_000 })).toBeInTheDocument();
  }, 20_000);
});

describe('Remove', () => {
  it.each([
    ['desktop', 1280, 'Remove'],
    ['phone', 390, ''],
  ])('on a %s has the same name and is 44 px', async (_name, width, words) => {
    restore = mockViewportWidth(width);
    const owner = show(createContextDraft([stored('p-1', 'manual.pdf')]));
    const button = screen.getByRole('button', { name: 'Remove manual.pdf' });
    expect(button.textContent).toBe(words);
    expect(button).toHaveStyle(words ? { minHeight: '44px' } : { width: '44px', height: '44px' });
    fireEvent.click(button);
    expect(screen.queryByRole('list', { name: 'Added to the context' })).not.toBeInTheDocument();
    // A saved file leaves with the save
    expect(owner.remove).not.toHaveBeenCalled();
  });

  it('takes back an uploaded file at once', async () => {
    const owner = show(createContextDraft());
    await add('a.md');
    await within(await screen.findByRole('list', { name: 'Added to the context' })).findByText('Read', {}, later);
    fireEvent.click(screen.getByRole('button', { name: 'Remove a.md' }));
    expect(owner.remove.mock.calls).toEqual([['id-a.md']]);
  });
});
