import { GroupList } from '../../components/admin/groups/GroupList';
import { AdminSettingsPage } from './AdminSettingsPage';

/** `/admin/settings/groups`: the groups that items are shared with. */
export default function GroupsPage() {
  return (
    <AdminSettingsPage path="/admin/settings/groups">
      <GroupList />
    </AdminSettingsPage>
  );
}
