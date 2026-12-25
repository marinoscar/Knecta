// The period coverage guard (#855): `dataAgent.guards.periodCoverage`, its default
// as in the API's schema, and a partial save that leaves every other guard alone.
import { resolve } from 'node:path';
import { describe, it, expect, vi, beforeAll } from 'vitest';
import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { render } from '../../utils/test-utils';
import { PERIOD_COVERAGE_DEFAULTS, PeriodCoverageGuardForm } from '../../../components/admin/PeriodCoverageGuardForm';
import type { PeriodCoverageGuardSettings } from '../../../types';

// Loaded at run time: the API's source is not part of the web's TypeScript project.
type Schema = { parse: (v: unknown) => any };
let api: { guardsSettingsSchema: Schema; dataAgentSettingsPatchSchema: Schema; mergeGuardSettings: (current: unknown, patch: unknown) => unknown };
beforeAll(async () => {
  api = await import(/* @vite-ignore */ resolve(__dirname, '../../../../../api/src/common/schemas/settings.schema.ts'));
}, 30_000);

const toggle = () => screen.getByRole('switch', { name: 'Check the period against the data' });
const save = () => screen.getByRole('button', { name: 'Save the period setting' });

function setup(settings?: PeriodCoverageGuardSettings, disabled?: boolean) {
  const onSave = vi.fn().mockResolvedValue(undefined);
  render(<PeriodCoverageGuardForm settings={settings} onSave={onSave} disabled={disabled} />);
  return { user: userEvent.setup(), onSave };
}

describe('PeriodCoverageGuardForm', () => {
  it('has the default of the API: on', () => {
    expect(PERIOD_COVERAGE_DEFAULTS).toEqual(api.guardsSettingsSchema.parse({}).periodCoverage);
    setup(undefined);
    expect(screen.getByRole('heading', { name: 'Periods without data' })).toBeInTheDocument();
    expect(toggle()).toBeChecked();
    expect(save()).toBeDisabled();
  });

  it('shows the stored value and saves the switch', async () => {
    const { user, onSave } = setup({ enabled: false });
    expect(toggle()).not.toBeChecked();
    await user.click(toggle());
    await user.click(save());
    expect(onSave).toHaveBeenCalledExactlyOnceWith({ enabled: true });
  });

  it('cannot be changed when disabled', () => {
    setup(undefined, true);
    expect(toggle()).toBeDisabled();
    expect(save()).toBeDisabled();
  });

  it('a save changes no other guard in the API merge', () => {
    const current = api.guardsSettingsSchema.parse({ conceptCoverage: { enabled: false }, sourceChanges: { enabled: true, maxAgeHours: 9 } });
    const patch = api.dataAgentSettingsPatchSchema.parse({ guards: { periodCoverage: { enabled: false } } });
    expect(patch).toEqual({ guards: { periodCoverage: { enabled: false } } });
    expect(api.mergeGuardSettings(current, patch.guards)).toEqual({ ...current, periodCoverage: { enabled: false } });
  });
});
