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
  DEEP_RESEARCH_HINT,
  SCOPE_SEARCH_THRESHOLD,
  type AskComposerProps,
} from '../../../components/ask/AskComposer';
import { MODELS, GPT, OPUS, SONNET } from '../../helpers/models';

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

const MODES: AskComposerProps['modes'] = ['standard', 'deep_research'];
const plus = () => screen.getByRole('button', { name: 'Answer options' });
const tag = () => screen.getByRole('button', { name: 'Deep research is on. Turn it off' });
const noTag = () => expect(screen.queryByTestId('ask-mode-tag')).not.toBeInTheDocument();
const modelButton = (name: string) => screen.getByRole('button', { name: `Model: ${name}` });

async function chooseDeepResearch(user: ReturnType<typeof userEvent.setup>) {
  await user.click(plus());
  await user.click(await screen.findByRole('menuitemradio', { name: /^Deep research/ }));
  await waitFor(() => expect(screen.queryByRole('menuitemradio')).not.toBeInTheDocument());
}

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
    it.each([undefined, ['standard'] as const])('has no plus button without a choice of modes (%s)', (modes) => {
      setup({ modes: modes as AskComposerProps['modes'] });
      expect(screen.queryByRole('button', { name: 'Answer options' })).not.toBeInTheDocument();
      expect(screen.queryByText(DEEP_RESEARCH_HINT)).not.toBeInTheDocument();
    });

    it('submits standard when only one mode is offered', async () => {
      const { user, onSubmit } = setup({ modes: ['deep_research'] });
      await user.type(box(), 'hello');
      await user.click(screen.getByRole('button', { name: 'Ask' }));
      expect(onSubmit).toHaveBeenCalledWith({ text: 'hello', ontologyId: 'ont-1', mode: 'standard' });
    });

    it('shows nothing for Standard, and explains both modes in the menu', async () => {
      const { user } = setup({ modes: MODES });
      noTag();
      expect(screen.queryByText(DEEP_RESEARCH_HINT)).not.toBeInTheDocument();
      expect(box()).not.toHaveAccessibleDescription();

      await user.click(plus());
      const menu = await screen.findByRole('menu', { name: 'Answer options' });
      const items = within(menu).getAllByRole('menuitemradio');
      expect(items.map((i) => i.textContent)).toEqual([
        'StandardA direct answer, usually in seconds',
        'Deep researchA report with its evidence, takes a few minutes',
      ]);
      expect(items.map((i) => i.getAttribute('aria-checked'))).toEqual(['true', 'false']);
      expect(items[0]).toHaveAccessibleDescription('How to answer');
      expect(items[0]).toHaveFocus();
    });

    it('shows Deep research as a tag with its hint, submits it, then goes back to Standard', async () => {
      const { user, onSubmit } = setup({ modes: MODES });
      await chooseDeepResearch(user);
      expect(tag()).toHaveTextContent('Deep research');
      expect(box()).toHaveAccessibleDescription(DEEP_RESEARCH_HINT);

      await user.type(box(), '  Why did cost rise?  {Enter}');
      expect(onSubmit).toHaveBeenLastCalledWith({ text: 'Why did cost rise?', ontologyId: 'ont-1', mode: 'deep_research' });
      await waitFor(noTag);
      expect(screen.queryByText(DEEP_RESEARCH_HINT)).not.toBeInTheDocument();

      await user.type(box(), 'And in Q2?{Enter}');
      expect(onSubmit).toHaveBeenLastCalledWith({ text: 'And in Q2?', ontologyId: 'ont-1', mode: 'standard' });
    });

    it('the tag turns Deep research off and leaves the focus in the box', async () => {
      const { user } = setup({ modes: MODES });
      await chooseDeepResearch(user);
      await user.click(tag());
      noTag();
      expect(plus()).toHaveFocus();
    });

    it('chooses the mode from the keyboard', async () => {
      const { user } = setup({ modes: MODES });
      plus().focus();
      await user.keyboard('{Enter}');
      await screen.findByRole('menu', { name: 'Answer options' });
      await user.keyboard('{ArrowDown}{Enter}');
      expect(await screen.findByTestId('ask-mode-tag')).toBeInTheDocument();
      await waitFor(() => expect(plus()).toHaveFocus());
    });
  });

  describe('models', () => {
    const choice = (over: Partial<NonNullable<AskComposerProps['models']>> = {}) => ({ models: MODELS, selectedId: OPUS.id, onChange: vi.fn(), ...over });

    it.each([0, 1])('says nothing about models with %s of them', async (count) => {
      const { user } = setup({ modes: MODES, models: choice({ models: MODELS.slice(0, count) }) });
      expect(screen.queryByTestId('ask-model')).not.toBeInTheDocument();
      await user.click(plus());
      await screen.findByRole('menu', { name: 'Answer options' });
      expect(screen.queryByRole('menuitem', { name: /Model/ })).not.toBeInTheDocument();
    });

    it('names the model, and opens the list grouped by provider', async () => {
      const models = choice();
      const { user } = setup({ models });
      await user.click(modelButton('Claude Opus'));
      const menu = await screen.findByRole('menu', { name: 'Model' });
      const items = within(menu).getAllByRole('menuitemradio');
      expect(items.map((i) => i.textContent)).toEqual([
        'Claude SonnetDefaultBalanced, for everyday questions',
        'Claude OpusBest for hard analysis',
        'GPT',
      ]);
      expect(items.map((i) => i.getAttribute('aria-checked'))).toEqual(['false', 'true', 'false']);
      expect(items[0]).toHaveAccessibleDescription('Anthropic');
      expect(items[2]).toHaveAccessibleDescription('Azure OpenAI, East US');
      expect(items[1]).toHaveFocus();
      await user.click(items[2]);
      expect(models.onChange).toHaveBeenCalledWith(GPT);
      await waitFor(() => expect(screen.queryByRole('menu', { name: 'Model' })).not.toBeInTheDocument());
    });

    it('names the default one when the chosen one is not in the list', () => {
      setup({ models: choice({ selectedId: 'gone' }) });
      expect(modelButton('Claude Sonnet')).toBeInTheDocument();
    });

    it('goes through the list by keyboard: type-ahead, and Escape back to the button', async () => {
      const { user } = setup({ models: choice() });
      modelButton('Claude Opus').focus();
      await user.keyboard('{Enter}');
      await screen.findByRole('menu', { name: 'Model' });
      await user.keyboard('g');
      expect(screen.getByRole('menuitemradio', { name: /^GPT/ })).toHaveFocus();
      await user.keyboard('{Escape}');
      await waitFor(() => expect(modelButton('Claude Opus')).toHaveFocus());
    });

    it('opens the list beside the menu with the right arrow, and goes back with the left arrow or Escape', async () => {
      const models = choice();
      const { user } = setup({ modes: MODES, models });
      await user.click(plus());
      const row = await screen.findByRole('menuitem', { name: 'Model Claude Opus' });
      expect(row).toHaveAttribute('aria-haspopup', 'menu');
      for (const back of ['{ArrowLeft}', '{Escape}']) {
        await user.keyboard('{End}');
        expect(row).toHaveFocus();
        await user.keyboard('{ArrowRight}');
        await screen.findByRole('menu', { name: 'Model' });
        await user.keyboard(back);
        await waitFor(() => expect(screen.queryByRole('menu', { name: 'Model' })).not.toBeInTheDocument());
        expect(screen.getByRole('menu', { name: 'Answer options' })).toBeInTheDocument();
        expect(row).toHaveFocus();
      }
      await user.keyboard('{ArrowRight}');
      await screen.findByRole('menu', { name: 'Model' });
      await user.keyboard('{Home}{Enter}');
      expect(models.onChange).toHaveBeenCalledWith(SONNET);
      await waitFor(() => expect(screen.queryByRole('menu')).not.toBeInTheDocument());
      expect(plus()).toHaveFocus();
    });

    it('puts the list in the place of the menu in a window without room beside it', async () => {
      const width = window.innerWidth;
      window.innerWidth = 320;
      try {
        const { user } = setup({ modes: MODES, models: choice() });
        await user.click(plus());
        await user.click(await screen.findByRole('menuitem', { name: /^Model/ }));
        await screen.findByRole('menu', { name: 'Model' });
        expect(screen.getAllByRole('menu')).toHaveLength(1);
        expect(screen.getByRole('menuitemradio', { name: /^Claude Opus/ })).toHaveFocus();
        await user.keyboard('{Escape}');
        expect(await screen.findByRole('menu', { name: 'Answer options' })).toBeInTheDocument();
        await user.keyboard('{Escape}');
        await waitFor(() => expect(screen.queryByRole('menu')).not.toBeInTheDocument());
      } finally {
        window.innerWidth = width;
      }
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
      await chooseDeepResearch(user);
      await user.type(box(), 'q');
      await user.click(screen.getByRole('button', { name: 'Ask' }));
      await screen.findByRole('alert');
      expect(tag()).toBeInTheDocument();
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
    it('goes text, plus, scope, tag, model, Ask', async () => {
      const { user } = setup({ modes: MODES, models: { models: MODELS, selectedId: OPUS.id, onChange: vi.fn() }, value: 'q' });
      await chooseDeepResearch(user);
      await user.click(box());
      for (const next of [plus, scopeButton, tag, () => modelButton('Claude Opus'), () => screen.getByRole('button', { name: 'Ask' })]) {
        await user.tab();
        expect(next()).toHaveFocus();
      }
    });
  });

  describe('web search', () => {
    it('is a checkbox row that keeps the menu open', async () => {
      const onToggle = vi.fn();
      const { user } = setup({ webSearch: { checked: true, onToggle } });
      await user.click(plus());
      const row = await screen.findByRole('menuitemcheckbox', { name: 'Web search' });
      expect(row).toHaveAttribute('aria-checked', 'true');
      await user.click(row);
      expect(onToggle).toHaveBeenCalledTimes(1);
      expect(row).toBeInTheDocument();
    });

    it.each([
      ['the menu', false],
      ["the phone's sheet", true],
    ])('shows it off with its reason for a model without it, in %s', async (_name, isPhone) => {
      breakpoint.isPhone = isPhone;
      const onToggle = vi.fn();
      const { user } = setup({ modes: MODES, webSearch: { checked: true, unavailable: true, onToggle } });
      await user.click(plus());
      const row = await screen.findByRole('menuitemcheckbox', { name: 'Web search' });
      expect(row).toHaveAttribute('aria-checked', 'false');
      expect(row).toHaveAttribute('aria-disabled', 'true');
      expect(row).toHaveAccessibleDescription('Not available for this model');
      expect(row.querySelector('input[type="checkbox"]')).not.toBeChecked();
      // The keyboard still reaches the row, so its reason can be heard
      await user.keyboard('{End}');
      expect(row).toHaveFocus();
      await user.keyboard('{Enter}');
      expect(onToggle).not.toHaveBeenCalled();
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
        modes: MODES,
        models: { models: MODELS, selectedId: OPUS.id, onChange: vi.fn() },
      });
      expect(screen.getByText('No data is ready yet.')).toBeInTheDocument();
      expect(box()).toBeDisabled();
      expect(screen.getByRole('button', { name: 'Ask' })).toBeDisabled();
      expect(scopeButton()).toBeDisabled();
      expect(plus()).toBeDisabled();
      expect(modelButton('Claude Opus')).toBeDisabled();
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
      modes: MODES,
      models: { models: MODELS, selectedId: OPUS.id, onChange: vi.fn() },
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
        plus(),
        modelButton('Claude Opus'),
        screen.getByRole('button', { name: 'Stop generating' }),
      ]) {
        expect(controls).toContainElement(el);
      }
    });

    it('shrinks the scope label, never the plus button or Stop', () => {
      setup(docked);
      const scope = getComputedStyle(screen.getByTestId('ask-scope-label'));
      expect(scope.flexShrink).not.toBe('0');
      // It keeps a readable width
      expect(scope.minWidth).toBe('84px');
      expect(getComputedStyle(plus().closest('.ask-plus')!).flexShrink).toBe('0');
      expect(getComputedStyle(screen.getByRole('button', { name: 'Stop generating' })).flexShrink).toBe('0');
    });

    it('sizes itself by its own width, not the window', () => {
      setup(docked);
      const css = Array.from(document.querySelectorAll('style'))
        .map((el) => el.textContent ?? '')
        .concat(Array.from(document.styleSheets).flatMap((sh) => Array.from(sh.cssRules).map((r) => r.cssText)))
        .join('\n');
      expect(css).toMatch(/container-type:\s*inline-size/);
      expect(css).toMatch(/@container \(min-width: 700px\)/);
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

    it('opens a sheet with the modes, and the models on its second page', async () => {
      const onChange = vi.fn();
      const { user } = setup({ modes: MODES, models: { models: MODELS, selectedId: OPUS.id, onChange } });
      await user.click(plus());
      const sheet = await screen.findByRole('dialog', { name: 'Answer options' });
      expect(within(sheet).getAllByRole('menuitemradio')).toHaveLength(2);
      expect(within(sheet).getByRole('menuitemradio', { name: /^Standard/ })).toHaveFocus();

      await user.click(within(sheet).getByRole('menuitem', { name: /^Model/ }));
      expect(await screen.findByRole('dialog', { name: 'Model' })).toBe(sheet);
      expect(within(sheet).getByRole('menuitemradio', { name: /^Claude Opus/ })).toHaveFocus();
      await user.click(within(sheet).getByRole('button', { name: 'Back to the answer options' }));
      expect(await screen.findByRole('dialog', { name: 'Answer options' })).toBe(sheet);

      await user.click(within(sheet).getByRole('menuitem', { name: /^Model/ }));
      await user.click(within(sheet).getByRole('menuitemradio', { name: /^GPT/ }));
      expect(onChange).toHaveBeenCalledWith(GPT);
      await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    });

    it('opens the models from the name in the box, and closes with the X', async () => {
      const { user } = setup({ models: { models: MODELS, selectedId: OPUS.id, onChange: vi.fn() } });
      await user.click(modelButton('Claude Opus'));
      const sheet = await screen.findByRole('dialog', { name: 'Model' });
      await user.click(within(sheet).getByRole('button', { name: 'Close' }));
      await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    });

    it('sends the mode chosen in the sheet; the tag is outside the row of controls', async () => {
      const { user, onSubmit } = setup({ modes: MODES });
      await chooseDeepResearch(user);
      expect(screen.getByTestId('ask-controls')).not.toContainElement(tag());
      await user.type(box(), 'q');
      await user.click(screen.getByRole('button', { name: 'Ask' }));
      expect(onSubmit).toHaveBeenCalledWith({ text: 'q', ontologyId: 'ont-1', mode: 'deep_research' });
    });

    it('keeps the controls on one row: the names shorten, the scope keeps 84 px', () => {
      setup({ models: { models: MODELS, selectedId: OPUS.id, onChange: vi.fn() } });
      expect(getComputedStyle(screen.getByTestId('ask-controls')).flexWrap).toBe('nowrap');
      expect(getComputedStyle(screen.getByTestId('ask-scope')).minWidth).toBe('84px');
      expect(getComputedStyle(screen.getByTestId('ask-model')).minWidth).toMatch(/^0(px)?$/);
    });

    it('opens the scope menu', async () => {
      const { user, onOntologyChange } = setup();
      await user.click(scopeButton());
      await user.click(await screen.findByRole('menuitemradio', { name: 'Inventory DB' }));
      expect(onOntologyChange).toHaveBeenCalledWith('ont-2');
    });
  });

  describe('source', () => {
    it.each(['AskComposer.tsx', 'AnswerOptions.tsx'])('uses no hex colours in %s', (name) => {
      const file = resolve(__dirname, '../../../components/ask', name);
      const code = readFileSync(file, 'utf8')
        .replace(/\/\*[\s\S]*?\*\//g, '')
        .replace(/^\s*\/\/.*$/gm, '');
      expect(code.match(/#[0-9a-fA-F]{6}\b|#[0-9a-fA-F]{3}\b/g)).toBeNull();
    });
  });
});
