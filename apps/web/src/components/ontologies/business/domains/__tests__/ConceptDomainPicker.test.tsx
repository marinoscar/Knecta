import { describe, it, expect, vi } from 'vitest';
import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { render } from '../../../../../__tests__/utils/test-utils';
import { ConceptDomainPicker } from '../ConceptDomainPicker';

interface Props {
  domains?: string[];
  initial?: string | null;
  keepTyped?: boolean;
  onChange?: (domain: string | null) => void;
}

function Harness({ domains = [], initial = null, keepTyped, onChange }: Props) {
  const [value, setValue] = useState(initial);
  return (
    <>
      <ConceptDomainPicker
        domains={domains.map((name) => ({ name, description: null, concepts: 1 }))}
        value={value}
        label="Domain"
        fieldLabel="Domain"
        keepTyped={keepTyped}
        onChange={(next) => {
          onChange?.(next);
          setValue(next);
        }}
      />
      <button>Elsewhere</button>
    </>
  );
}

function open(props: Props = {}) {
  const user = userEvent.setup();
  const onChange = vi.fn();
  render(<Harness onChange={onChange} {...props} />);
  return { user, onChange, field: screen.getByRole('combobox', { name: 'Domain' }) };
}

const names = () => screen.queryAllByRole('option').map((o) => o.textContent?.replace(/\d+$/, '')); // without the number of concepts

describe('ConceptDomainPicker: "New domain…"', () => {
  it('lists "Unassigned" and "New domain…" on an ontology without domains, each at least 44 px high', async () => {
    const { user, field } = open();
    await user.click(field);
    expect(names()).toEqual(['Unassigned', 'New domain…']);
    for (const option of screen.getAllByRole('option')) expect(option).toHaveStyle({ minHeight: '44px' });
  });

  it('shows every domain while the value of the field is untouched', async () => {
    const { user, field } = open({ domains: ['HSE', 'Wells'], initial: 'Wells' });
    await user.click(field);
    expect(field).toHaveValue('Wells');
    expect(names()).toEqual(['Unassigned', 'HSE', 'Wells', 'New domain…']);
    // Typed again, it is still the current value and not a search.
    await user.clear(field);
    await user.type(field, 'Wells');
    expect(names()).toEqual(['Unassigned', 'HSE', 'Wells', 'New domain…']);
  });

  it('with the mouse: empties the field, stays open and focused, and takes the typed name', async () => {
    const { user, onChange, field } = open({ domains: ['Wells'], initial: 'Wells' });
    await user.click(field);
    await user.click(screen.getByRole('option', { name: 'New domain…' }));
    expect(onChange).not.toHaveBeenCalled();
    expect(field).toHaveValue('');
    expect(field).toHaveFocus();
    expect(field).toHaveAttribute('placeholder', 'Type the new name');
    expect(names()).toEqual(['Unassigned', 'Wells', 'New domain…']);
    await user.type(field, 'Environment');
    await user.click(screen.getByRole('option', { name: 'Add “Environment” as a new domain' }));
    expect(onChange).toHaveBeenCalledExactlyOnceWith('Environment');
    expect(field).toHaveValue('Environment');
  });

  it.each([null, 'Wells'])('with the keyboard only, from the value %s', async (initial) => {
    const { user, onChange, field } = open({ domains: ['Wells'], initial });
    await user.tab();
    await user.keyboard('{ArrowDown}{ArrowUp}');
    if (initial) await user.keyboard('{End}');
    expect(field).toHaveAttribute('aria-activedescendant', screen.getByRole('option', { name: 'New domain…' }).id);
    await user.keyboard('{Enter}');
    expect(field).toHaveValue('');
    // Nothing typed yet: Enter changes nothing.
    await user.keyboard('{Enter}');
    expect(onChange).not.toHaveBeenCalled();
    await user.keyboard('Environment{Enter}');
    expect(onChange).toHaveBeenCalledExactlyOnceWith('Environment');
  });

  it('Escape puts the current value back', async () => {
    const { user, onChange, field } = open({ domains: ['Wells'], initial: 'Wells' });
    await user.click(field);
    await user.click(screen.getByRole('option', { name: 'New domain…' }));
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument();
    expect(field).toHaveValue('Wells');
    expect(onChange).not.toHaveBeenCalled();
  });

  it.each([false, true])('leaving with nothing typed takes nothing (keepTyped %s)', async (keepTyped) => {
    const { user, onChange, field } = open({ domains: ['Wells'], initial: 'Wells', keepTyped });
    await user.click(field);
    await user.click(screen.getByRole('option', { name: 'New domain…' }));
    await user.click(screen.getByRole('button', { name: 'Elsewhere' }));
    expect(field).toHaveValue('Wells');
    expect(onChange).not.toHaveBeenCalled();
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument();
  });

  it('with keepTyped takes a name typed after "New domain…" and left', async () => {
    const { user, onChange, field } = open({ keepTyped: true });
    await user.click(field);
    await user.click(screen.getByRole('option', { name: 'New domain…' }));
    await user.type(field, 'Places');
    await user.tab();
    expect(onChange).toHaveBeenCalledExactlyOnceWith('Places');
    expect(field).toHaveValue('Places');
  });

  it.each([
    ['an existing domain', 'wells', ['Wells']],
    ['"Unassigned"', 'unassigned', ['Unassigned']],
    ['a name over 60 characters', 'x'.repeat(61), []],
  ])('offers no create option for %s', async (_what, typed, shown) => {
    const { user, field } = open({ domains: ['HSE', 'Wells'], initial: 'HSE' });
    await user.click(field);
    await user.clear(field);
    await user.type(field, typed);
    expect(names()).toEqual(shown);
  });
});
