import { Box } from '@mui/material';
import { Storage as StorageIcon } from '@mui/icons-material';
import { EmptyState } from '../../ui';

/**
 * What `/agent` shows when the user has no ontology ready to ask (epic #397, §6):
 * a pointer to home, where setup is guided. A stand-in for home's first-run
 * guidance (`components/home/FirstRun.tsx`, #402), which replaces it once merged.
 */
export function AgentSetupNotice() {
  return (
    <Box data-testid="agent-setup-notice" sx={{ flex: 1, minHeight: 0, overflowY: 'auto', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
      <EmptyState
        Icon={StorageIcon}
        title="Set up your data first"
        body="Chats ask an ontology that is ready. Connect a database and build an ontology from home, then ask your first question."
        action={{ key: 'home', label: 'Go to home', to: '/' }}
      />
    </Box>
  );
}
