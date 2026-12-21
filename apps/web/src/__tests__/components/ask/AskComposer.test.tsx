/**
 * AskComposer (epic #397, HOME.3). `useBreakpoint` is mocked to switch between
 * the desktop and phone layouts.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { render } from '../../utils/test-utils';

const breakpoint = vi.hoisted(() => ({ isPhone: false }));
vi.mock('../../../ui', async () => {
  const actual = await vi.importActual<typeof import('../../../ui')>('../../../ui');
  return {
    ...actual,
    useBreakpoint: () => ({
      isPhone: breakpoint.isPhone,
      isTablet: false,
      isDesktop: !breakpoint.isPhone,
    }),
  };
});

import {
  AskComposer,
  MODE_HINT,
  MODE_LABEL,
  SCOPE_SEARCH_THRESHOLD,
  type AskComposerProps,
} from '../../../components/ask/AskComposer';

const TWO = [
  { id: 'ont-1', name: 'Sales DB' },
  { id: 'ont-2', name: 'Inventory DB' },
];

function many(n: number) {
  return Array.from({ length: n }, (_, i) => ({ id: `o-${i}`, name: `Dataset ${i}` }));
}

function setup(props: Partial<AskComposerProps> = {}) {
  const onSubmit = vi.fn<AskComposerProps['onSubmit']>();
  const onOntologyChange = vi.fn();
  const utils = render(
    <AskComposer
      variant="hero"
      onSubmit={onSubmit}
      ontologies={TWO}
      ontologyId="ont-1"
      onOntologyChange={onOntologyChange}
      {...props}
    />,
  );
  return { onSubmit, onOntologyChange, user: userEvent.setup(), ...utils };
}

const box = () => screen.getByRole('textbox', { name: 'Your question' });
const scopeButton = () => screen.getByRole('button', { name: 'Change the data this question is asked of' });

describe('AskComposer', () => {
  beforeEach(() => {
    breakpoint.isPhone = false;
  });

  describe('variants', () => {
    it.each(['hero', 'docked'] as const)('renders the %s variant', (variant) => {
      setup({ variant });
      expect(screen.getByTestId('ask-composer')).toHaveAttribute('data-variant', variant);
      expect(box()).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Ask' })).toBeInTheDocument();
    });

    it('shows the scope as "Asking {name}"', () => {
      setup();
      expect(screen.getByTestId('ask-scope')).toHaveTextContent('Asking Sales DB');
    });
  });

  describe('modes', () => {
    it('renders no mode control without modes', () => {
      setup();
      expect(screen.queryByRole('group', { name: 'Answer mode' })).not.toBeInTheDocument();
      expect(screen.queryByText(MODE_HINT.standard)).not.toBeInTheDocument();
    });

    it('renders no mode control with a single mode', () => {
      setup({ modes: ['standard'] });
      expect(screen.queryByRole('group', { name: 'Answer mode' })).not.toBeInTheDocument();
    });

    it('submits standard when only one mode is offered', async () => {
      const { user, onSubmit } = setup({ modes: ['deep_research'] });
      await user.type(box(), 'hello');
      await user.click(screen.getByRole('button', { name: 'Ask' }));
      expect(onSubmit).toHaveBeenCalledWith({ text: 'hello', ontologyId: 'ont-1', mode: 'standard' });
    });

    it('renders the toggle with Standard pressed and its hint when both modes exist', () => {
      setup({ modes: ['standard', 'deep_research'] });
      const group = screen.getByRole('group', { name: 'Answer mode' });
      expect(within(group).getByRole('button', { name: MODE_LABEL.standard })).toHaveAttribute('aria-pressed', 'true');
      expect(within(group).getByRole('button', { name: MODE_LABEL.deep_research })).toHaveAttribute('aria-pressed', 'false');
      expect(screen.getByText(MODE_HINT.standard)).toBeInTheDocument();
    });

    it('switches the hint and submits the chosen mode, then resets to Standard', async () => {
      const { user, onSubmit } = setup({ modes: ['standard', 'deep_research'] });
      await user.click(screen.getByRole('button', { name: MODE_LABEL.deep_research }));
      expect(screen.getByText(MODE_HINT.deep_research)).toBeInTheDocument();

      await user.type(box(), '  why did revenue fall  ');
      await user.click(screen.getByRole('button', { name: 'Ask' }));

      expect(onSubmit).toHaveBeenCalledWith({
        text: 'why did revenue fall',
        ontologyId: 'ont-1',
        mode: 'deep_research',
      });
      await waitFor(() =>
        expect(screen.getByRole('button', { name: MODE_LABEL.standard })).toHaveAttribute('aria-pressed', 'true'),
      );
      expect(screen.getByText(MODE_HINT.standard)).toBeInTheDocument();
    });

    // Ported from #349's toggle in ChatInput (HOME.10)
    it('sends Standard for the next question after a Deep research one (Enter)', async () => {
      const { user, onSubmit } = setup({ modes: ['standard', 'deep_research'] });
      await user.click(screen.getByRole('button', { name: MODE_LABEL.deep_research }));
      await user.type(box(), 'Why did cost rise?{Enter}');
      expect(onSubmit).toHaveBeenLastCalledWith({ text: 'Why did cost rise?', ontologyId: 'ont-1', mode: 'deep_research' });
      await waitFor(() =>
        expect(screen.getByRole('button', { name: MODE_LABEL.standard })).toHaveAttribute('aria-pressed', 'true'),
      );
      await user.type(box(), 'And in Q2?{Enter}');
      expect(onSubmit).toHaveBeenLastCalledWith({ text: 'And in Q2?', ontologyId: 'ont-1', mode: 'standard' });
    });

    it('chooses the mode from the keyboard', async () => {
      const { user } = setup({ modes: ['standard', 'deep_research'] });
      screen.getByRole('button', { name: MODE_LABEL.deep_research }).focus();
      await user.keyboard('{Enter}');
      expect(screen.getByRole('button', { name: MODE_LABEL.deep_research })).toHaveAttribute('aria-pressed', 'true');
      expect(box()).toHaveAccessibleDescription(MODE_HINT.deep_research);
    });
  });

  describe('inputRef', () => {
    it('hands the text area to the page, which can focus it', () => {
      const ref = { current: null as HTMLTextAreaElement | null };
      setup({ inputRef: ref });
      expect(ref.current).toBe(box());
      ref.current?.focus();
      expect(box()).toHaveFocus();
    });
  });

  describe('submitting', () => {
    it('submits trimmed text on Enter and clears an uncontrolled box', async () => {
      const { user, onSubmit } = setup();
      await user.type(box(), '  top customers {Enter}');
      expect(onSubmit).toHaveBeenCalledTimes(1);
      expect(onSubmit).toHaveBeenCalledWith({ text: 'top customers', ontologyId: 'ont-1', mode: 'standard' });
      expect(box()).toHaveValue('');
    });

    it('Shift+Enter inserts a newline and does not submit', async () => {
      const { user, onSubmit } = setup();
      await user.type(box(), 'line one{Shift>}{Enter}{/Shift}line two');
      expect(onSubmit).not.toHaveBeenCalled();
      expect(box()).toHaveValue('line one\nline two');
    });

    it('does not submit blank text on Enter', async () => {
      const { user, onSubmit } = setup();
      await user.type(box(), '   {Enter}');
      expect(onSubmit).not.toHaveBeenCalled();
    });

    it('keeps a controlled value and reports changes', async () => {
      const onChange = vi.fn();
      const { user, onSubmit } = setup({ value: 'seeded', onChange });
      expect(box()).toHaveValue('seeded');
      await user.type(box(), 'x');
      expect(onChange).toHaveBeenCalledWith('seededx');
      await user.click(screen.getByRole('button', { name: 'Ask' }));
      expect(onSubmit).toHaveBeenCalledWith({ text: 'seeded', ontologyId: 'ont-1', mode: 'standard' });
      expect(box()).toHaveValue('seeded');
    });

    it('keeps the text and shows an error with a working retry when onSubmit rejects', async () => {
      const onSubmit = vi
        .fn<AskComposerProps['onSubmit']>()
        .mockRejectedValueOnce(new Error('Boom'))
        .mockResolvedValueOnce(undefined);
      const { user } = setup({ onSubmit });
      await user.type(box(), 'my question');
      await user.click(screen.getByRole('button', { name: 'Ask' }));

      const alert = await screen.findByRole('alert');
      expect(alert).toHaveTextContent('Boom');
      expect(box()).toHaveValue('my question');

      await user.click(within(alert).getByRole('button', { name: 'Try again' }));
      await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(2));
      expect(onSubmit).toHaveBeenLastCalledWith({ text: 'my question', ontologyId: 'ont-1', mode: 'standard' });
      await waitFor(() => expect(box()).toHaveValue(''));
      expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    });

    it('keeps the selected mode when the submit is rejected', async () => {
      const onSubmit = vi.fn<AskComposerProps['onSubmit']>().mockRejectedValue(new Error('nope'));
      const { user } = setup({ onSubmit, modes: ['standard', 'deep_research'] });
      await user.click(screen.getByRole('button', { name: MODE_LABEL.deep_research }));
      await user.type(box(), 'q');
      await user.click(screen.getByRole('button', { name: 'Ask' }));
      await screen.findByRole('alert');
      expect(screen.getByRole('button', { name: MODE_LABEL.deep_research })).toHaveAttribute('aria-pressed', 'true');
    });
  });

  describe('scope', () => {
    it('shows a plain label with one ontology', () => {
      setup({ ontologies: [TWO[0]] });
      expect(screen.getByTestId('ask-scope-label')).toHaveTextContent('Sales DB');
      expect(screen.queryByTestId('ask-scope')).not.toBeInTheDocument();
    });

    it('shows a plain label when scopeLocked', async () => {
      const { user } = setup({ scopeLocked: true });
      expect(screen.getByTestId('ask-scope-label')).toBeInTheDocument();
      await user.click(screen.getByTestId('ask-scope-label'));
      expect(screen.queryByRole('menu')).not.toBeInTheDocument();
      expect(screen.queryByRole('menuitemradio')).not.toBeInTheDocument();
    });

    it('shows a plain label without onOntologyChange', () => {
      setup({ onOntologyChange: undefined });
      expect(screen.getByTestId('ask-scope-label')).toBeInTheDocument();
      expect(screen.queryByTestId('ask-scope')).not.toBeInTheDocument();
    });

    it('opens a menu of radio items and changes the scope', async () => {
      const { user, onOntologyChange } = setup();
      await user.click(scopeButton());
      const menu = await screen.findByRole('menu', { name: 'Data to ask' });
      const items = within(menu).getAllByRole('menuitemradio');
      expect(items).toHaveLength(2);
      expect(items[0]).toHaveAttribute('aria-checked', 'true');
      expect(items[1]).toHaveAttribute('aria-checked', 'false');
      expect(screen.queryByRole('textbox', { name: 'Search data' })).not.toBeInTheDocument();

      await user.click(items[1]);
      expect(onOntologyChange).toHaveBeenCalledWith('ont-2');
      await waitFor(() => expect(screen.queryByRole('menu', { name: 'Data to ask' })).not.toBeInTheDocument());
    });

    it(`has no search at ${SCOPE_SEARCH_THRESHOLD} ontologies`, async () => {
      const { user } = setup({ ontologies: many(SCOPE_SEARCH_THRESHOLD), ontologyId: 'o-0' });
      await user.click(scopeButton());
      await screen.findByRole('menu', { name: 'Data to ask' });
      expect(screen.queryByRole('textbox', { name: 'Search data' })).not.toBeInTheDocument();
    });

    it(`filters with a search field above ${SCOPE_SEARCH_THRESHOLD} ontologies`, async () => {
      const { user } = setup({ ontologies: many(SCOPE_SEARCH_THRESHOLD + 2), ontologyId: 'o-0' });
      await user.click(scopeButton());
      const search = await screen.findByRole('textbox', { name: 'Search data' });
      expect(screen.getAllByRole('menuitemradio')).toHaveLength(SCOPE_SEARCH_THRESHOLD + 2);

      await user.type(search, 'dataset 9');
      expect(screen.getAllByRole('menuitemradio')).toHaveLength(1);
      expect(screen.getByRole('menuitemradio', { name: 'Dataset 9' })).toBeInTheDocument();

      await user.clear(search);
      await user.type(search, 'zzz');
      expect(screen.queryAllByRole('menuitemradio')).toHaveLength(0);
      expect(screen.getByText('No data matches')).toBeInTheDocument();
    });
  });

  describe('tab order', () => {
    it('goes text, scope, mode, options, Ask', async () => {
      const { user } = setup({
        modes: ['standard', 'deep_research'],
        options: <span>Model selector</span>,
        value: 'q',
      });
      await user.click(box());
      expect(box()).toHaveFocus();
      await user.tab();
      expect(scopeButton()).toHaveFocus();
      await user.tab();
      expect(screen.getByRole('button', { name: MODE_LABEL.standard })).toHaveFocus();
      await user.tab();
      expect(screen.getByRole('button', { name: MODE_LABEL.deep_research })).toHaveFocus();
      await user.tab();
      expect(screen.getByRole('button', { name: 'More options' })).toHaveFocus();
      await user.tab();
      expect(screen.getByRole('button', { name: 'Ask' })).toHaveFocus();
    });
  });

  describe('options', () => {
    it('is hidden when there are no options', () => {
      setup();
      expect(screen.queryByRole('button', { name: 'More options' })).not.toBeInTheDocument();
    });

    it('is hidden for empty options values', () => {
      setup({ options: null });
      expect(screen.queryByRole('button', { name: 'More options' })).not.toBeInTheDocument();
    });

    it('opens a dialog with the options', async () => {
      const { user } = setup({ options: <span>Model selector</span> });
      await user.click(screen.getByRole('button', { name: 'More options' }));
      const dialog = await screen.findByRole('dialog', { name: 'More options' });
      expect(within(dialog).getByText('Model selector')).toBeInTheDocument();
    });
  });

  describe('disabled states', () => {
    it('disables Ask for blank text and enables it with text', async () => {
      const { user } = setup();
      const ask = screen.getByRole('button', { name: 'Ask' });
      expect(ask).toBeDisabled();
      await user.type(box(), '   ');
      expect(ask).toBeDisabled();
      await user.type(box(), 'x');
      expect(ask).toBeEnabled();
    });

    it('disables Ask without an ontology and does not submit', async () => {
      const { user, onSubmit } = setup({ ontologyId: null });
      await user.type(box(), 'x{Enter}');
      expect(screen.getByRole('button', { name: 'Ask' })).toBeDisabled();
      expect(onSubmit).not.toHaveBeenCalled();
    });

    it('disables everything and shows the reason when disabled', async () => {
      const { user, onSubmit } = setup({
        disabled: true,
        disabledReason: 'No data is ready yet.',
        value: 'q',
        modes: ['standard', 'deep_research'],
        options: <span>opt</span>,
      });
      expect(screen.getByText('No data is ready yet.')).toBeInTheDocument();
      expect(box()).toBeDisabled();
      expect(screen.getByRole('button', { name: 'Ask' })).toBeDisabled();
      expect(scopeButton()).toBeDisabled();
      expect(screen.getByRole('button', { name: 'More options' })).toBeDisabled();
      await user.type(box(), '{Enter}');
      expect(onSubmit).not.toHaveBeenCalled();
    });

    it('does not show the reason when not disabled', () => {
      setup({ disabledReason: 'No data is ready yet.' });
      expect(screen.queryByText('No data is ready yet.')).not.toBeInTheDocument();
    });
  });

  describe('busy', () => {
    it('shows Stop in place of Ask and calls onStop', async () => {
      const onStop = vi.fn();
      const { user } = setup({ busy: true, onStop, value: 'q' });
      expect(screen.queryByRole('button', { name: 'Ask' })).not.toBeInTheDocument();
      await user.click(screen.getByRole('button', { name: 'Stop generating' }));
      expect(onStop).toHaveBeenCalledTimes(1);
    });

    it('does not submit while busy without a stop handler', async () => {
      const { onSubmit } = setup({ busy: true, value: 'q' });
      expect(screen.getByRole('button', { name: 'Ask' })).toBeDisabled();
      expect(onSubmit).not.toHaveBeenCalled();
    });
  });

  // #479: the Stop button left the box when the chat column narrowed. jsdom has no
  // layout, so this pins the rules the fix rests on; the screenshots show the result.
  describe('narrow column (#479)', () => {
    const docked: Partial<AskComposerProps> = {
      variant: 'docked',
      scopeLocked: true,
      modes: ['standard', 'deep_research'],
      options: <span>opts</span>,
      busy: true,
      onStop: vi.fn(),
    };

    it('lets the controls row shrink and keeps every control inside it', () => {
      setup(docked);
      const controls = screen.getByTestId('ask-controls');
      const style = getComputedStyle(controls);
      expect(style.flexShrink).not.toBe('0');
      expect(style.minWidth).toMatch(/^0(px)?$/);
      for (const el of [
        screen.getByTestId('ask-scope-label'),
        screen.getByRole('group', { name: 'Answer mode' }),
        screen.getByRole('button', { name: 'More options' }),
        screen.getByRole('button', { name: 'Stop generating' }),
      ]) {
        expect(controls).toContainElement(el);
      }
    });

    it('shrinks the scope label, never the mode switch or Stop', () => {
      setup(docked);
      const scope = getComputedStyle(screen.getByTestId('ask-scope-label'));
      expect(scope.flexShrink).toBe('1');
      expect(scope.minWidth).toMatch(/^0(px)?$/);
      expect(getComputedStyle(screen.getByRole('group', { name: 'Answer mode' })).flexShrink).toBe('0');
      expect(getComputedStyle(screen.getByRole('button', { name: 'Stop generating' })).flexShrink).toBe('0');
    });

    it('sizes itself by its own width, not the window', () => {
      setup(docked);
      const css = Array.from(document.querySelectorAll('style'))
        .map((el) => el.textContent ?? '')
        .concat(Array.from(document.styleSheets).flatMap((sh) => Array.from(sh.cssRules).map((r) => r.cssText)))
        .join('\n');
      expect(css).toMatch(/container-type:\s*inline-size/);
      expect(css).toMatch(/@container \(min-width: 760px\)/);
    });
  });

  describe('phone', () => {
    beforeEach(() => {
      breakpoint.isPhone = true;
    });

    it('renders an icon Ask button named "Ask" and shows the scope without "Asking"', async () => {
      const { user, onSubmit } = setup({ variant: 'docked' });
      expect(screen.getByRole('button', { name: 'Ask' })).toBeDisabled();
      expect(screen.getByTestId('ask-scope')).toHaveTextContent('Sales DB');
      expect(screen.getByTestId('ask-scope')).not.toHaveTextContent('Asking');
      await user.type(box(), 'hi');
      await user.click(screen.getByRole('button', { name: 'Ask' }));
      expect(onSubmit).toHaveBeenCalledWith({ text: 'hi', ontologyId: 'ont-1', mode: 'standard' });
    });

    it('shows Stop as an icon button when busy', () => {
      setup({ busy: true, onStop: vi.fn() });
      expect(screen.getByRole('button', { name: 'Stop generating' })).toBeInTheDocument();
    });

    it('replaces the mode toggle with a compact menu', async () => {
      const { user, onSubmit } = setup({ modes: ['standard', 'deep_research'] });
      expect(screen.queryByRole('group', { name: 'Answer mode' })).not.toBeInTheDocument();

      await user.click(screen.getByRole('button', { name: 'Answer mode: Standard' }));
      const items = await screen.findAllByRole('menuitemradio');
      expect(items.map((i) => i.textContent)).toEqual([MODE_LABEL.standard, MODE_LABEL.deep_research]);
      await user.click(items[1]);

      expect(await screen.findByRole('button', { name: 'Answer mode: Deep research' })).toBeInTheDocument();
      expect(screen.getByText(MODE_HINT.deep_research)).toBeInTheDocument();

      await user.type(box(), 'q');
      await user.click(screen.getByRole('button', { name: 'Ask' }));
      expect(onSubmit).toHaveBeenCalledWith({ text: 'q', ontologyId: 'ont-1', mode: 'deep_research' });
      expect(await screen.findByRole('button', { name: 'Answer mode: Standard' })).toBeInTheDocument();
    });

    it('opens the scope menu and the options dialog', async () => {
      const { user, onOntologyChange } = setup({ options: <span>Model selector</span> });
      await user.click(scopeButton());
      await user.click(await screen.findByRole('menuitemradio', { name: 'Inventory DB' }));
      expect(onOntologyChange).toHaveBeenCalledWith('ont-2');

      await user.click(screen.getByRole('button', { name: 'More options' }));
      const dialog = await screen.findByRole('dialog', { name: 'More options' });
      expect(within(dialog).getByText('Model selector')).toBeInTheDocument();
    });

    it('hides options when empty', () => {
      setup();
      expect(screen.queryByRole('button', { name: 'More options' })).not.toBeInTheDocument();
    });
  });

  describe('source', () => {
    it('uses no hex colours in AskComposer.tsx', () => {
      const file = resolve(__dirname, '../../../components/ask/AskComposer.tsx');
      const code = readFileSync(file, 'utf8')
        .replace(/\/\*[\s\S]*?\*\//g, '')
        .replace(/^\s*\/\/.*$/gm, '');
      expect(code.match(/#[0-9a-fA-F]{6}\b|#[0-9a-fA-F]{3}\b/g)).toBeNull();
    });
  });
});
