import { DefaultProviderSettings } from '../../components/settings/DefaultProviderSettings';
import { UserSettingsFrame } from './UserSettingsFrame';

/** `/settings/ai-provider`: the default AI provider. */
export default function AiProviderSettingsPage() {
  return (
    <UserSettingsFrame path="/settings/ai-provider">
      {({ settings, isSaving, updateDefaultProvider, succeed, fail }) => (
        <DefaultProviderSettings
          currentProvider={settings.defaultProvider}
          disabled={isSaving}
          onProviderChange={async (provider) => {
            try {
              await updateDefaultProvider(provider);
              succeed('Default provider updated');
            } catch (err) {
              fail(err, 'Failed to update default provider');
            }
          }}
        />
      )}
    </UserSettingsFrame>
  );
}
