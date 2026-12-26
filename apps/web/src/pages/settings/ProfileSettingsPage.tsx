import { ProfileSettings } from '../../components/settings/ProfileSettings';
import { TimeZoneSettings } from '../../components/settings/TimeZoneSettings';
import { useAuth } from '../../contexts/AuthContext';
import { setPreferredTimeZone } from '../../ui';
import { UserSettingsFrame } from './UserSettingsFrame';

/** `/settings/profile`: display name, profile image and time zone. */
export default function ProfileSettingsPage() {
  const { refreshUser } = useAuth();
  return (
    <UserSettingsFrame path="/settings/profile" width="default">
      {({ settings, isSaving, updateProfile, updateSettings, succeed, fail }) => (
        <TimeZoneSettings
          timeZone={settings.timeZone}
          disabled={isSaving}
          onSave={async (timeZone) => {
            try {
              await updateSettings({ timeZone });
              // Every time on screen follows the user; if it cannot be read, follow the saved zone.
              await refreshUser().catch(() => setPreferredTimeZone(timeZone));
              succeed('Time zone saved');
            } catch (err) {
              fail(err, 'Failed to save the time zone');
            }
          }}
        >
          <ProfileSettings
            profile={settings.profile}
            disabled={isSaving}
            onSave={async (profile) => {
              try {
                await updateProfile(profile);
                succeed('Profile updated');
              } catch (err) {
                fail(err, 'Failed to update profile');
              }
            }}
          />
        </TimeZoneSettings>
      )}
    </UserSettingsFrame>
  );
}
