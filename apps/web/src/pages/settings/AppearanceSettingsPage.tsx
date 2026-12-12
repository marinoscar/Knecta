import { ThemeSettings } from '../../components/settings/ThemeSettings';
import { UserSettingsFrame } from './UserSettingsFrame';

/** `/settings/appearance`: light, dark or system theme. */
export default function AppearanceSettingsPage() {
  return (
    <UserSettingsFrame path="/settings/appearance">
      {({ settings, isSaving, updateTheme, succeed, fail }) => (
        <ThemeSettings
          currentTheme={settings.theme}
          disabled={isSaving}
          onThemeChange={async (theme) => {
            try {
              await updateTheme(theme);
              succeed('Theme updated');
            } catch (err) {
              fail(err, 'Failed to update theme');
            }
          }}
        />
      )}
    </UserSettingsFrame>
  );
}
