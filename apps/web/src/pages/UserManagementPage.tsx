import { useState } from 'react';
import { Box, Tabs, Tab, Paper } from '@mui/material';
import { Navigate } from 'react-router-dom';
import { usePermissions } from '../hooks/usePermissions';
import { UserList } from '../components/admin/UserList';
import { AllowlistTable } from '../components/admin/AllowlistTable';
import { PageContainer, PageHeader } from '../ui';

interface TabPanelProps {
  children?: React.ReactNode;
  index: number;
  value: number;
}

function TabPanel({ children, value, index }: TabPanelProps) {
  return (
    <div role="tabpanel" hidden={value !== index}>
      {value === index && children}
    </div>
  );
}

export default function UserManagementPage() {
  const { hasPermission } = usePermissions();
  const [tabIndex, setTabIndex] = useState(0);

  // Check permission - require users:read to access
  if (!hasPermission('users:read')) {
    return <Navigate to="/" replace />;
  }

  return (
    <PageContainer width="wide">
      <PageHeader title="User Management" subtitle="Manage users and email allowlist" />

      <Paper variant="outlined">
        <Tabs
          value={tabIndex}
          onChange={(_, newValue) => setTabIndex(newValue)}
          variant="scrollable"
          allowScrollButtonsMobile
          sx={{ borderBottom: 1, borderColor: 'divider' }}
        >
          <Tab label="Users" />
          <Tab label="Allowlist" />
        </Tabs>

        <Box sx={{ p: { xs: 2, sm: 3 } }}>
          <TabPanel value={tabIndex} index={0}>
            <UserList />
          </TabPanel>

          <TabPanel value={tabIndex} index={1}>
            <AllowlistTable />
          </TabPanel>
        </Box>
      </Paper>
    </PageContainer>
  );
}
