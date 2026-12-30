/**
 * What a card of the step "Connections" says of query history (#1349, mock
 * 03): the switch with the counts, why there is none, or what is missing. It
 * never keeps a person from going on.
 */
import { useId, useState, type ReactNode } from 'react';
import { Box, Button, FormControlLabel, Skeleton, Switch, Typography } from '@mui/material';
import type { CatalogConnection } from '../../../services/catalog';
import { queryHistoryErrorMessage, type ConnectionQueryHistory } from '../../../services/connectionQueryHistory';
import { QueryHistoryPermission } from '../../connections/QueryHistoryPermission';
import { plural } from '../runs/runReport';
import type { ConnectionHistories } from './useConnectionHistories';

function Words({ tone = 'text.secondary', id, children }: { tone?: string; id?: string; children: ReactNode }) {
  return (
    <Typography id={id} variant="body2" sx={{ color: tone, minWidth: 0, overflowWrap: 'anywhere' }}>
      {children}
    </Typography>
  );
}

export interface QueryHistoryBlockProps {
  connection: CatalogConnection;
  histories: ConnectionHistories;
  /** The connection is ticked: there is something to choose. */
  checked: boolean;
  /** The choice of the draft; without one the connection's own setting counts. */
  choice: boolean | undefined;
  onChoice: (on: boolean) => void;
  canWrite: boolean;
  /** The way in for a connection without a history. */
  sqlFiles: ReactNode;
}

/** The words and controls of one card, or null when there is nothing to say. */
export function QueryHistoryBlock({ connection, histories, checked, choice, onChoice, canWrite, sqlFiles }: QueryHistoryBlockProps) {
  const state = histories.stateOf(connection.id);
  if (!state || state.status === 'none') return null;
  // Counting can take a while; the card says nothing it may have to take back
  if (state.status === 'loading') return checked ? <Block><Skeleton aria-hidden width="60%" /></Block> : null;
  if (state.status === 'failed' || (state.history.available && state.history.access === 'unknown')) {
    if (connection.kind === 'files') return null;
    return (
      <Block>
        <Box sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', columnGap: 1 }}>
          <Words>{state.status === 'failed' ? 'Knecta could not check the query history.' : 'The data source did not answer, so its query history could not be checked.'} You can go on without it.</Words>
          <Button size="small" aria-label={`Check again: ${connection.name}`} onClick={() => histories.reload(connection.id)} sx={{ minHeight: 44, flexShrink: 0 }}>
            Check again
          </Button>
        </Box>
      </Block>
    );
  }
  const { history } = state;
  if (!history.available) {
    // Switched off for everyone: only the other way in is worth a word
    if (connection.kind === 'files' || !checked) return null;
    return (
      <Block>
        <Words>You can add SQL files your team uses. The agent learns from them.</Words>
        {sqlFiles}
      </Block>
    );
  }
  if (connection.kind === 'files') {
    return (
      <Block>
        <Words>Files keep no query history. Nothing to set.</Words>
      </Block>
    );
  }
  if (!history.supported || history.access === 'not_supported') {
    return (
      <Block>
        <Words>Query history is not available for this type yet. You can add SQL files your team uses instead.</Words>
        {sqlFiles}
      </Block>
    );
  }
  if (history.access === 'needs_permission') {
    return (
      <Block>
        <QueryHistoryPermission grantSql={history.grantSql} connectionName={connection.name}>
          <Words tone="warning.main">Query history needs one permission from your administrator.</Words>
        </QueryHistoryPermission>
      </Block>
    );
  }
  if (!checked) {
    return (
      <Block>
        <Words>{countsText(history) ?? 'Knecta can learn from its query history.'}</Words>
      </Block>
    );
  }
  return (
    <Block>
      <HistorySwitch connection={connection} history={history} histories={histories} choice={choice} onChoice={onChoice} canWrite={canWrite} />
    </Block>
  );
}

const Block = ({ children }: { children: ReactNode }) => <Box sx={{ px: 2, pb: 1.5, display: 'flex', flexDirection: 'column', alignItems: 'stretch', gap: 0.5, minWidth: 0 }}>{children}</Box>;

/** "48,200 queries by 37 people in the last 90 days"; null while they are not counted. */
function countsText({ summary }: ConnectionQueryHistory): string | null {
  if (!summary) return null;
  const period = `in the last ${plural(summary.days, 'day', 'days')}`;
  return summary.queries === 0 ? `No queries ${period}` : `${plural(summary.queries, 'query', 'queries')} by ${plural(summary.people, 'person', 'people')} ${period}`;
}

type HistorySwitchProps = Pick<QueryHistoryBlockProps, 'connection' | 'histories' | 'choice' | 'onChoice' | 'canWrite'> & { history: ConnectionQueryHistory };

function HistorySwitch({ connection, history, histories, choice, onChoice, canWrite }: HistorySwitchProps) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const help = useId();
  const mayTurnOn = canWrite && history.excludeLogins !== null;
  const shortWindow = history.windowDays !== null && history.windowDays < history.days;

  const change = async (on: boolean) => {
    setError(null);
    if (on && !history.enabled) {
      setBusy(true);
      try {
        await histories.switchOn(connection.id);
      } catch (err) {
        setError(queryHistoryErrorMessage(err));
        return;
      } finally {
        setBusy(false);
      }
    }
    onChoice(on);
  };

  return (
    <>
      <FormControlLabel
        control={
          <Switch
            // Off for the connection is off for the run, whatever was chosen before
            checked={history.enabled && (choice ?? true)}
            disabled={busy || (!history.enabled && !mayTurnOn)}
            onChange={(e) => void change(e.target.checked)}
            inputProps={{ 'aria-label': `Learn from query history: ${connection.name}`, 'aria-describedby': help }}
          />
        }
        label="Learn from query history"
        slotProps={{ typography: { variant: 'body2', sx: { fontWeight: 600 } } }}
        sx={{ minHeight: 44, mr: 0 }}
      />
      <Words id={help}>
        {history.enabled
          ? (countsText(history) ?? `The queries of the last ${plural(Math.min(history.days, history.windowDays ?? history.days), 'day', 'days')}`)
          : mayTurnOn
            ? 'It is off for this connection. Switching it on here switches it on for every model that uses the connection.'
            : 'It is off for this connection. Someone who may edit connections can switch it on.'}
      </Words>
      {shortWindow && (
        <Words>
          This login can look back {plural(history.windowDays ?? 0, 'day', 'days')} only, not {history.days}.
        </Words>
      )}
      {error && (
        <Typography role="alert" variant="body2" color="error.main">
          {error}
        </Typography>
      )}
    </>
  );
}
