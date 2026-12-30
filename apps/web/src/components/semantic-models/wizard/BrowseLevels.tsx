/** "Or browse, one level at a time" (#1343): databases, their schemas, and a schema to take whole or to open. */
import { useEffect } from 'react';
import { Alert, Box, Button, MenuItem, Paper, TextField, Typography } from '@mui/material';
import { MAX_RUN_TABLES, catalogReasonText, listingReasonText, schemaLabel, type CatalogConnection, type CatalogDatabase, type CatalogSchema } from '../../../services/catalog';
import { LevelList } from './LevelList';
import { levelWords } from './levelWords';
import { SelectedChip } from './SelectedChip';
import { useCatalogLevel } from './useCatalogLevel';
import type { TablePicker } from './useTablePicker';
import { schemaKey } from './useTableSelection';

const n = (v: number) => v.toLocaleString('en-US');
const capital = (word: string) => word[0].toUpperCase() + word.slice(1);
const CARD = { p: { xs: 1.5, sm: 2 }, minWidth: 0, display: 'flex', flexDirection: 'column', gap: 1 } as const;

export function BrowseLevels({ picker }: { picker: TablePicker }) {
  const { finder, sources } = picker;
  const { connectionId } = finder.browse;
  const connection = sources.find((c) => c.id === connectionId);
  return (
    <Box component="section" aria-label="Browse" sx={{ display: 'flex', flexDirection: 'column', gap: 1.5, minWidth: 0 }}>
      <Typography component="h2" variant="overline" color="text.secondary" sx={{ lineHeight: 1.6 }}>
        Or browse, one level at a time
      </Typography>
      {sources.length > 1 && (
        <TextField select size="small" label="Connection to browse" value={connection?.id ?? ''} onChange={(e) => finder.setBrowse({ connectionId: e.target.value })} sx={{ maxWidth: { sm: 360 }, '& .MuiInputBase-root .MuiSelect-select.MuiInputBase-input': { minHeight: 44, boxSizing: 'border-box', display: 'flex', alignItems: 'center' } }}>
          {sources.map((c) => (
            <MenuItem key={c.id} value={c.id} sx={{ minHeight: 44 }}>
              {c.name}
            </MenuItem>
          ))}
        </TextField>
      )}
      {connection && <Levels key={connection.id} connection={connection} picker={picker} />}
    </Box>
  );
}

function Levels({ connection, picker }: { connection: CatalogConnection; picker: TablePicker }) {
  const { finder } = picker;
  const words = levelWords(connection);
  const databases = useCatalogLevel<CatalogDatabase>(connection.id);
  const { data, q } = databases;

  // A saved database is where the person starts, also when it is on a later page; so is the only one there is
  const start = data?.items.find((d) => d.default)?.name ?? (data && !q ? (data.total === 1 ? data.items[0]?.name : (connection.databaseName ?? undefined)) : undefined);
  const { countDatabases, setBrowse } = finder;
  const chosen = finder.browse.database;
  const all = data && !q && data.listing?.status !== 'saved_only' ? data.total : null;
  useEffect(() => {
    if (all !== null) countDatabases(connection.id, all);
    if (chosen === null && start !== undefined) setBrowse({ database: start });
    // The two functions are new on every render and only set state
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [all, chosen, start, connection.id]);

  const schemas = useCatalogLevel<CatalogSchema>(chosen === null ? null : connection.id, chosen ?? undefined);
  const listing = data?.listing;
  const partly = listing?.status === 'saved_only' && listing.reason !== 'not_supported' ? listing : null;
  // A data lake connection on one bucket has folders to choose from and nothing above them
  const oneLevel = connection.kind === 'files' && !partly && finder.databaseCounts[connection.id] === 1 && chosen !== null;

  return (
    <>
      <Box sx={{ display: 'grid', gap: 1.5, alignItems: 'start', gridTemplateColumns: { xs: 'minmax(0, 1fr)', sm: oneLevel ? 'minmax(0, 1fr)' : 'repeat(2, minmax(0, 1fr))' } }}>
        {!oneLevel && (
          <Paper variant="outlined" sx={CARD}>
            <LevelTitle text={capital(words.databases)} total={data && !q ? data.total : null} />
            {partly && (
              <Alert
                severity="warning"
                sx={{ flexWrap: 'wrap' }}
                action={
                  <Button color="inherit" size="small" onClick={databases.refresh} sx={{ minHeight: 44 }}>
                    Try again
                  </Button>
                }
              >
                Only the saved {words.database} is listed: {listingReasonText(partly.reason)}.
              </Alert>
            )}
            <LevelList level={databases} noun={words.databases} selected={chosen} onSelect={(d) => finder.setBrowse({ database: d.name })} />
          </Paper>
        )}
        <Paper variant="outlined" sx={CARD}>
          <LevelTitle text={chosen === null ? capital(words.schemas) : `${capital(words.schemas)} in ${chosen}`} total={schemas.data && !schemas.q ? schemas.data.total : null} />
          {chosen === null ? (
            <Typography variant="body2" color="text.secondary">
              Choose a {words.database} to see its {words.schemas}.
            </Typography>
          ) : (
            <LevelList level={schemas} noun={words.schemas} selected={finder.browse.schema?.name ?? null} onSelect={(schema) => finder.setBrowse({ schema })} />
          )}
        </Paper>
      </Box>
      {chosen !== null && finder.browse.schema && <SchemaCard connection={connection} database={chosen} schema={finder.browse.schema} picker={picker} />}
    </>
  );
}

function LevelTitle({ text, total }: { text: string; total: number | null }) {
  return (
    <Typography component="h3" variant="subtitle2" sx={{ overflowWrap: 'anywhere' }}>
      {text}
      {total !== null && ` · ${n(total)}`}
    </Typography>
  );
}

function SchemaCard({ connection, database, schema: { name, tableCount, reason }, picker }: { connection: CatalogConnection; database: string; schema: CatalogSchema; picker: TablePicker }) {
  const { many, finder } = picker;
  const words = levelWords(connection);
  const filter = { connectionIds: [connection.id], database, schema: name };
  const adding = many.isAdding(filter);
  const chosen = picker.selection.counts.get(schemaKey(connection.id, database, name)) ?? 0;
  const over = (tableCount ?? 0) > MAX_RUN_TABLES || many.isTooLarge(filter);
  const item = connection.kind === 'files' ? 'file' : 'table';

  let help = `Take the whole ${words.schema} in one click, or open it to pick ${item}s.`;
  if (tableCount === 0) help = `There is nothing to choose in this ${words.schema}.`;
  else if (over) help = `This is more than a model takes (${n(MAX_RUN_TABLES)}). Open the ${words.schema} to pick tables or to search in it.`;
  const buttons = { minHeight: 44, justifyContent: 'flex-start', px: 2 } as const;

  return (
    <Paper variant="outlined" component="section" aria-label={`${words.schema} ${schemaLabel(name)}`} sx={{ ...CARD, gap: 1.25 }}>
      <Box sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 1 }}>
        <Typography component="h3" variant="subtitle1" sx={{ fontWeight: 600, overflowWrap: 'anywhere' }}>
          {schemaLabel(name)}
          {tableCount !== null && ` · ${n(tableCount)} ${connection.kind === 'files' ? (tableCount === 1 ? 'file' : 'files') : tableCount === 1 ? 'table or view' : 'tables and views'}`}
        </Typography>
        {chosen > 0 && <SelectedChip count={chosen} />}
      </Box>
      <Typography variant="body2" color="text.secondary">
        {help}
        {tableCount === null && reason && ` Its tables were not counted: ${catalogReasonText(reason)}.`}
      </Typography>
      {tableCount !== 0 && (
        <>
          {!over && (
            <Button variant="contained" disabled={adding} onClick={() => void many.addFilter(filter)} sx={buttons}>
              {adding ? 'Adding...' : `Add the whole ${words.schema}`}
            </Button>
          )}
          <Button variant="outlined" onClick={() => finder.openSchema(connection.id, database, name)} sx={buttons}>
            {tableCount === null ? `Open its ${item}s` : `Open the ${tableCount === 1 ? item : `${n(tableCount)} ${item}s`}`}
          </Button>
        </>
      )}
    </Paper>
  );
}
