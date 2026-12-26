// The shared frame of the per-user settings card pages: the card's header, the
// first-load skeleton, the load error and the save feedback. Each page renders
// its one settings component through `children`.
import type { ReactNode } from 'react';

import { SettingsPage, type SettingsPageProps } from '../../components/settings/SettingsPage';
import { settingsCard } from '../../components/settings/registry';
import { useSaveFeedback, type SaveFeedback } from '../../components/settings/useSaveFeedback';
import { USER_SETTINGS_HUB_PATH, USER_SETTINGS_HUB_TITLE, USER_SETTINGS_SECTIONS } from '../../config/userSettingsSections';
import { useUserSettings } from '../../hooks/useUserSettings';
import { CardSkeleton, ErrorBanner } from '../../ui';

export type UserSettingsContext = ReturnType<typeof useUserSettings> & {
  settings: NonNullable<ReturnType<typeof useUserSettings>['settings']>;
} & Pick<SaveFeedback, 'succeed' | 'fail'>;

export interface UserSettingsFrameProps {
  /** The card's route in `USER_SETTINGS_SECTIONS`. */
  path: string;
  /** `narrow` (the default) for a form, `default` for a page with a side panel. */
  width?: SettingsPageProps['width'];
  children: (context: UserSettingsContext) => ReactNode;
}

export function UserSettingsFrame({ path, width, children }: UserSettingsFrameProps) {
  const userSettings = useUserSettings();
  const { succeed, fail, feedback } = useSaveFeedback();
  const { settings, isLoading, error } = userSettings;

  return (
    <SettingsPage width={width} card={settingsCard(USER_SETTINGS_SECTIONS, path)} back={{ to: USER_SETTINGS_HUB_PATH, label: USER_SETTINGS_HUB_TITLE }}>
      {/* Only the first load: a reload (after a 409) must not unmount what was typed. */}
      {isLoading && !settings ? (
        <CardSkeleton rows={2} />
      ) : (
        <>
          <ErrorBanner error={error} />
          {settings && children({ ...userSettings, settings, succeed, fail })}
        </>
      )}
      {feedback}
    </SettingsPage>
  );
}
