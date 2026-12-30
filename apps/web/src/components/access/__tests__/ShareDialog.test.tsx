import { getContrastRatio, ThemeProvider } from '@mui/material/styles';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { mockUser, render } from '../../../__tests__/utils/test-utils';
import { deleteGrant, getSharing, putGrant, searchSubjects, type SharingState } from '../../../services/access';
import { darkTheme, lightTheme } from '../../../theme';
import type { SharedItemType } from '../../../types';
import { KINDS, ShareDialog } from '../ShareDialog';

vi.mock('../../../services/access', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../services/access')>()),
  getSharing: vi.fn(),
  putGrant: vi.fn(),
  deleteGrant: vi.fn(),
  searchSubjects: vi.fn(),
}));

const maria = { ...mockUser, id: 'maria', email: 'maria.lopez@example.com', displayName: 'María López' };
const andres = { kind: 'user' as const, id: 'andres', name: 'Andrés Vega', detail: 'andres.vega@example.com' };
const analysts = { kind: 'group' as const, id: 'analysts', name: 'Finance analysts', detail: 2 };
const state = (over: Partial<SharingState> = {}): SharingState => ({
  owner: { id: 'maria', displayName: 'María López' },
  myLevel: 'owner',
  canShare: true,
  everyone: null,
  everyoneGrantId: null,
  grants: [{ id: 'g1', subject: analysts, level: 'use' }],
  ...over,
});

const onClose = vi.fn();
const onChanged = vi.fn();
async function open(type: SharedItemType = 'ontology', initial = state()) {
  vi.mocked(getSharing).mockResolvedValue(initial);
  const user = userEvent.setup();
  render(<ShareDialog type={type} id="item-1" name="Finance" onClose={onClose} onChanged={onChanged} />, { wrapperOptions: { user: maria } });
  await screen.findByText('People with access');
  return user;
}
const choose = async (user: ReturnType<typeof userEvent.setup>, select: string, option: string) => {
  await user.click(screen.getByRole('combobox', { name: select }));
  await user.click(await screen.findByRole('option', { name: option }));
};

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(searchSubjects).mockResolvedValue([andres, analysts]);
});

describe('ShareDialog', () => {
  it.each([
    ['ontology', 'Share ontology “Finance”', /view it and ask questions/],
    ['semantic_model', 'Share semantic model “Finance”', /build ontologies on it/],
  ] as const)('%s: the owner, who has access with a level to choose, and everyone else', async (type, title, note) => {
    const user = await open(type);
    expect(getSharing).toHaveBeenCalledWith(type, 'item-1');
    expect(screen.getByRole('dialog', { name: title })).toBeInTheDocument();
    expect(screen.getByText('María López (you)')).toBeInTheDocument();
    expect(screen.getByText('maria.lopez@example.com')).toBeInTheDocument();
    expect(screen.getByText('Group · 2 people')).toBeInTheDocument();
    expect(screen.getByRole('combobox', { name: 'Access of everyone else' })).toHaveTextContent('No access');
    expect(screen.getByText(note)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Add' })).toBeDisabled();
    await user.click(screen.getByRole('combobox', { name: 'Access of Finance analysts' }));
    expect(screen.getAllByRole('option').map((o) => o.textContent)).toEqual(['Can use', 'Can edit']);
  });

  it.each([
    ['light', lightTheme],
    ['dark', darkTheme],
  ] as const)('draws the globe of everyone else at 3:1 or better in the %s theme', async (_mode, theme) => {
    vi.mocked(getSharing).mockResolvedValue(state());
    render(
      <ThemeProvider theme={theme}>
        <ShareDialog type="ontology" id="item-1" name="Finance" onClose={onClose} onChanged={onChanged} />
      </ThemeProvider>,
      { wrapperOptions: { user: maria } },
    );
    const row = (await screen.findByText('Everyone else')).closest('li')!;
    const avatar = row.querySelector('.MuiAvatar-root')!;
    expect(avatar.querySelector('svg')).toBeInTheDocument();
    const { color, backgroundColor } = getComputedStyle(avatar);
    expect(getContrastRatio(color, backgroundColor)).toBeGreaterThanOrEqual(3);
    expect(getContrastRatio(backgroundColor, theme.palette.primary.main)).toBe(1);
  });

  it('connection: one level only, so there is nothing to choose', async () => {
    const user = await open('connection');
    expect(screen.getByText('Can use')).toBeInTheDocument();
    expect(screen.queryByRole('combobox', { name: 'Access' })).not.toBeInTheDocument();
    expect(screen.queryByRole('combobox', { name: 'Access of Finance analysts' })).not.toBeInTheDocument();
    expect(screen.getByText(/They never see the password/)).toBeInTheDocument();
    await user.click(screen.getByRole('combobox', { name: 'Access of everyone else' }));
    expect(screen.getAllByRole('option').map((o) => o.textContent)).toEqual(['No access', 'Can use']);
  });

  it('adds a person found by name with the chosen level, by keyboard alone', async () => {
    vi.mocked(putGrant).mockResolvedValue(state({ grants: [...(state().grants ?? []), { id: 'g2', subject: andres, level: 'edit' }] }));
    const user = await open();
    await choose(user, 'Access', 'Can edit');
    const field = screen.getByRole('combobox', { name: 'Person or group' });
    field.focus();
    await user.keyboard('and');
    const found = await screen.findAllByRole('option');
    // Who has access already is not offered again
    expect(found).toHaveLength(1);
    expect(found[0]).toHaveTextContent('Andrés Vegaandres.vega@example.com');
    await user.keyboard('{Enter}');
    screen.getByRole('button', { name: 'Add' }).focus();
    await user.keyboard('{Enter}');

    expect(putGrant).toHaveBeenCalledWith('ontology', 'item-1', { kind: 'user', id: 'andres' }, 'edit');
    expect(await screen.findByText('Shared with Andrés Vega')).toBeInTheDocument();
    expect(screen.getByRole('combobox', { name: 'Access of Andrés Vega' })).toHaveTextContent('Can edit');
    expect(field).toHaveValue('');
    expect(field).toHaveFocus();
    expect(onChanged).toHaveBeenCalledWith('some');
  });

  it('searches from two characters, and says when nobody is found', async () => {
    vi.mocked(searchSubjects).mockResolvedValue([]);
    const user = await open();
    await user.type(screen.getByRole('combobox', { name: 'Person or group' }), 'z');
    expect(await screen.findByText('Type at least 2 characters of a name or email.')).toBeInTheDocument();
    expect(searchSubjects).not.toHaveBeenCalled();
    await user.keyboard('z');
    expect(await screen.findByText('No person or group found.')).toBeInTheDocument();
  });

  describe('typing over the one that is chosen', () => {
    const luis = { kind: 'user' as const, id: 'luis', name: 'Luis Rojas', detail: 'luis.rojas@example.com' };
    const typeOver = (user: ReturnType<typeof userEvent.setup>, field: HTMLElement, text: string) =>
      user.type(field, text, { initialSelectionStart: 0, initialSelectionEnd: (field as HTMLInputElement).value.length });
    async function openChosen() {
      const user = await open();
      const field = screen.getByRole('combobox', { name: 'Person or group' });
      await user.type(field, 'and');
      await user.click(await screen.findByRole('option', { name: /Andrés Vega/ }));
      expect(field).toHaveValue('Andrés Vega');
      vi.mocked(searchSubjects).mockClear().mockResolvedValue([luis]);
      return { user, field };
    }

    it('searches once for the new text, and the pick replaces the choice', async () => {
      const { user, field } = await openChosen();
      await typeOver(user, field, 'lui');
      expect(screen.queryByText(/Type at least 2 characters/)).not.toBeInTheDocument();
      await user.click(await screen.findByRole('option', { name: /Luis Rojas/ }));
      expect(field).toHaveValue('Luis Rojas');
      expect(vi.mocked(searchSubjects).mock.calls.map(([q]) => q)).toEqual(['lui']);

      vi.mocked(putGrant).mockResolvedValue({ id: 'g2', subject: luis, level: 'use' });
      await user.click(screen.getByRole('button', { name: 'Add' }));
      expect(vi.mocked(putGrant).mock.lastCall).toEqual(expect.arrayContaining([expect.objectContaining({ id: 'luis' })]));
    });

    it.each([
      ['Tab', '{Tab}'],
      ['Escape', '{Escape}'],
    ])('%s without a pick keeps the chosen one and its name', async (_, key) => {
      const { user, field } = await openChosen();
      await typeOver(user, field, 'lui');
      await screen.findByRole('option', { name: /Luis Rojas/ });
      await user.keyboard(key);
      expect(field).toHaveValue('Andrés Vega');
      expect(screen.getByRole('button', { name: 'Add' })).toBeEnabled();
      expect(onClose).not.toHaveBeenCalled();
    });

    it('an emptied field has nobody chosen', async () => {
      const { user, field } = await openChosen();
      await user.clear(field);
      expect(screen.getByRole('button', { name: 'Add' })).toBeDisabled();
      await user.tab();
      expect(field).toHaveValue('');
    });
  });

  it('changes a level at once and says so', async () => {
    vi.mocked(putGrant).mockResolvedValue(state({ grants: [{ id: 'g1', subject: analysts, level: 'edit' }] }));
    const user = await open();
    await choose(user, 'Access of Finance analysts', 'Can edit');
    expect(putGrant).toHaveBeenCalledWith('ontology', 'item-1', { kind: 'group', id: 'analysts' }, 'edit');
    expect(await screen.findByText('Finance analysts: Can edit')).toBeInTheDocument();
  });

  it('a change that is not saved shows a plain sentence and the row as it was', async () => {
    vi.mocked(putGrant).mockRejectedValue(new Error('The server did not answer. Try again.'));
    vi.mocked(deleteGrant).mockRejectedValue(new Error('This item is being deleted.'));
    const user = await open();
    await choose(user, 'Access of Finance analysts', 'Can edit');
    expect(await screen.findByText('The server did not answer. Try again.')).toBeInTheDocument();
    expect(screen.getByRole('combobox', { name: 'Access of Finance analysts' })).toHaveTextContent('Can use');

    await user.click(screen.getByRole('button', { name: 'Remove Finance analysts' }));
    expect(await screen.findByText('This item is being deleted.')).toBeInTheDocument();
    expect(screen.getByText('Finance analysts')).toBeInTheDocument();
    expect(onChanged).not.toHaveBeenCalled();
  });

  it('removes access, and keeps the focus in the dialog', async () => {
    vi.mocked(deleteGrant).mockResolvedValue(undefined);
    const user = await open();
    await user.click(screen.getByRole('button', { name: 'Remove Finance analysts' }));
    expect(deleteGrant).toHaveBeenCalledWith('ontology', 'item-1', 'g1');
    expect(await screen.findByText('Finance analysts no longer has access')).toBeInTheDocument();
    expect(screen.queryByText('Finance analysts')).not.toBeInTheDocument();
    expect(screen.getByText('People with access')).toHaveFocus();
    expect(onChanged).toHaveBeenCalledWith('private');
  });

  it('asks before it shares with everyone, and a "Cancel" changes nothing', async () => {
    vi.mocked(putGrant).mockResolvedValue(state({ everyone: 'use', everyoneGrantId: 'g9' }));
    const user = await open();
    await choose(user, 'Access of everyone else', 'Can use');
    let ask = await screen.findByRole('dialog', { name: 'Share with everyone?' });
    expect(ask).toHaveTextContent('Everyone who can sign in to this Knecta will see it.');
    await user.click(within(ask).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByText('Share with everyone?')).not.toBeInTheDocument());
    expect(putGrant).not.toHaveBeenCalled();

    await choose(user, 'Access of everyone else', 'Can use');
    ask = await screen.findByRole('dialog', { name: 'Share with everyone?' });
    await user.click(within(ask).getByRole('button', { name: 'Share with everyone' }));
    expect(await screen.findByText('Everyone else: Can use')).toBeInTheDocument();
    expect(putGrant).toHaveBeenCalledWith('ontology', 'item-1', { kind: 'everyone' }, 'use');
    expect(onChanged).toHaveBeenCalledWith('everyone');
  });

  it('takes the access of everyone away without a question', async () => {
    vi.mocked(deleteGrant).mockResolvedValue(undefined);
    const user = await open('ontology', state({ everyone: 'use', everyoneGrantId: 'g9' }));
    await choose(user, 'Access of everyone else', 'No access');
    expect(deleteGrant).toHaveBeenCalledWith('ontology', 'item-1', 'g9');
    expect(await screen.findByText('Everyone else: No access')).toBeInTheDocument();
  });

  it('an administrator sees whose it is, or that nobody owns it', async () => {
    await open('ontology', state({ owner: null }));
    expect(screen.getByText('No owner')).toBeInTheDocument();
    expect(screen.queryByText(/\(you\)/)).not.toBeInTheDocument();
  });

  it('a kind without an owner has no row for one', async () => {
    const { owned } = KINDS.connection;
    KINDS.connection.owned = false;
    try {
      await open('connection', state({ owner: null }));
      expect(screen.queryByText('No owner')).not.toBeInTheDocument();
      expect(screen.queryByText('Owner')).not.toBeInTheDocument();
      expect(screen.getByText('Finance analysts')).toBeInTheDocument();
    } finally {
      KINDS.connection.owned = owned;
    }
  });

  it('LLM model: who can use it, with no owner and no level to choose', async () => {
    const user = await open('ai_model', state({ owner: null, isDefault: false }));
    expect(getSharing).toHaveBeenCalledWith('ai_model', 'item-1');
    expect(screen.getByRole('dialog', { name: 'Who can use Finance?' })).toBeInTheDocument();
    expect(screen.queryByText(/owner/i)).not.toBeInTheDocument();
    expect(screen.queryByRole('combobox', { name: 'Access' })).not.toBeInTheDocument();
    expect(screen.queryByRole('combobox', { name: 'Access of Finance analysts' })).not.toBeInTheDocument();
    expect(screen.getByText('Admins can always use every model.')).toBeInTheDocument();
    expect(screen.queryByText(/default model/)).not.toBeInTheDocument();
    await choose(user, 'Access of everyone else', 'Can use');
    expect(await screen.findByRole('dialog', { name: 'Share with everyone?' })).toHaveTextContent('can then use it for their questions');
  });

  it('the default LLM model: everyone can use it now, and what is set counts later', async () => {
    vi.mocked(deleteGrant).mockResolvedValue(undefined);
    const user = await open('ai_model', state({ owner: null, isDefault: true }));
    const text = 'This is the default model, so everyone can use it now. What you set here counts once another model is the default.';
    expect(screen.getByText(text)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Remove Finance analysts' }));
    await waitFor(() => expect(onChanged).toHaveBeenCalledWith('private'));
    expect(screen.getByText(text)).toBeInTheDocument();
  });

  it('says it when the person may not share any more, and offers no control', async () => {
    vi.mocked(getSharing).mockResolvedValue({ owner: null, myLevel: 'use', canShare: false });
    render(<ShareDialog type="ontology" id="item-1" name="Finance" onClose={onClose} />, { wrapperOptions: { user: maria } });
    expect(await screen.findByText('You can no longer share this ontology.')).toBeInTheDocument();
    expect(screen.queryByRole('combobox')).not.toBeInTheDocument();
  });

  it('names an LLM model an AI model when it can no longer be shared', async () => {
    vi.mocked(getSharing).mockResolvedValue({ owner: null, myLevel: 'use', canShare: false });
    render(<ShareDialog type="ai_model" id="item-1" name="Claude Opus" onClose={onClose} />, { wrapperOptions: { user: maria } });
    expect(await screen.findByText('You can no longer share this AI model.')).toBeInTheDocument();
  });

  it('can load again after a failure; "Done" closes', async () => {
    vi.mocked(getSharing).mockRejectedValueOnce(new Error('The server did not answer.')).mockResolvedValue(state());
    const user = userEvent.setup();
    render(<ShareDialog type="ontology" id="item-1" name="Finance" onClose={onClose} />, { wrapperOptions: { user: maria } });
    await user.click(await screen.findByRole('button', { name: /retry/i }));
    expect(await screen.findByText('People with access')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Done' }));
    expect(onClose).toHaveBeenCalled();
  });
});
