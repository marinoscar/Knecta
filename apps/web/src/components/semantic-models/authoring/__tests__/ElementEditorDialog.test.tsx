/**
 * The shared shell on its own hooks (`runCheck`, `write`, `apply`,
 * `beforeSave`), as the dataset and metric editors use it.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent, { type UserEvent } from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';

vi.mock('@uiw/react-codemirror', () => ({
  default: ({ value, onChange, readOnly }: { value: string; onChange?: (v: string) => void; readOnly?: boolean }) => (
    <textarea data-testid="code" value={value} readOnly={readOnly} onChange={(e) => onChange?.(e.target.value)} />
  ),
}));
vi.mock('@codemirror/lang-yaml', () => ({ yaml: () => [] }));

import { server } from '../../../../__tests__/mocks/server';
import { render } from '../../../../__tests__/utils/test-utils';
import { mockViewportWidth } from '../../../../__tests__/utils/viewport';
import { ApiError } from '../../../../services/api';
import type { ModelElement } from '../../../../services/semanticModelElements';
import type { CheckElementResult } from '../../../../services/semanticModelAuthoring';
import { ElementEditorDialog } from '../ElementEditorDialog';
import { RELOAD_TIMEOUT_MS, useElementEditor, type ElementEditorOptions } from '../useElementEditor';

const PASSED: CheckElementResult = { valid: true, problems: [], documentProblems: [], warnings: [], check: { status: 'passed', reasonCode: null, evidence: {} } };
const stored = { id: 'e1', kind: 'metric', key: 'total', name: 'total', reviewStatus: 'needs_review', checkStatus: 'not_checked' } as ModelElement;

type Over = Partial<ElementEditorOptions> & { side?: React.ReactNode };

const spies = { onSaved: vi.fn(), onClose: vi.fn(), onReload: vi.fn() };

function Harness({ side, modelVersion = 4, ...over }: Over) {
  const editor = useElementEditor({
    modelId: 'm',
    modelVersion,
    kind: 'metric',
    element: null,
    initialFragment: { name: 'total', description: '' },
    canWrite: true,
    fallbackName: 'the new metric',
    ...spies,
    ...over,
  });
  return (
    <ElementEditorDialog
      editor={editor}
      title="New metric"
      subtitle="of orders"
      side={side}
      notCheckedHint="Check runs the formula."
      form={
        <label>
          Description
          <input
            value={String(editor.fragment.description ?? '')}
            disabled={editor.readOnly}
            onChange={(e) => editor.update((f) => ({ ...f, description: e.target.value }))}
          />
        </label>
      }
    />
  );
}

const dialog = () => screen.getByRole('dialog', { name: 'New metric' });
const btn = (name: string) => within(dialog()).getByRole('button', { name });
const description = () => within(dialog()).getByLabelText('Description');
const announced = (text: RegExp) => expect(within(dialog()).getByText(text).closest('[aria-live="polite"]')).not.toBeNull();
const written = (version: number) => ({ modelVersion: version + 1, element: { ...stored, checkStatus: 'passed' } as ModelElement });

const STALE = () => new ApiError('stale', 409, 'MODEL_VERSION_STALE');

/** `GET elements/e1` after someone else's change; the row carries no name, as the API answers. */
const serveStored = (fragment: unknown, row: Record<string, unknown> = {}, modelVersion = 5) => {
  const { name: _name, ...rest } = stored;
  server.use(
    http.get('*/api/semantic-models/m/elements/e1', () =>
      HttpResponse.json({ data: { ...rest, inModel: true, evidence: {}, reasonCode: null, regeneratedProposal: null, ...row, fragment, modelVersion } }),
    ),
  );
};

/** Types into a stored metric, gets a 409 on Save and presses `answer`; then the page loads version 5. */
async function staleThen(user: UserEvent, answer: 'Reload' | 'Keep my draft', over: Over = {}) {
  const write = vi.fn().mockRejectedValueOnce(STALE()).mockImplementation(async (_f, v: number) => written(v));
  const props = { element: stored, write, initialFragment: { name: 'total', description: 'old' }, ...over };
  const view = render(<Harness {...props} />);
  await user.type(description(), ' mine');
  await user.click(btn('Save'));
  await user.click(within(await within(dialog()).findByRole('alert')).getByRole('button', { name: answer }));
  expect(spies.onReload).toHaveBeenCalled();
  // What a caller does that looks the element up by its old name: the opening fragment on the new version
  view.rerender(<Harness {...props} modelVersion={5} />);
  return { write, view, props };
}

beforeEach(() => Object.values(spies).forEach((s) => s.mockReset()));

describe('ElementEditorDialog (shell)', () => {
  it('has labelled tabs and panels, takes focus, and shows chips and the hint', async () => {
    const user = userEvent.setup();
    render(<Harness />);
    // The focus trap holds focus inside the modal
    await waitFor(() => expect(dialog().closest('.MuiDialog-root')!.contains(document.activeElement)).toBe(true));
    expect(within(dialog()).getByRole('tabpanel', { name: 'Form' })).toBeInTheDocument();
    expect(within(dialog()).getByText('Not checked')).toBeInTheDocument();
    expect(within(dialog()).getByText('of orders')).toBeInTheDocument();
    announced(/Check runs the formula/);
    await user.click(within(dialog()).getByRole('tab', { name: 'YAML' }));
    expect(within(dialog()).getByRole('tabpanel', { name: 'YAML' })).toBeInTheDocument();
  });

  it('enables Save and accept only after a passed check of the draft on screen', async () => {
    const user = userEvent.setup();
    const runCheck = vi.fn().mockResolvedValue(PASSED);
    render(<Harness runCheck={runCheck} />);
    expect(btn('Save and accept')).toBeDisabled();
    await user.click(btn('Check'));
    await waitFor(() => expect(btn('Save and accept')).toBeEnabled());
    expect(runCheck).toHaveBeenCalledWith({ name: 'total', description: '' }, { run: true, modelVersion: 4 });
    announced(/The check passed on this draft/);
    await user.type(description(), 'x');
    expect(btn('Save and accept')).toBeDisabled();
    expect(within(dialog()).getByText('Not checked')).toBeInTheDocument();
  });

  it('drops the answer of a check whose draft changed meanwhile', async () => {
    const user = userEvent.setup();
    let answer!: (r: CheckElementResult) => void;
    render(<Harness runCheck={() => new Promise<CheckElementResult>((r) => (answer = r))} />);
    await user.click(btn('Check'));
    announced(/Checking the draft/);
    await user.type(description(), 'x');
    answer(PASSED);
    await new Promise((r) => setTimeout(r, 20));
    expect(btn('Save and accept')).toBeDisabled();
    expect(btn('Check')).toBeEnabled();
  });

  it('writes through `write` with the version it opened on, even when a newer one arrives', async () => {
    const user = userEvent.setup();
    const write = vi.fn(async (_f, v: number) => ({ modelVersion: v + 1, element: { ...stored, kind: 'dataset' } as ModelElement }));
    const view = render(<Harness write={write} />);
    view.rerender(<Harness write={write} modelVersion={9} />);
    await user.click(btn('Save'));
    await waitFor(() => expect(spies.onSaved).toHaveBeenCalled());
    expect(write).toHaveBeenCalledWith({ name: 'total', description: '' }, 4);
    expect(spies.onSaved.mock.calls[0][0]).toMatchObject({ stored: true, complete: true, message: 'total saved' });
  });

  it('stops before the write when `beforeSave` says no, and shows what it throws', async () => {
    const user = userEvent.setup();
    const write = vi.fn(async (_f, v: number) => written(v));
    const beforeSave = vi.fn().mockResolvedValueOnce(false).mockRejectedValueOnce(new ApiError('Rename refused', 400));
    render(<Harness write={write} beforeSave={beforeSave} />);
    await user.click(btn('Save'));
    await waitFor(() => expect(btn('Save')).toBeEnabled());
    await user.click(btn('Save'));
    expect(await within(dialog()).findByRole('alert')).toHaveTextContent('Rename refused');
    expect(write).not.toHaveBeenCalled();
    expect(spies.onSaved).not.toHaveBeenCalled();
    await user.click(within(within(dialog()).getByRole('alert')).getByRole('button', { name: 'Close' }));
    expect(within(dialog()).queryByRole('alert')).not.toBeInTheDocument();
  });

  it('admits it cannot tell whether a write that got no answer was stored', async () => {
    const user = userEvent.setup();
    render(<Harness write={async () => Promise.reject(new TypeError('network'))} />);
    await user.click(btn('Save'));
    expect(await within(dialog()).findByRole('alert')).toHaveTextContent('cannot tell whether the change was saved');
  });

  it('places the problems of a refused write (422) once, and blocks Save until the draft changes', async () => {
    const user = userEvent.setup();
    const details = { problems: [{ pointer: '/name', message: 'name is taken' }], fatalIssues: ['name is taken'] };
    render(<Harness write={async () => Promise.reject(new ApiError('invalid', 422, 'MODEL_INVALID', details))} />);
    await user.click(btn('Save'));
    const alert = await within(dialog()).findByRole('alert');
    expect(within(alert).getAllByRole('listitem').map((i) => i.textContent)).toEqual(['/name: name is taken']);
    expect(btn('Save')).toBeDisabled();
    announced(/Fix the problem to save/);
    await user.type(description(), 'x');
    expect(btn('Save')).toBeEnabled();
  });

  it('after a 409 blocks Save and Check, and "Keep my draft" saves the draft over the new version', async () => {
    const user = userEvent.setup();
    serveStored({ name: 'total', description: 'theirs' });
    const write = vi.fn().mockRejectedValueOnce(STALE()).mockImplementation(async (_f, v: number) => written(v));
    const props = { element: stored, write, initialFragment: { name: 'total', description: 'old' } };
    const view = render(<Harness {...props} />);
    await user.type(description(), ' mine');
    await user.click(btn('Save'));
    const alert = await within(dialog()).findByRole('alert');
    expect(alert).toHaveTextContent('Someone changed this model');
    expect(btn('Save')).toBeDisabled();
    expect(btn('Check')).toBeDisabled();
    await user.click(within(alert).getByRole('button', { name: 'Keep my draft' }));
    expect(spies.onReload).toHaveBeenCalled();
    view.rerender(<Harness {...props} modelVersion={5} />);
    await waitFor(() => expect(within(dialog()).queryByRole('alert')).not.toBeInTheDocument());
    expect(description()).toHaveValue('old mine');
    await user.click(btn('Save'));
    await waitFor(() => expect(write).toHaveBeenLastCalledWith({ name: 'total', description: 'old mine' }, 5));
  });

  it('scrolls what blocks a save into view, once, and not for a draft that is fine', async () => {
    const user = userEvent.setup();
    const scroll = vi.fn();
    const before = Element.prototype.scrollIntoView;
    Element.prototype.scrollIntoView = scroll;
    try {
      const write = vi.fn().mockRejectedValue(STALE());
      render(<Harness element={stored} write={write} initialFragment={{ name: 'total', description: 'old' }} />);
      await user.type(description(), ' mine');
      expect(scroll).not.toHaveBeenCalled();
      await user.click(btn('Save'));
      const alert = await within(dialog()).findByRole('alert');
      await waitFor(() => expect(scroll).toHaveBeenCalledTimes(1));
      expect(scroll.mock.contexts[0]).toContainElement(alert);
    } finally {
      Element.prototype.scrollIntoView = before;
    }
  });

  it('puts the buttons of a stale version under its text on a phone', async () => {
    const restore = mockViewportWidth(390);
    try {
      const user = userEvent.setup();
      render(<Harness element={stored} write={vi.fn().mockRejectedValue(STALE())} initialFragment={{ name: 'total', description: 'old' }} />);
      await user.type(description(), ' mine');
      await user.click(btn('Save'));
      const alert = await within(dialog()).findByRole('alert');
      expect(alert.querySelector('.MuiAlert-action')).toBeNull();
      expect(within(alert).getAllByRole('button').map((b) => b.textContent)).toEqual(['Reload', 'Keep my draft']);
    } finally {
      restore?.();
    }
  });

  describe('reading the stored element again by its id', () => {
    it('"Reload" takes the fragment the API has, not the one the caller still passes', async () => {
      const user = userEvent.setup();
      serveStored({ name: 'revenue', description: 'theirs' }, { key: 'revenue' });
      const { write } = await staleThen(user, 'Reload');
      await waitFor(() => expect(description()).toHaveValue('theirs'));
      expect(btn('Save')).toBeDisabled();
      await user.type(description(), '!');
      await user.click(btn('Save'));
      await waitFor(() => expect(write).toHaveBeenLastCalledWith({ name: 'revenue', description: 'theirs!' }, 5));
    });

    it('saves on the version of the answer, which can be newer than the page', async () => {
      const user = userEvent.setup();
      serveStored({ name: 'total', description: 'theirs' }, {}, 6);
      const { write } = await staleThen(user, 'Reload');
      await waitFor(() => expect(description()).toHaveValue('theirs'));
      await user.type(description(), '!');
      await user.click(btn('Save'));
      await waitFor(() => expect(write).toHaveBeenLastCalledWith(expect.anything(), 6));
    });

    it('"Keep my draft" follows a rename made elsewhere, and says so', async () => {
      const user = userEvent.setup();
      serveStored({ name: 'revenue', description: 'theirs' }, { key: 'revenue' });
      const { write } = await staleThen(user, 'Keep my draft');
      expect(await within(dialog()).findByText(/was renamed from total to revenue in the meantime. Your draft uses the new name/)).toBeInTheDocument();
      await user.click(btn('Save'));
      await waitFor(() => expect(write).toHaveBeenLastCalledWith({ name: 'revenue', description: 'old mine' }, 5));
    });

    it('keeps a name the person chose, says the save renames again, and gives `beforeSave` the current element', async () => {
      const user = userEvent.setup();
      serveStored({ name: 'revenue', description: 'theirs' }, { key: 'revenue' });
      const beforeSave = vi.fn().mockResolvedValue(true);
      const write = vi.fn().mockRejectedValueOnce(STALE()).mockImplementation(async (_f, v: number) => written(v));
      const props = { element: stored, write, beforeSave, runCheck: async () => ({ ...PASSED, check: null }), initialFragment: { name: 'total', description: '' } };
      const view = render(<Harness {...props} />);
      await user.click(within(dialog()).getByRole('tab', { name: 'YAML' }));
      fireEvent.change(within(dialog()).getByTestId('code'), { target: { value: 'name: mine\ndescription: x\n' } });
      await user.click(within(dialog()).getByRole('tab', { name: 'Form' }));
      await user.click(btn('Save'));
      await user.click(within(await within(dialog()).findByRole('alert')).getByRole('button', { name: 'Keep my draft' }));
      view.rerender(<Harness {...props} modelVersion={5} />);
      expect(await within(dialog()).findByText(/renamed from total to revenue in the meantime. Your draft names it mine, so saving renames it again/)).toBeInTheDocument();
      await user.click(btn('Save'));
      await waitFor(() => expect(write).toHaveBeenLastCalledWith({ name: 'mine', description: 'x' }, 5));
      expect(beforeSave).toHaveBeenLastCalledWith(expect.anything(), 5, {
        element: expect.objectContaining({ id: 'e1', key: 'revenue', name: 'revenue' }),
        fragment: { name: 'revenue', description: 'theirs' },
      });
    });

    it('follows a rename in typed YAML too, with its comments', async () => {
      const user = userEvent.setup();
      serveStored({ name: 'revenue', description: 'theirs' }, { key: 'revenue' });
      const props = { element: stored, runCheck: async () => Promise.reject(STALE()), initialFragment: { name: 'total', description: 'old' } };
      const view = render(<Harness {...props} />);
      await user.click(within(dialog()).getByRole('tab', { name: 'YAML' }));
      fireEvent.change(within(dialog()).getByTestId('code'), { target: { value: '# mine\nname: total # the name\ndescription: x\n' } });
      await user.click(btn('Check'));
      await user.click(within(await within(dialog()).findByRole('alert')).getByRole('button', { name: 'Keep my draft' }));
      view.rerender(<Harness {...props} modelVersion={5} />);
      await waitFor(() => expect(within(dialog()).getByTestId('code')).toHaveValue('# mine\nname: "revenue" # the name\ndescription: x\n'));
    });

    it('shows the status and check of the row it read', async () => {
      const user = userEvent.setup();
      serveStored({ name: 'total', description: 'theirs' }, { reviewStatus: 'accepted', checkStatus: 'passed' });
      await staleThen(user, 'Reload', { runCheck: async () => PASSED });
      expect(await within(dialog()).findByText('Accepted')).toBeInTheDocument();
      expect(within(dialog()).getByText('Check passed')).toBeInTheDocument();
      // Accepted already and unchanged: a passed check has nothing left to accept
      await user.click(btn('Check'));
      await waitFor(() => expect(btn('Check')).toBeEnabled());
      expect(btn('Save and accept')).toBeDisabled();
      expect(btn('Save and accept')).toHaveAccessibleDescription(/already accepted, and nothing changed/);
    });

    it.each([
      ['rejected', { reviewStatus: 'rejected', inModel: false }, /total was rejected, so it is no longer in the model/],
      ['out of the model', { inModel: false }, /total is no longer in the model/],
    ])('blocks saving when the element is %s, and keeps the draft on screen', async (_name, row, message) => {
      const user = userEvent.setup();
      serveStored({ name: 'total', description: 'old' }, row);
      const { write } = await staleThen(user, 'Keep my draft');
      await waitFor(() => expect(within(dialog()).getByRole('alert')).toHaveTextContent(message));
      expect(description()).toHaveValue('old mine');
      for (const name of ['Save', 'Check', 'Save and accept']) expect(btn(name)).toBeDisabled();
      expect(btn('Save and accept')).toHaveAccessibleDescription(/no longer in the model, so it cannot be saved/);
      expect(write).toHaveBeenCalledTimes(1);
    });

    it('blocks saving when the element was deleted (404)', async () => {
      const user = userEvent.setup();
      server.use(http.get('*/api/semantic-models/m/elements/e1', () => HttpResponse.json({ message: 'not found' }, { status: 404 })));
      await staleThen(user, 'Reload');
      await waitFor(() => expect(within(dialog()).getByRole('alert')).toHaveTextContent('total is no longer in the model'));
      expect(description()).toHaveValue('old mine');
      expect(btn('Save')).toBeDisabled();
    });

    it('stays blocked with the draft when the element cannot be read, and can try again', async () => {
      const user = userEvent.setup();
      server.use(http.get('*/api/semantic-models/m/elements/e1', () => HttpResponse.json({ message: 'Down for a moment' }, { status: 500 })));
      await staleThen(user, 'Reload');
      expect(await within(dialog()).findByText(/could not be read, so nothing was loaded. Down for a moment/)).toBeInTheDocument();
      expect(description()).toHaveValue('old mine');
      expect(btn('Save')).toBeDisabled();
      serveStored({ name: 'total', description: 'theirs' });
      await user.click(btn('Reload'));
      await waitFor(() => expect(description()).toHaveValue('theirs'));
      expect(within(dialog()).queryByRole('alert')).not.toBeInTheDocument();
    });
  });

  describe('a reload that brings no newer version', () => {
    const NOT_LOADED = /The latest version could not be loaded, so the editor still shows the one before it/;
    const wait = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));
    const press = (name: string) => fireEvent.click(btn(name));
    beforeEach(() => void vi.useFakeTimers({ shouldAdvanceTime: true }));
    afterEach(() => void vi.useRealTimers());

    /** A stored metric with a draft whose save was stale. */
    const stale = async () => {
      const write = vi.fn().mockRejectedValueOnce(STALE()).mockImplementation(async (_f, v: number) => written(v));
      const props = { element: stored, write, initialFragment: { name: 'total', description: 'old' } };
      const view = render(<Harness {...props} />);
      fireEvent.change(description(), { target: { value: 'mine' } });
      press('Save');
      await within(dialog()).findByRole('button', { name: 'Keep my draft' });
      return { write, load: (modelVersion: number) => view.rerender(<Harness {...props} modelVersion={modelVersion} />), view };
    };

    it.each(['after the second press', 'before the second press'])('keeps the draft and offers both reloads again; a retry works when the version arrives %s', async (when) => {
      serveStored({ name: 'total', description: 'theirs' });
      const { write, load } = await stale();
      press('Keep my draft');
      announced(/Loading the latest version/);
      await wait(RELOAD_TIMEOUT_MS + 100);
      expect(within(dialog()).getByText(NOT_LOADED)).toBeInTheDocument();
      announced(/Load the latest version to save/);
      expect(btn('Reload')).toBeInTheDocument();
      expect(description()).toHaveValue('mine');
      expect(btn('Save')).toBeDisabled();

      if (when === 'before the second press') load(5);
      press('Keep my draft');
      expect(within(dialog()).queryByText(NOT_LOADED)).not.toBeInTheDocument();
      if (when === 'after the second press') load(5);
      await waitFor(() => expect(btn('Save')).toBeEnabled());
      expect(spies.onReload).toHaveBeenCalledTimes(2);
      expect(within(dialog()).queryByRole('alert')).not.toBeInTheDocument();
      expect(description()).toHaveValue('mine');
      press('Save');
      await waitFor(() => expect(write).toHaveBeenLastCalledWith({ name: 'total', description: 'mine' }, 5));
    });

    it('gives the form back after a failed "Reload", with the draft', async () => {
      await stale();
      press('Reload');
      expect(description()).toBeDisabled();
      await wait(RELOAD_TIMEOUT_MS + 100);
      expect(description()).toBeEnabled();
      expect(description()).toHaveValue('mine');
    });

    it('says nothing when the version arrives in time, however long the stored element takes to read', async () => {
      let answer!: () => void;
      server.use(
        http.get('*/api/semantic-models/m/elements/e1', async () => {
          await new Promise<void>((resolve) => (answer = resolve));
          const { name: _name, ...rest } = stored;
          return HttpResponse.json({ data: { ...rest, inModel: true, fragment: { name: 'total', description: 'theirs' }, regeneratedProposal: null, modelVersion: 5 } });
        }),
      );
      const { load } = await stale();
      press('Keep my draft');
      await wait(RELOAD_TIMEOUT_MS - 5000);
      load(5);
      await waitFor(() => expect(answer).toBeDefined());
      await wait(RELOAD_TIMEOUT_MS * 2);
      expect(within(dialog()).queryByText(NOT_LOADED)).not.toBeInTheDocument();
      announced(/Loading the latest version/);
      answer();
      await waitFor(() => expect(btn('Save')).toBeEnabled());
      await wait(RELOAD_TIMEOUT_MS * 2);
      expect(within(dialog()).queryByRole('alert')).not.toBeInTheDocument();
    });

    it('leaves no timer behind when the editor closes', async () => {
      const { view } = await stale();
      const clear = vi.spyOn(globalThis, 'clearTimeout');
      const set = vi.spyOn(globalThis, 'setTimeout');
      press('Keep my draft');
      const at = set.mock.calls.findIndex(([, ms]) => ms === RELOAD_TIMEOUT_MS);
      expect(at).toBeGreaterThanOrEqual(0);
      view.unmount();
      expect(clear).toHaveBeenCalledWith(set.mock.results[at].value);
      clear.mockRestore();
      set.mockRestore();
    });
  });

  it('links the reason to a disabled "Save and accept"', async () => {
    const user = userEvent.setup();
    const runCheck = vi.fn().mockResolvedValueOnce({ ...PASSED, check: { status: 'failed', reasonCode: null, evidence: {} } }).mockResolvedValue(PASSED);
    render(<Harness runCheck={runCheck} />);
    expect(btn('Save and accept')).toHaveAccessibleDescription(/Not checked yet/);
    await user.click(btn('Check'));
    await waitFor(() => expect(btn('Save and accept')).toHaveAccessibleDescription('Can be saved, cannot be accepted until the check passes.'));
    await user.click(btn('Check'));
    await waitFor(() => expect(btn('Save and accept')).toBeEnabled());
    expect(btn('Save and accept')).not.toHaveAttribute('aria-describedby');
  });

  it('a stale check of a new element offers Reload only, and keeps the draft', async () => {
    const user = userEvent.setup();
    const view = render(<Harness runCheck={async () => Promise.reject(new ApiError('stale', 409, 'MODEL_VERSION_STALE'))} />);
    await user.type(description(), 'mine');
    await user.click(btn('Check'));
    const alert = await within(dialog()).findByRole('alert');
    expect(within(alert).queryByRole('button', { name: 'Keep my draft' })).not.toBeInTheDocument();
    await user.click(within(alert).getByRole('button', { name: 'Reload' }));
    view.rerender(<Harness modelVersion={5} />);
    await waitFor(() => expect(within(dialog()).queryByRole('alert')).not.toBeInTheDocument());
    expect(description()).toHaveValue('mine');
  });

  it('with `apply` hands the draft back and writes nothing', async () => {
    const user = userEvent.setup();
    const onApply = vi.fn();
    const write = vi.fn();
    render(<Harness write={write} apply={{ label: 'Add to dataset', onApply }} runCheck={async () => PASSED} />);
    expect(within(dialog()).queryByRole('button', { name: 'Save' })).not.toBeInTheDocument();
    expect(within(dialog()).queryByRole('button', { name: 'Save and accept' })).not.toBeInTheDocument();
    await user.click(btn('Add to dataset'));
    expect(onApply).toHaveBeenLastCalledWith({ name: 'total', description: '' }, null);
    await user.click(btn('Check'));
    await waitFor(() => expect(within(dialog()).getByText('Check passed')).toBeInTheDocument());
    await user.click(btn('Add to dataset'));
    expect(onApply).toHaveBeenLastCalledWith({ name: 'total', description: '' }, PASSED);
    expect(write).not.toHaveBeenCalled();
  });

  it('closes at once when nothing changed, and asks first when something did', async () => {
    const user = userEvent.setup();
    render(<Harness />);
    await user.click(btn('Cancel'));
    await waitFor(() => expect(spies.onClose).toHaveBeenCalledTimes(1));

    await user.type(description(), 'x');
    await user.click(btn('Close'));
    const ask = await screen.findByRole('dialog', { name: 'Discard your changes?' });
    expect(ask).toHaveTextContent('Your unsaved changes to total are lost');
    await user.click(within(ask).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Discard your changes?' })).not.toBeInTheDocument());
    expect(spies.onClose).toHaveBeenCalledTimes(1);

    // Escape goes through the same question
    await user.click(description());
    await user.keyboard('{Escape}');
    await user.click(within(await screen.findByRole('dialog', { name: 'Discard your changes?' })).getByRole('button', { name: 'Discard' }));
    await waitFor(() => expect(spies.onClose).toHaveBeenCalledTimes(2));
  });

  it('guards the page unload only while there are changes', async () => {
    const user = userEvent.setup();
    render(<Harness />);
    const fire = () => {
      const e = new Event('beforeunload', { cancelable: true });
      window.dispatchEvent(e);
      return e.defaultPrevented;
    };
    expect(fire()).toBe(false);
    await user.type(description(), 'x');
    expect(fire()).toBe(true);
  });

  it('cannot be closed while a save is under way, and says the step', async () => {
    const user = userEvent.setup();
    render(<Harness write={() => new Promise(() => undefined)} />);
    await user.click(btn('Save'));
    announced(/Saving/);
    expect(btn('Close')).toBeDisabled();
    expect(btn('Cancel')).toBeDisabled();
    expect(description()).toBeDisabled();
    await user.keyboard('{Escape}');
    expect(spies.onClose).not.toHaveBeenCalled();
  });

  it('is read-only without the permission: only Close, and no question', async () => {
    const user = userEvent.setup();
    render(<Harness canWrite={false} element={stored} />);
    expect(description()).toBeDisabled();
    for (const name of ['Check', 'Save', 'Save and accept', 'Cancel']) expect(within(dialog()).queryByRole('button', { name })).not.toBeInTheDocument();
    expect(within(dialog()).getByText(/needs the semantic model write permission/)).toBeInTheDocument();
    await user.click(within(dialog()).getByRole('tab', { name: 'YAML' }));
    expect(within(dialog()).getByTestId('code')).toHaveAttribute('readonly');
    await user.click(within(dialog()).getAllByRole('button', { name: 'Close' }).at(-1)!);
    expect(spies.onClose).toHaveBeenCalled();
  });

  it('keeps the form and the YAML as one draft', async () => {
    const user = userEvent.setup();
    render(<Harness runCheck={async () => ({ ...PASSED, check: null })} />);
    await user.type(description(), 'from the form');
    await user.click(within(dialog()).getByRole('tab', { name: 'YAML' }));
    const code = within(dialog()).getByTestId('code') as HTMLTextAreaElement;
    expect(code.value).toContain('description: from the form');
    fireEvent.change(code, { target: { value: '# kept comment\nname: total\ndescription: from yaml\n' } });
    await user.click(within(dialog()).getByRole('tab', { name: 'Form' }));
    expect(description()).toHaveValue('from yaml');
    await user.click(within(dialog()).getByRole('tab', { name: 'YAML' }));
    expect((within(dialog()).getByTestId('code') as HTMLTextAreaElement).value).toContain('# kept comment');
  });

  it('flags unreadable YAML on its line, blocks Save, and asks before discarding it', async () => {
    const user = userEvent.setup();
    render(<Harness />);
    await user.click(within(dialog()).getByRole('tab', { name: 'YAML' }));
    fireEvent.change(within(dialog()).getByTestId('code'), { target: { value: 'name: [x\n' } });
    expect(btn('Save')).toBeDisabled();
    expect(btn('Check')).toBeDisabled();
    announced(/The YAML cannot be read/);
    const panel = await within(dialog()).findByTestId('yaml-problems', {}, { timeout: 3000 });
    expect(panel).toHaveTextContent(/line \d+/);

    await user.click(within(dialog()).getByRole('tab', { name: 'Form' }));
    let ask = await screen.findByRole('dialog', { name: 'Discard the YAML that cannot be read?' });
    await user.click(within(ask).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: /Discard the YAML/ })).not.toBeInTheDocument());
    expect(within(dialog()).getByTestId('code')).toBeInTheDocument();

    await user.click(within(dialog()).getByRole('tab', { name: 'Form' }));
    ask = await screen.findByRole('dialog', { name: 'Discard the YAML that cannot be read?' });
    await user.click(within(ask).getByRole('button', { name: 'Discard' }));
    await waitFor(() => expect(description()).toBeInTheDocument());
    expect(btn('Save')).toBeEnabled();
  });

  it('holds Save until typed YAML is checked, then marks a schema problem on its line', async () => {
    const user = userEvent.setup();
    const runCheck = vi.fn(async () => ({ ...PASSED, valid: false, check: null, problems: [{ pointer: '/description', message: 'must be a string' }] }));
    render(<Harness runCheck={runCheck} />);
    await user.click(within(dialog()).getByRole('tab', { name: 'YAML' }));
    fireEvent.change(within(dialog()).getByTestId('code'), { target: { value: 'name: total\ndescription: 4\n' } });
    expect(btn('Save')).toBeDisabled();
    announced(/Checking the YAML/);
    const panel = await within(dialog()).findByTestId('yaml-problems', {}, { timeout: 4000 });
    expect(panel).toHaveTextContent('1 problem · line 2');
    expect(runCheck).toHaveBeenCalledWith({ name: 'total', description: 4 }, { run: false, modelVersion: 4 });
    expect(btn('Save')).toBeDisabled();
    announced(/Fix the problem on line 2 to save/);
  });

  describe('on a phone', () => {
    let restore: () => void;
    beforeEach(() => {
      restore = mockViewportWidth(390);
    });
    afterEach(() => restore());

    it('is full screen with the close button first and all three actions', () => {
      render(<Harness side={<p>side panel</p>} />);
      expect(dialog().className).toContain('MuiDialog-paperFullScreen');
      expect(within(dialog()).getAllByRole('button')[0]).toHaveAccessibleName('Close');
      expect(within(dialog()).queryByRole('button', { name: 'Cancel' })).not.toBeInTheDocument();
      for (const name of ['Save and accept', 'Check', 'Save']) expect(btn(name)).toBeInTheDocument();
      expect(within(dialog()).getByText('side panel')).toBeInTheDocument();
    });
  });
});
