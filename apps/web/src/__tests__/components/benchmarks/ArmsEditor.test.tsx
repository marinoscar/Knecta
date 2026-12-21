// The arms of the new benchmark form (issue #303): who answers (label,
// provider, model) and how (mode, semantics) sit on two rows from `md`, so no
// value is cut off; the explanation under a disabled Semantics field stays
// readable (AA contrast), not the disabled grey.
import { describe, it, expect, vi } from 'vitest';
import { screen, within } from '@testing-library/react';
import { render } from '../../utils/test-utils';
import { ArmsEditor } from '../../../components/benchmarks/new/ArmsEditor';
import type { ArmDraft } from '../../../components/benchmarks/new/form';

const providers = [{ id: 'p1', type: 'anthropic', name: 'Anthropic', enabled: true, isDefault: true, model: 'claude-sonnet' }];
const arm = (over: Partial<ArmDraft>): ArmDraft => ({ key: 'k1', label: '', providerId: 'p1', model: '', mode: 'ontology', semantics: 'gold', ...over });

function renderEditor(arms: ArmDraft[]) {
  return render(
    <ArmsEditor
      arms={arms}
      providers={providers}
      maxArms={6}
      errors={arms.map(() => ({}))}
      showErrors={false}
      generatedReason={null}
      ontologySuite={false}
      onChange={vi.fn()}
      onAdd={vi.fn()}
      onRemove={vi.fn()}
    />,
  );
}

describe('ArmsEditor', () => {
  it('lays each arm out on two rows from md: label, provider, model; then mode, semantics', () => {
    renderEditor([arm({})]);
    const group = screen.getByRole('group', { name: 'Arm 1' });
    // The grid template names the areas; jsdom does not lay them out, so the style is what is checked.
    const style = Array.from(document.querySelectorAll('style'))
      .map((s) => s.textContent ?? '')
      .join('\n');
    expect(style).toMatch(/grid-template-areas:\s*"label provider model remove" "mode semantics \. remove"/);
    expect(within(group).getByRole('combobox', { name: 'Provider' })).toBeInTheDocument();
    expect(within(group).getByRole('button', { name: 'Remove arm 1' })).toBeInTheDocument();
  });

  it('the explanation under a disabled Semantics field uses the secondary text colour, not the disabled grey', () => {
    renderEditor([arm({ key: 'k2', mode: 'schema_only' })]);
    const helper = screen.getByText('A schema-only arm has no semantics.');
    expect(helper).toHaveClass('Mui-disabled');
    // The same colour as an enabled field's helper text (the Model field's), whatever the theme.
    const enabledHelper = screen.getByText('Empty: the saved model');
    expect(enabledHelper).not.toHaveClass('Mui-disabled');
    expect(getComputedStyle(helper).color).toBe(getComputedStyle(enabledHelper).color);
  });
});
