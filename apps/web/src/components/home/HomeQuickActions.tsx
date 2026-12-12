import { Card, CardContent, Stack, Button, Divider, Typography } from '@mui/material';
import {
  Add as AddIcon,
  AccountTree as AccountTreeIcon,
  Hub as HubIcon,
  SmartToy as SmartToyIcon,
  Settings as SettingsIcon,
  People as PeopleIcon,
} from '@mui/icons-material';
import { useNavigate } from 'react-router-dom';
import { usePermissions } from '../../hooks/usePermissions';

export function HomeQuickActions() {
  const navigate = useNavigate();
  const { isAdmin } = usePermissions();

  return (
    <Card variant="outlined" component="section" aria-label="Quick Actions">
      <CardContent sx={{ p: { xs: 2, sm: 3 }, '&:last-child': { pb: { xs: 2, sm: 3 } } }}>
        <Typography variant="h6" component="h2" sx={{ mb: 2 }}>
          Quick Actions
        </Typography>

        <Stack spacing={1}>
          <Button
            fullWidth
            variant="outlined"
            startIcon={<AddIcon />}
            onClick={() => navigate('/connections')}
            sx={{ justifyContent: 'flex-start', minHeight: 44 }}
          >
            New Connection
          </Button>

          <Button
            fullWidth
            variant="outlined"
            startIcon={<AccountTreeIcon />}
            onClick={() => navigate('/semantic-models/new')}
            sx={{ justifyContent: 'flex-start', minHeight: 44 }}
          >
            Generate Model
          </Button>

          <Button
            fullWidth
            variant="outlined"
            startIcon={<HubIcon />}
            onClick={() => navigate('/ontologies')}
            sx={{ justifyContent: 'flex-start', minHeight: 44 }}
          >
            New Ontology
          </Button>

          <Button
            fullWidth
            variant="outlined"
            startIcon={<SmartToyIcon />}
            onClick={() => navigate('/agent')}
            sx={{ justifyContent: 'flex-start', minHeight: 44 }}
          >
            Start Conversation
          </Button>

          {isAdmin && (
            <>
              <Divider sx={{ my: 1 }} />

              <Button
                fullWidth
                variant="outlined"
                startIcon={<SettingsIcon />}
                onClick={() => navigate('/admin/settings')}
                sx={{ justifyContent: 'flex-start', minHeight: 44 }}
              >
                System Settings
              </Button>

              <Button
                fullWidth
                variant="outlined"
                startIcon={<PeopleIcon />}
                onClick={() => navigate('/admin/settings/users')}
                sx={{ justifyContent: 'flex-start', minHeight: 44 }}
              >
                User Management
              </Button>
            </>
          )}
        </Stack>
      </CardContent>
    </Card>
  );
}
