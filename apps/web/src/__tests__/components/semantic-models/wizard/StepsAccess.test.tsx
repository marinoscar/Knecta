/** Each of the five steps (#1340): its structure for a screen reader, on a desktop and on a phone. */
import { afterEach, describe, expect, it } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import { mockViewportWidth } from '../../../utils/viewport';
import { draftOf, findStep, ref, renderWizard, serveCatalog, stepGroup } from './fixtures';

const STEPS = [
  ['name', 'Name', 'Next: context'],
  ['context', 'Context', 'Next: connections'],
  ['connections', 'Connections', 'Next: tables'],
  ['tables', 'Tables', 'Next: generate'],
  ['generate', 'Generate', 'Generate'],
] as const;
const CONTROLS = ['button', 'link', 'textbox', 'checkbox', 'radio'] as const;

let restore: (() => void) | undefined;
afterEach(() => restore?.());

describe.each([
  ['a desktop', 1280],
  ['a phone', 390],
])('on %s', (_screen, width) => {
  it.each(STEPS)('the step "%s" names every control, its step and its way on', async (step, label, next) => {
    restore = mockViewportWidth(width);
    serveCatalog();
    renderWizard({ draft: draftOf([ref('orders')], { step, name: 'Ventas' }) });
    await findStep(label);
    const wayOn = width < 600 && step === 'tables' ? 'Next' : next;
    await waitFor(() => expect(screen.getByRole('button', { name: wayOn })).toBeEnabled());

    expect(screen.getAllByRole('heading', { level: 1 })).toHaveLength(1);
    expect(screen.getByLabelText('Steps').querySelectorAll('[aria-current="step"]')).toHaveLength(1);
    for (const role of CONTROLS) {
      for (const control of screen.queryAllByRole(role)) expect(control, `${role} without a name: ${control.outerHTML.slice(0, 200)}`).toHaveAccessibleName();
    }
    const ids = [...document.querySelectorAll('[id]')].map((e) => e.id);
    expect(ids.filter((id, i) => ids.indexOf(id) !== i)).toEqual([]);
    expect(within(stepGroup(label)).getByRole('button', { name: wayOn })).toHaveStyle({ minHeight: '44px' });
    // "Name" is the first step; each later one has a way back
    expect(screen.queryByRole('button', { name: 'Back' }) !== null).toBe(step !== 'name');
  });
});
