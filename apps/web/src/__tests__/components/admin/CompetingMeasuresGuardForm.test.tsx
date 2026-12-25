// The competing measures guard (#853): `dataAgent.guards.competingMeasures`, its default
// as in the API's schema, and a partial save that leaves every other guard alone.
import { resolve } from 'node:path';
import { describe, it, expect, vi, beforeAll } from 'vitest';
import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { render } from '../../utils/test-utils';
import { COMPETING_MEASURES_DEFAULTS, CompetingMeasuresGuardForm } from '../../../components/admin/CompetingMeasuresGuardForm';
import type { CompetingMeasuresGuardSettings } from '../../../types';

// Loaded at run time: the API's source is not part of the web's TypeScript project.
type Schema = { parse: (v: unknown) => any };
let api: { guardsSettingsSchema: Schema; dataAgentSettingsPatchSchema: Schema; mergeGuardSettings: (current: unknown, patch: unknown) => unknown };
beforeAll(async () => {
  api = await import(/* @vite-ignore */ resolve(__dirname, '../../../../../api/src/common/schemas/settings.schema.ts'));
}, 30_000);

const toggle = () => screen.getByRole('switch', { name: 'Ask which dataset to use' });
const save = () => screen.getByRole('button', { name: 'Save the measures setting' });

function setup(settings?: CompetingMeasuresGuardSettings, disabled?: boolean) {
  const onSave = vi.fn().mockResolvedValue(undefined);
  render(<CompetingMeasuresGuardForm settings={settings} onSave={onSave} disabled={disabled} />);
  return { user: userEvent.setup(), onSave };
}

describe('CompetingMeasuresGuardForm', () => {
  it('has the default of the API: off', () => {
    expect(COMPETING_MEASURES_DEFAULTS).toEqual(api.guardsSettingsSchema.parse({}).competingMeasures);
    setup(undefined);
    expect(screen.getByRole('heading', { name: 'Measures held by several datasets' })).toBeInTheDocument();
    expect(toggle()).not.toBeChecked();
    expect(save()).toBeDisabled();
  });

  it('shows the stored value and saves the switch', async () => {
    const { user, onSave } = setup({ enabled: true });
    expect(toggle()).toBeChecked();
    await user.click(toggle());
    await user.click(save());
    expect(onSave).toHaveBeenCalledExactlyOnceWith({ enabled: false });
  });

  it('cannot be changed when disabled', () => {
    setup(undefined, true);
    expect(toggle()).toBeDisabled();
    expect(save()).toBeDisabled();
  });

  it('a save changes no other guard in the API merge', () => {
    const current = api.guardsSettingsSchema.parse({ conceptCoverage: { enabled: false }, sourceChanges: { enabled: true, maxAgeHours: 9 } });
    const patch = api.dataAgentSettingsPatchSchema.parse({ guards: { competingMeasures: { enabled: true } } });
    expect(patch).toEqual({ guards: { competingMeasures: { enabled: true } } });
    expect(api.mergeGuardSettings(current, patch.guards)).toEqual({ ...current, competingMeasures: { enabled: true } });
  });
});
