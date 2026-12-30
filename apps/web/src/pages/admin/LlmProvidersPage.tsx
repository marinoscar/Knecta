import { useState } from 'react';
import AddIcon from '@mui/icons-material/Add';

import { LlmProviderSettings } from '../../components/admin/LlmProviderSettings';
import { AdminSettingsPage } from './AdminSettingsPage';

/** `/admin/settings/llm-providers`: the providers with their models, one card each. */
export default function LlmProvidersPage() {
  const [adding, setAdding] = useState(false);
  return (
    <AdminSettingsPage
      path="/admin/settings/llm-providers"
      panel={false}
      primary={{ key: 'add', label: 'Add provider', Icon: AddIcon, onClick: () => setAdding(true) }}
    >
      <LlmProviderSettings adding={adding} onAddingChange={setAdding} />
    </AdminSettingsPage>
  );
}
