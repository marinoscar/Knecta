import { UISettings } from '../../components/admin/UISettings';
import { SystemSettingsFrame } from './SystemSettingsFrame';

/** `/admin/settings/interface`: interface options for every user. */
export default function InterfaceSettingsPage() {
  return (
    <SystemSettingsFrame path="/admin/settings/interface" width="default">
      {({ settings, disabled, save }) => <UISettings settings={settings.ui} onSave={(ui) => save('ui', ui)} disabled={disabled} />}
    </SystemSettingsFrame>
  );
}
