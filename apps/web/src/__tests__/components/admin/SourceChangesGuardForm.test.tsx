// The card "Answers of the Data Agent" (OD.17): `dataAgent.guards.sourceChanges`,
// its default and range as in the API's schema, and a partial save that leaves
// every other guard alone.
import { resolve } from 'node:path';
import { describe, it, expect, vi, beforeAll } from 'vitest';
import { fireEvent, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { render } from '../../utils/test-utils';
import { SOURCE_CHANGES_DEFAULTS, SourceChangesGuardForm, maxAgeError } from '../../../components/admin/SourceChangesGuardForm';
import type { SourceChangesGuardSettings } from '../../../types';

// Loaded at run time: the API's source is not part of the web's TypeScript project.
type Schema = { parse: (v: unknown) => any; safeParse: (v: unknown) => { success: boolean } };
let api: { guardsSettingsSchema: Schema; dataAgentSettingsPatchSchema: Schema; mergeGuardSettings: (current: unknown, patch: unknown) => unknown };
beforeAll(async () => {
  const path = resolve(__dirname, '../../../../../api/src/common/schemas/settings.schema.ts');
  api = await import(/* @vite-ignore */ path);
}, 30_000);

const age = () => screen.getByRole('spinbutton', { name: 'Use a check-up for at most (hours)' });
const toggle = () => screen.getByRole('switch', { name: 'Refuse questions that need broken data' });
const save = () => screen.getByRole('button', { name: 'Save the Data Agent setting' });
const type = (value: string) => fireEvent.change(age(), { target: { value } });

function setup(settings?: SourceChangesGuardSettings, disabled?: boolean) {
  const onSave = vi.fn().mockResolvedValue(undefined);
  render(<SourceChangesGuardForm settings={settings} onSave={onSave} disabled={disabled} />);
  return { user: userEvent.setup(), onSave };
}

describe('SourceChangesGuardForm', () => {
  it('has the default of the API: off, 48 hours', () => {
    expect(SOURCE_CHANGES_DEFAULTS).toEqual(api.guardsSettingsSchema.parse({}).sourceChanges);
    setup(undefined);
    expect(screen.getByRole('heading', { name: 'Answers of the Data Agent' })).toBeInTheDocument();
    expect(screen.getByText(/off until it has been measured/)).toBeInTheDocument();
    expect(toggle()).not.toBeChecked();
    expect(age()).toHaveValue(48);
    expect(save()).toBeDisabled();
  });

  it.each(['0', '1', '720', '721', '1.5'])('accepts "%s" hours exactly when the API does', (value) => {
    const ok = api.guardsSettingsSchema.safeParse({ sourceChanges: { maxAgeHours: Number(value) } }).success;
    expect(maxAgeError(value) === null).toBe(ok);
  });

  it.each(['0', '721', '1.5', ''])('shows the error for "%s" and will not save it', (value) => {
    setup();
    type(value);
    expect(age()).toHaveAttribute('aria-invalid', 'true');
    expect(age()).toHaveAccessibleDescription('A whole number from 1 to 720');
    expect(save()).toBeDisabled();
  });

  it('saves both keys', async () => {
    const { user, onSave } = setup();
    await user.click(toggle());
    type('24');
    await user.click(save());
    expect(onSave).toHaveBeenCalledExactlyOnceWith({ enabled: true, maxAgeHours: 24 });
  });

  it('cannot be changed when disabled', () => {
    setup(undefined, true);
    expect(toggle()).toBeDisabled();
    expect(age()).toBeDisabled();
    expect(save()).toBeDisabled();
  });

  it('a save of this card changes no other guard in the API merge', () => {
    // Every other guard away from its default.
    const current = api.guardsSettingsSchema.parse({
      conceptCoverage: { enabled: false },
      ambiguousDate: { enabled: false },
      emptyResultProbe: { enabled: false, maxFilters: 9 },
      requirementsCheck: { enabled: true },
      answerNumbers: { enabled: true },
      information: { enabled: false },
      metricConformance: { enabled: false, repair: true },
    });
    const patch = api.dataAgentSettingsPatchSchema.parse({ guards: { sourceChanges: { enabled: true, maxAgeHours: 24 } } });
    expect(Object.keys(patch)).toEqual(['guards']);
    expect(api.mergeGuardSettings(current, patch.guards)).toEqual({ ...current, sourceChanges: { enabled: true, maxAgeHours: 24 } });
  });
});
