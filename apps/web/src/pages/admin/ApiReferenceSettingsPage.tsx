import { ApiReferenceSettingsForm } from '../../components/admin/ApiReferenceSettingsForm';
import { SystemSettingsFrame } from './SystemSettingsFrame';

/** `/admin/settings/api-reference`: switch the API reference on or off, open it, and how to call the API (#808). */
export default function ApiReferenceSettingsPage() {
  return (
    <SystemSettingsFrame path="/admin/settings/api-reference" width="default">
      {({ settings, disabled, save }) => (
        <ApiReferenceSettingsForm settings={settings.apiDocs} onSave={(apiDocs) => save('apiDocs', apiDocs)} disabled={disabled} />
      )}
    </SystemSettingsFrame>
  );
}
