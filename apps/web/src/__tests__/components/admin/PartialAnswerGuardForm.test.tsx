// Attributes without data (BF.6, #1233): `dataAgent.guards.partialAnswer`, its default
// as in the API's schema, and words that say that "on" is not measured.
import { resolve } from 'node:path';
import { describe, it, expect, vi, beforeAll } from 'vitest';
import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { render } from '../../utils/test-utils';
import { PARTIAL_ANSWER_DEFAULTS, PartialAnswerGuardForm } from '../../../components/admin/PartialAnswerGuardForm';
import type { PartialAnswerGuardSettings } from '../../../types';

// Loaded at run time: the API's source is not part of the web's TypeScript project.
type Schema = { parse: (v: unknown) => any };
let api: { guardsSettingsSchema: Schema; dataAgentSettingsPatchSchema: Schema; mergeGuardSettings: (current: unknown, patch: unknown) => unknown };
beforeAll(async () => {
  api = await import(/* @vite-ignore */ resolve(__dirname, '../../../../../api/src/common/schemas/settings.schema.ts'));
}, 30_000);

const option = (name: string) => screen.getByRole('radio', { name });
const save = () => screen.getByRole('button', { name: 'Save the setting for attributes without data' });

function setup(settings?: PartialAnswerGuardSettings, disabled?: boolean) {
  const onSave = vi.fn().mockResolvedValue(undefined);
  render(<PartialAnswerGuardForm settings={settings} onSave={onSave} disabled={disabled} />);
  return { user: userEvent.setup(), onSave };
}

describe('PartialAnswerGuardForm', () => {
  it('has the default of the API: record only', () => {
    expect(PARTIAL_ANSWER_DEFAULTS).toEqual(api.guardsSettingsSchema.parse({}).partialAnswer);
    setup(undefined);
    expect(screen.getByRole('radiogroup', { name: 'Attributes without data' })).toBeInTheDocument();
    expect(option('Record only')).toBeChecked();
    expect(save()).toBeDisabled();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('says that answering the rest is not measured, before it is saved', async () => {
    const { user, onSave } = setup({ mode: 'observe' });
    await user.click(option('Answer the rest (not measured)'));
    expect(screen.getByRole('alert')).toHaveTextContent('"Answer the rest" is not measured');
    expect(onSave).not.toHaveBeenCalled();
    await user.click(save());
    expect(onSave).toHaveBeenCalledExactlyOnceWith({ mode: 'on' });
  });

  it('shows the stored mode and goes back to recording', async () => {
    const { user, onSave } = setup({ mode: 'on' });
    expect(option('Answer the rest (not measured)')).toBeChecked();
    await user.click(option('Record only'));
    await user.click(save());
    expect(onSave).toHaveBeenCalledExactlyOnceWith({ mode: 'observe' });
  });

  it('cannot be changed when disabled', () => {
    setup(undefined, true);
    for (const radio of screen.getAllByRole('radio')) expect(radio).toBeDisabled();
    expect(save()).toBeDisabled();
  });

  it('a save changes no other guard in the API merge', () => {
    const current = api.guardsSettingsSchema.parse({ conceptCoverage: { enabled: false }, sourceChanges: { enabled: true, maxAgeHours: 9 } });
    const patch = api.dataAgentSettingsPatchSchema.parse({ guards: { partialAnswer: { mode: 'on' } } });
    expect(patch).toEqual({ guards: { partialAnswer: { mode: 'on' } } });
    expect(api.mergeGuardSettings(current, patch.guards)).toEqual({ ...current, partialAnswer: { mode: 'on' } });
  });
});
