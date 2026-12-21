import { describe, it, expect, vi } from 'vitest';
import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { render } from '../../utils/test-utils';
import {
  PreferenceSuggestionBanner,
  type PreferenceSuggestion,
} from '../../../components/data-agent/PreferenceSuggestionBanner';

describe('PreferenceSuggestionBanner', () => {
  const suggestions: PreferenceSuggestion[] = [
    { key: 'Which year?', value: '2025', question: 'Which year?', source: 'auto_captured' },
    { key: 'Which region?', value: 'All regions', question: 'Which region?', source: 'auto_assumed' },
    { key: 'Which currency?', value: 'USD', question: 'Which currency?' },
  ];

  function saveButtonFor(key: string) {
    const row = screen.getByText(key).closest('.MuiBox-root') as HTMLElement;
    return within(row).getByRole('button', { name: 'Save' });
  }

  it('renders nothing without suggestions', () => {
    render(<PreferenceSuggestionBanner suggestions={[]} onAccept={vi.fn()} onDismiss={vi.fn()} />);
    expect(screen.queryByText('Save as preferences?')).not.toBeInTheDocument();
  });

  it('passes the suggestion source to onAccept', async () => {
    const user = userEvent.setup();
    const onAccept = vi.fn();
    render(
      <PreferenceSuggestionBanner suggestions={suggestions} onAccept={onAccept} onDismiss={vi.fn()} />,
    );

    await user.click(saveButtonFor('Which year?'));
    expect(onAccept).toHaveBeenLastCalledWith('Which year?', '2025', 'auto_captured');

    await user.click(saveButtonFor('Which region?'));
    expect(onAccept).toHaveBeenLastCalledWith('Which region?', 'All regions', 'auto_assumed');
  });

  it('passes an undefined source when the suggestion has none', async () => {
    const user = userEvent.setup();
    const onAccept = vi.fn();
    render(
      <PreferenceSuggestionBanner suggestions={suggestions} onAccept={onAccept} onDismiss={vi.fn()} />,
    );

    await user.click(saveButtonFor('Which currency?'));
    expect(onAccept).toHaveBeenLastCalledWith('Which currency?', 'USD', undefined);
  });
});
