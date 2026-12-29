import { describe, it, expect } from 'vitest';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { render } from '../../../../__tests__/utils/test-utils';
import { createContextDraft, draftOfText, type ContextDraft } from '../contextDraft';
import { GenerationContextEditor, missingOutline } from '../GenerationContextEditor';

const box = () => screen.getByRole('textbox', { name: 'Context' });
const preview = () => screen.getByRole('region', { name: 'Preview of the context' });
const press = (name: string | RegExp) => fireEvent.click(screen.getByRole('button', { name }));
const picker = () => screen.getByLabelText('Text files to add') as HTMLInputElement;
const rows = () => within(screen.getByRole('list', { name: 'Added to the context' })).getAllByRole('listitem');
const show = (draft: ContextDraft) => render(<GenerationContextEditor draft={draft} label="Context" />);
const user = () => userEvent.setup({ applyAccept: false });
const file = (name: string, content: string) => new File([content], name);

describe('generation context editor', () => {
  it('writes into the draft and switches between Write and Preview', () => {
    const draft = createContextDraft();
    show(draft);
    expect(screen.getByRole('button', { name: 'Write' })).toHaveAttribute('aria-pressed', 'true');
    press('Preview');
    expect(preview()).toHaveTextContent('Nothing is written yet.');
    press('Write');
    fireEvent.change(box(), { target: { value: '# Rules\n\nAmounts are **in cents**.' } });
    expect(draft.text()).toBe('# Rules\n\nAmounts are **in cents**.');
    press('Preview');
    expect(screen.getByRole('button', { name: 'Preview' })).toHaveAttribute('aria-pressed', 'true');
    expect(within(preview()).getByRole('heading', { level: 3, name: 'Rules' })).toBeInTheDocument();
    expect(within(preview()).getByText('in cents').tagName).toBe('STRONG');
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
    press('Write');
    expect(box()).toHaveValue('# Rules\n\nAmounts are **in cents**.');
  });

  it('shows raw HTML as text and loads no remote image', () => {
    show(draftOfText('<script>alert(1)</script>\n\nA <b onclick="x()">bold</b> word.\n\n![a logo](https://example.com/x.png) [a link](https://example.com)'));
    press('Preview');
    expect(preview()).toHaveTextContent('<script>alert(1)</script>');
    expect(preview()).toHaveTextContent('<b onclick="x()">bold</b>');
    expect(preview().querySelector('script, b, img')).toBeNull();
    expect(preview()).toHaveTextContent('[image: a logo]');
    expect(within(preview()).getByRole('link', { name: 'a link' })).toHaveAttribute('rel', 'noopener noreferrer');
  });

  it('inserts only the headings the text does not have', () => {
    const draft = draftOfText('## business\nRetail.\n\n# Rules\nCents.');
    show(draft);
    press('Preview');
    press('Insert outline');
    expect(box()).toHaveValue('## business\nRetail.\n\n# Rules\nCents.\n\n# How the connections relate\n\n# Ignore\n');
    expect(draft.text()).toBe((box() as HTMLTextAreaElement).value);
    press('Insert outline');
    expect(screen.getByRole('status')).toHaveTextContent('The text already has the headings of the outline.');
    expect(draft.text()).toBe((box() as HTMLTextAreaElement).value);
  });

  it('gives an empty text the whole outline, without a leading gap', () => {
    expect(missingOutline('')).toBe('# Business\n\n# How the connections relate\n\n# Rules\n\n# Ignore\n');
    expect(missingOutline('Intro.\n').startsWith('\n# Business')).toBe(true);
    // A heading that only starts with the word is not that heading
    expect(missingOutline('# Business rules')).toContain('# Business\n');
  });

  it('adds two text files, then removes them', async () => {
    const draft = createContextDraft();
    show(draft);
    const u = user();
    await u.upload(picker(), [file('glossary.md', 'net sales means after discounts'), file('rules.csv', 'a,b')]);
    await waitFor(() => expect(rows()).toHaveLength(2));
    expect(rows()[0]).toHaveTextContent('glossary.md · 5 words');
    expect(rows()[1]).toHaveTextContent('rules.csv · 1 word');
    // Who added it is said of saved files only
    expect(screen.queryByText(/added by/)).not.toBeInTheDocument();
    expect(draft.parts().map((p) => [p.kind, p.title, p.text])).toEqual([
      ['file', 'glossary.md', 'net sales means after discounts'],
      ['file', 'rules.csv', 'a,b'],
    ]);
    press('Remove glossary.md');
    press('Remove rules.csv');
    expect(screen.queryByRole('list', { name: 'Added to the context' })).not.toBeInTheDocument();
    expect(draft.parts()).toEqual([]);
  });

  it('says why a file was refused and still adds the others', async () => {
    const draft = createContextDraft();
    show(draft);
    await user().upload(picker(), [file('photo.png', 'x'), file('data.txt', 'a\u0000b'), file('ok.txt', 'fine')]);
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('photo.png was not added: only text files can be');
    expect(alert).toHaveTextContent('data.txt was not added: it is a binary file, not text.');
    expect(rows()).toHaveLength(1);
    expect(draft.parts()).toHaveLength(1);
  });

  it('takes the same file again after it was removed, and says when it is already there', async () => {
    const draft = createContextDraft();
    show(draft);
    const u = user();
    const same = file('a.md', 'text');
    await u.upload(picker(), same);
    await screen.findByRole('list', { name: 'Added to the context' });
    expect(picker().value).toBe('');
    await u.upload(picker(), same);
    expect(await screen.findByText('a.md is already added, with the same text.')).toBeInTheDocument();
    expect(rows()).toHaveLength(1);
    press('Remove a.md');
    await u.upload(picker(), same);
    await screen.findByRole('list', { name: 'Added to the context' });
    expect(rows()).toHaveLength(1);
    await u.upload(picker(), file('a.md', 'other text'));
    expect(await screen.findByText(/A file named a\.md is already added, so this one is a \(2\)\.md/)).toBeInTheDocument();
    expect(rows()).toHaveLength(2);
  });

  it('previews a very long text piece by piece', () => {
    const text = `${'A line of the context, long enough to count.\n\n'.repeat(3000)}THE VERY END`;
    const draft = draftOfText(text);
    show(draft);
    press('Preview');
    expect(preview()).not.toHaveTextContent('THE VERY END');
    let more = screen.queryByRole('button', { name: /Show more of the text/ });
    for (let i = 0; more && i < 20; i += 1) {
      fireEvent.click(more);
      more = screen.queryByRole('button', { name: /Show more of the text/ });
    }
    expect(preview()).toHaveTextContent('THE VERY END');
    expect(draft.text()).toBe(text);
  }, 60_000);
});
