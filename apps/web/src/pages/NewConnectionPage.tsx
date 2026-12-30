/**
 * "New connection" (`/connections/new`, #895): the only way to create a
 * connection. From the New semantic model wizard (router state `FromWizardState`)
 * it leads back there; opened any other way it leads to the Connections page.
 */
import { useEffect, useRef } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { Alert, Box, Button, Paper, Typography } from '@mui/material';
import { useCanCreateConnections } from '../components/access/useItemAccess';
import { ConnectionForm } from '../components/connections/ConnectionForm';
import { FROM_WIZARD, draftPath, type AddedConnectionState, type FromWizardState } from '../components/semantic-models/wizard/newConnectionLink';
import { usePermissions } from '../hooks/usePermissions';
import { createConnection, testNewConnection } from '../services/api';
import type { CreateConnectionPayload } from '../types';
import { CardSkeleton, PageContainer, PageHeader } from '../ui';

const TITLE = 'New connection';
const TO_CONNECTIONS = { to: '/connections', label: 'Connections' };

const plural = (count: number, one: string) => `${count.toLocaleString('en-US')} ${one}${count === 1 ? '' : 's'}`;

/** The tables chosen in the wizard, which wait in its draft. Nothing without a table. */
function SelectionKept({ tables, sources }: Pick<FromWizardState, 'tables' | 'sources'>) {
  if (!tables) return null;
  return (
    <Paper variant="outlined" role="status" sx={{ display: 'flex', alignItems: 'center', gap: 1.5, px: 2, py: 1.5, mb: 2 }}>
      <Box
        aria-hidden
        sx={{ flexShrink: 0, minWidth: 28, height: 28, px: 0.75, borderRadius: 14, display: 'grid', placeItems: 'center', bgcolor: 'secondary.main', color: 'secondary.contrastText', typography: 'body2', fontWeight: 600 }}
      >
        {tables.toLocaleString('en-US')}
      </Box>
      <Typography variant="body2" sx={{ minWidth: 0 }}>
        Your selection is kept while you are here: {plural(tables, 'table')} from {plural(sources, 'source')}.
      </Typography>
    </Paper>
  );
}

export default function NewConnectionPage() {
  const navigate = useNavigate();
  const { hasPermission } = usePermissions();
  const { mayCreate, asking, failed } = useCanCreateConnections();
  const state = useLocation().state as FromWizardState | null;
  const fromWizard = state?.from === FROM_WIZARD.from ? state : null;
  const back = fromWizard ? { to: draftPath(fromWizard.draftId), label: 'Back to New semantic model' } : TO_CONNECTIONS;

  // A save that ends after the person left does not take them elsewhere
  const here = useRef(true);
  useEffect(() => {
    here.current = true;
    return () => {
      here.current = false;
    };
  }, []);

  if (!mayCreate) {
    return (
      <PageContainer width="narrow">
        <PageHeader title={TITLE} back={back} />
        {asking ? (
          <CardSkeleton />
        ) : failed ? (
          <Alert severity="error">Knecta could not find out whether you can add connections. Reload the page to try again.</Alert>
        ) : (
          <Alert severity="error">Only an administrator can add connections. Ask one to add it and to share it with you.</Alert>
        )}
      </PageContainer>
    );
  }

  const save = async (data: CreateConnectionPayload) => {
    const { id } = await createConnection(data);
    if (!here.current) return;
    // `replace`: the browser's Back does not return to a form that was saved
    if (fromWizard) navigate(back.to, { replace: true, state: { addedConnection: id } satisfies AddedConnectionState });
    else navigate(`${TO_CONNECTIONS.to}?${new URLSearchParams({ connection: id }).toString()}`, { replace: true });
  };

  return (
    <PageContainer width="narrow">
      <PageHeader
        title={TITLE}
        back={back}
        subtitle={
          fromWizard
            ? 'After saving you return to New semantic model, with this connection picked.'
            : 'Connect a database or storage account to build semantic models and import data.'
        }
      />
      {fromWizard && <SelectionKept tables={fromWizard.tables} sources={fromWizard.sources} />}
      <ConnectionForm onSave={(data) => save(data as CreateConnectionPayload)} onTestNew={testNewConnection}>
        {({ fields, error, isSubmitting, isTesting, testDisabled, test, submit }) => (
          <Paper
            variant="outlined"
            component="form"
            aria-label={TITLE}
            noValidate
            onSubmit={(e: React.FormEvent) => {
              e.preventDefault();
              if (!isSubmitting) submit();
            }}
            sx={{ p: { xs: 2, sm: 3 }, minWidth: 0 }}
          >
            {fields}
            {/* Beside the button that was pressed: the top of the form may be off the screen */}
            {error && <Box sx={{ mt: 2 }}>{error}</Box>}
            <Box
              sx={{
                display: 'flex',
                flexDirection: { xs: 'column-reverse', sm: 'row' },
                justifyContent: 'flex-end',
                gap: 1,
                mt: 3,
                '& > .MuiButton-root': { minHeight: { xs: 44, sm: 'auto' } },
              }}
            >
              <Button color="inherit" disabled={isSubmitting} onClick={() => navigate(back.to)}>
                Cancel
              </Button>
              {hasPermission('connections:test') && (
                <Button variant="outlined" disabled={testDisabled} onClick={test}>
                  {isTesting ? 'Testing…' : 'Test connection'}
                </Button>
              )}
              <Button type="submit" variant="contained" disabled={isSubmitting}>
                {isSubmitting ? 'Saving…' : fromWizard ? 'Save and go back' : 'Save'}
              </Button>
            </Box>
          </Paper>
        )}
      </ConnectionForm>
    </PageContainer>
  );
}
