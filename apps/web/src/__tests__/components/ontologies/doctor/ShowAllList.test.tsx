/** The first 20 entries of a long list, then "Show all". */
import { describe, it, expect } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { ShowAllList, SHOWN_AT_FIRST } from '../../../../components/ontologies/doctor/ShowAllList';

const list = (n: number) => (
  <ShowAllList items={Array.from({ length: n }, (_, i) => i)} what={`${n} fields`} label="Fields" render={(i) => <li key={i}>f{i}</li>} />
);
const entries = () => within(screen.getByRole('list', { name: 'Fields' })).getAllByRole('listitem');

describe('ShowAllList', () => {
  it('shows 20 entries with no button', () => {
    render(list(20));
    expect(SHOWN_AT_FIRST).toBe(20);
    expect(entries()).toHaveLength(20);
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
  });

  it('shows 20 of 21 until asked, and folds back', async () => {
    const user = userEvent.setup();
    render(list(21));
    expect(entries()).toHaveLength(20);
    expect(screen.queryByText('f20')).not.toBeInTheDocument();
    const button = screen.getByRole('button', { name: 'Show all 21 fields (Fields)' });
    expect(button).toHaveAttribute('aria-expanded', 'false');
    await user.click(button);
    expect(entries()).toHaveLength(21);
    expect(button).toHaveAccessibleName('Show the first 20 (Fields)');
    expect(button).toHaveAttribute('aria-expanded', 'true');
    await user.click(button);
    expect(entries()).toHaveLength(20);
  });
});
