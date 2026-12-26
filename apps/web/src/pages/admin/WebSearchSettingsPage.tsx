import { WebSearchSettingsForm } from '../../components/admin/WebSearchSettingsForm';
import { SystemSettingsFrame } from './SystemSettingsFrame';

/** `/admin/settings/web-search`: let the Data Agent search the web, for everyone (#982). */
export default function WebSearchSettingsPage() {
  return (
    <SystemSettingsFrame path="/admin/settings/web-search" width="default">
      {({ settings, disabled, save }) => (
        <WebSearchSettingsForm
          enabled={settings.features?.webSearchEnabled === true}
          // Only this key: the server merges `features`, so other stored keys stay.
          onSave={(webSearchEnabled) => save('features', { webSearchEnabled })}
          disabled={disabled}
        />
      )}
    </SystemSettingsFrame>
  );
}
