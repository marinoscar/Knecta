import { AllowlistTable } from '../../components/admin/AllowlistTable';
import { AdminSettingsPage } from './AdminSettingsPage';

/** `/admin/settings/allowlist`: the email addresses allowed to sign in. */
export default function AllowlistPage() {
  return (
    <AdminSettingsPage path="/admin/settings/allowlist">
      <AllowlistTable />
    </AdminSettingsPage>
  );
}
