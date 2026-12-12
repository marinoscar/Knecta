import { UserList } from '../../components/admin/UserList';
import { AdminSettingsPage } from './AdminSettingsPage';

/** `/admin/settings/users`: everyone who has signed in, their roles and activation. */
export default function UsersPage() {
  return (
    <AdminSettingsPage path="/admin/settings/users">
      <UserList />
    </AdminSettingsPage>
  );
}
