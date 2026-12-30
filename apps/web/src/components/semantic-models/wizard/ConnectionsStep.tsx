/**
 * The step "Connections" (mock 03): one card per connection, with a tick. What
 * a chosen connection has to say stands under its name (`SourceProblem`), and
 * whether Knecta can learn from its query history (`QueryHistoryBlock`, #1349).
 */
import { useMemo, useState, type ReactNode } from 'react';
import { Link as RouterLink } from 'react-router-dom';
import { Alert, Box, Button, Card, Checkbox, Skeleton, Typography } from '@mui/material';
import { Add as AddIcon } from '@mui/icons-material';
import { MAX_RUN_CONNECTIONS, catalogReasonText, type CatalogConnection } from '../../../services/catalog';
import { usePermissions } from '../../../hooks/usePermissions';
import { usePolling } from '../../../hooks/usePolling';
import { CATCHES_UP, ConnectionNotice, EmptyState, ErrorBanner, useConfirm } from '../../../ui';
import { useAddedParts } from '../context/contextDraft';
import { FOLLOW_MS, followReading, isBeingRead } from '../context/contextUploads';
import { sourcesOfSelection } from '../runs/runSources';
import { TableSearchField } from '../tables';
import type { DraftSession } from './draftSession';
import { QueryHistoryBlock } from './QueryHistoryBlock';
import { SourceProblem, TestProblem } from './SourceProblem';
import { SqlFilesButton } from './SqlFilesButton';
import { Hint, SidePanel, StepButtons, StepPanel } from './WizardStep';
import { FROM_WIZARD, NEW_CONNECTION, type FromWizardState } from './newConnectionLink';
import { useConnectionHistories } from './useConnectionHistories';
import type { TablePicker } from './useTablePicker';

/** From this many on, the list has a search box. */
const FILTER_FROM = 10;
const LIST = { display: 'flex', flexDirection: 'column', gap: 2, m: 0, p: 0, listStyle: 'none' };

const n = (v: number) => v.toLocaleString('en-US');

export interface ConnectionsStepProps {
  picker: TablePicker;
  session: DraftSession;
  /** What the person chose, per connection; without a choice the connection's own setting counts. */
  queryHistory: Readonly<Record<string, boolean>>;
  onQueryHistory: (connectionId: string, on: boolean) => void;
  onBack: () => void;
  onNext: () => void;
}

export function ConnectionsStep({ picker, session, queryHistory, onQueryHistory, onBack, onNext }: ConnectionsStepProps) {
  const { tree, connectionIds, lost, selection } = picker;
  const confirm = useConfirm();
  // The history itself says whether the person's level on the connection is enough
  const canSetHistory = usePermissions().hasPermission('connections:write');
  const [typed, setTyped] = useState('');
  const word = typed.trim().toLowerCase();
  const filterable = tree.connections.length >= FILTER_FROM;
  const shown = filterable && word ? tree.connections.filter((c) => c.name.toLowerCase().includes(word)) : tree.connections;
  const deleted = lost.filter((id) => !picker.connectionOf(id));
  const full = connectionIds.length >= MAX_RUN_CONNECTIONS;
  const added = picker.saved;

  // In a long list only what is chosen is asked about: each question reaches a data source
  const asked = useMemo(
    () => tree.connections.filter((c) => c.capabilities.discovery && (!filterable || connectionIds.includes(c.id))).map((c) => c.id),
    [tree.connections, filterable, connectionIds],
  );
  const histories = useConnectionHistories(asked);
  const isAvailable = asked.some((id) => {
    const state = histories.stateOf(id);
    return state?.status === 'ready' && state.history.available;
  });
  const reading = useAddedParts(session.context).some(isBeingRead);
  const { failing } = usePolling(() => followReading(session.context, session.files), { active: reading, intervalMs: FOLLOW_MS });

  const toggle = async (id: string, name: string) => {
    if (!connectionIds.includes(id)) return picker.chooseConnection(id);
    const tables = selection.counts.get(id) ?? 0;
    const ok =
      tables === 0 ||
      (await confirm({
        title: `Take out ${name}?`,
        body: `Its ${tables === 1 ? 'chosen table leaves' : `${n(tables)} chosen tables leave`} the model too.`,
        confirmLabel: 'Take out',
      }));
    if (ok) picker.dropConnection(id);
  };

  const state: FromWizardState = { ...FROM_WIZARD, draftId: session.id, tables: selection.tables.size, sources: sourcesOfSelection(selection.tables.values()).length };
  const link = { component: RouterLink, to: NEW_CONNECTION, state };

  return (
    <>
      <StepPanel
        label="Connections"
        help={
          <>
            <SidePanel title="Which ones to pick">
              <Hint>Pick the connections that hold the tables this model covers. You choose the tables in the next step.</Hint>
              <Hint>Tables of different connections can be related. The agent checks their keys on a sample first.</Hint>
            </SidePanel>
            {isAvailable && (
              <SidePanel title="About query history">
                <Hint>The data source keeps it for the whole connection, so it is switched on here.</Hint>
                <Hint>Knecta uses only the queries that touch the tables you pick next, and replaces the values typed in them. It keeps no query text.</Hint>
              </SidePanel>
            )}
          </>
        }
      >
        {added && (
          <Alert severity="success" role="status" sx={{ overflowWrap: 'anywhere' }}>
            {added.name} was saved{picker.tests[added.id]?.state === 'ok' && ' and tested'}.
          </Alert>
        )}
        <ErrorBanner error={tree.error} onRetry={() => void tree.reload()} retryLabel="Try again" />
        {tree.status === 'loading' && (
          <Box role="status" aria-label="Loading the connections" sx={LIST}>
            {[0, 1, 2].map((i) => (
              <Skeleton key={i} variant="rounded" height={82} />
            ))}
          </Box>
        )}
        {tree.status === 'ready' && tree.connections.length === 0 && (
          <EmptyState
            title="There are no connections yet"
            body={picker.canAddConnection ? 'Add one to choose its tables. It takes a host, a login and a test.' : 'Ask an administrator to add one.'}
          />
        )}
        {filterable && <TableSearchField label="Search connections" value={typed} onChange={setTyped} />}
        {(shown.length > 0 || deleted.length > 0) && (
          <Box component="ul" role="list" aria-label="Connections" sx={LIST}>
            {deleted.map((id) => (
              <ConnectionCard key={id} name="Connection not available" type="It was deleted, or you have no access to it any more" checked onToggle={() => void toggle(id, 'the connection that is not available')}>
                <SourceProblem tone="error.main" action={false}>
                  Untick it to go on.
                </SourceProblem>
              </ConnectionCard>
            ))}
            {shown.map((c) => (
              <ChoosableConnection key={c.id} connection={c} picker={picker} full={full} onToggle={() => void toggle(c.id, c.name)}>
                <QueryHistoryBlock
                  connection={c}
                  histories={histories}
                  checked={connectionIds.includes(c.id)}
                  choice={queryHistory[c.id]}
                  onChoice={(on) => onQueryHistory(c.id, on)}
                  canWrite={canSetHistory}
                  sqlFiles={<SqlFilesButton session={session} connectionName={c.name} />}
                />
              </ChoosableConnection>
            ))}
          </Box>
        )}
        {failing && <ConnectionNotice sx={{ mb: 0 }}>The files are still being read. {CATCHES_UP}</ConnectionNotice>}
        {filterable && word && shown.length === 0 && <Typography color="text.secondary">No connection has “{typed.trim()}” in its name.</Typography>}
        {full && <Alert severity="info">This is the most connections a model takes: {MAX_RUN_CONNECTIONS}.</Alert>}
        {picker.canAddConnection && (
          <Button {...link} variant="outlined" startIcon={<AddIcon />} sx={{ minHeight: 44, alignSelf: { xs: 'stretch', sm: 'flex-start' } }}>
            New connection
          </Button>
        )}
      </StepPanel>
      <StepButtons onBack={onBack} next="Next: tables" disabled={tree.status !== 'ready' || connectionIds.length === 0 || lost.length > 0} onNext={onNext} />
    </>
  );
}

function ChoosableConnection({ connection: c, picker, full, onToggle, children }: { connection: CatalogConnection; picker: TablePicker; full: boolean; onToggle: () => void; children: ReactNode }) {
  const listable = c.capabilities.discovery;
  const checked = picker.connectionIds.includes(c.id);
  const label = picker.typeLabelOf(c);
  return (
    <ConnectionCard
      name={c.name}
      type={c.kind === 'files' && label !== 'Data import' ? `Files in ${label}` : label}
      checked={checked}
      // One that cannot be used can still be taken out
      disabled={!checked && (!listable || full)}
      onToggle={onToggle}
    >
      {!listable && (
        <SourceProblem tone={checked ? 'error.main' : 'text.secondary'} action={false}>
          {catalogReasonText('no_discovery')}.
        </SourceProblem>
      )}
      {listable && checked && <TestProblem connection={c} picker={picker} />}
      {listable && children}
    </ConnectionCard>
  );
}

interface ConnectionCardProps {
  name: string;
  type: string;
  checked: boolean;
  disabled?: boolean;
  onToggle: () => void;
  /** What there is to say or to set about it. */
  children?: ReactNode;
}

function ConnectionCard({ name, type, checked, disabled, onToggle, children }: ConnectionCardProps) {
  return (
    <Card component="li" variant="outlined" sx={{ flexShrink: 0, bgcolor: 'transparent', borderColor: checked ? 'primary.main' : 'divider', '&:focus-within': { borderColor: 'primary.main' } }}>
      <Box component="label" sx={{ display: 'flex', alignItems: 'flex-start', gap: 0.5, p: 1.5, pr: 2, cursor: disabled ? 'default' : 'pointer' }}>
        <Checkbox checked={checked} disabled={disabled} onChange={onToggle} sx={{ width: 44, height: 44, mt: '-4px' }} />
        <Box component="span" sx={{ flex: '1 1 0', minWidth: 0, py: 0.5, opacity: disabled ? 0.6 : 1 }}>
          <Typography component="span" variant="subtitle1" sx={{ display: 'block', fontWeight: 600, lineHeight: 1.4, overflowWrap: 'anywhere' }}>
            {name}
          </Typography>
          <Typography component="span" variant="body2" color="text.secondary" sx={{ display: 'block' }}>
            {type}
          </Typography>
        </Box>
      </Box>
      {children && <Box sx={{ pl: '44px' }}>{children}</Box>}
    </Card>
  );
}
