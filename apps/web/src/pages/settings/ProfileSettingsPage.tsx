import { ProfileSettings } from '../../components/settings/ProfileSettings';
import { UserSettingsFrame } from './UserSettingsFrame';

/** `/settings/profile`: display name and profile image. */
export default function ProfileSettingsPage() {
  return (
    <UserSettingsFrame path="/settings/profile">
      {({ settings, isSaving, updateProfile, succeed, fail }) => (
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
      )}
    </UserSettingsFrame>
  );
}
