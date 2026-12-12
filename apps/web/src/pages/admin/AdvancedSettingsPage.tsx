import { SystemSettingsEditor } from '../../components/admin/SystemSettingsEditor';
import { SystemSettingsFrame } from './SystemSettingsFrame';

/** `/admin/settings/advanced`: the raw system settings object as JSON. */
export default function AdvancedSettingsPage() {
  return (
    <SystemSettingsFrame path="/admin/settings/advanced">
      {({ settings, disabled, updateSettings }) => <SystemSettingsEditor settings={settings} onSave={updateSettings} disabled={disabled} />}
    </SystemSettingsFrame>
  );
}
