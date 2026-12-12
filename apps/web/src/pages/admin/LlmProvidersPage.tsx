import { LlmProviderSettings } from '../../components/admin/LlmProviderSettings';
import { AdminSettingsPage } from './AdminSettingsPage';

/** `/admin/settings/llm-providers`: add, test and choose the default AI providers. */
export default function LlmProvidersPage() {
  return (
    <AdminSettingsPage path="/admin/settings/llm-providers">
      <LlmProviderSettings />
    </AdminSettingsPage>
  );
}
