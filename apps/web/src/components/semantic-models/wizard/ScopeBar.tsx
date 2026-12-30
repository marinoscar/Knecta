/** Where the search looks (#1343): connection, database, schema and type, the tables people query (#1349), and those the documents name. */
import { useId, useState, type ReactNode } from 'react';
import { Box, Button, Chip, Menu, MenuItem, Popover, Typography } from '@mui/material';
import { ArrowDropDown as OpenIcon, Check as CheckIcon } from '@mui/icons-material';
import { schemaLabel, type CatalogConnection, type CatalogDatabase, type CatalogSchema, type CatalogTableType } from '../../../services/catalog';
import { LevelList } from './LevelList';
import { levelWords } from './levelWords';
import { useCatalogLevel } from './useCatalogLevel';
import type { TablePicker } from './useTablePicker';
import { queriedLabel, type UsedConnection } from './useTableUsage';

const n = (v: number) => v.toLocaleString('en-US');

/** "Connection Almacén de ventas ▾" and what it opens. `popup` says what that is to a screen reader. */
function ScopeButton({ label, value, popup, children }: { label: string; value: string; popup: 'menu' | 'dialog'; children: (anchor: HTMLElement | null, close: () => void, labelledBy: string) => ReactNode }) {
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const id = useId();
  return (
    <>
      <Button
        id={id}
        variant="outlined"
        color="inherit"
        aria-haspopup={popup}
        aria-expanded={anchor !== null}
        endIcon={<OpenIcon />}
        onClick={(e) => setAnchor(e.currentTarget)}
        sx={{ minHeight: 44, maxWidth: '100%', borderColor: 'divider', color: 'text.secondary', fontWeight: 400, whiteSpace: 'nowrap' }}
      >
        {label}
        <Box component="span" sx={{ ml: 0.75, color: 'text.primary', fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis' }}>
          {value}
        </Box>
      </Button>
      {children(anchor, () => setAnchor(null), id)}
    </>
  );
}

interface Choice<T> {
  value: T;
  label: string;
}

function ScopeMenu<T extends string | null>({ label, choices, value, onChoose }: { label: string; choices: readonly Choice<T>[]; value: T; onChoose: (value: T) => void }) {
  return (
    <ScopeButton label={label} value={choices.find((c) => c.value === value)?.label ?? choices[0].label} popup="menu">
      {(anchor, close, labelledBy) => (
        <Menu anchorEl={anchor} open={anchor !== null} onClose={close} MenuListProps={{ 'aria-labelledby': labelledBy }}>
          {choices.map((c) => (
            <MenuItem
              key={c.value ?? ''}
              role="menuitemradio"
              aria-checked={c.value === value}
              selected={c.value === value}
              onClick={() => {
                onChoose(c.value);
                close();
              }}
              sx={{ minHeight: 44, whiteSpace: 'normal', overflowWrap: 'anywhere' }}
            >
              <CheckIcon fontSize="small" aria-hidden sx={{ mr: 1, visibility: c.value === value ? 'visible' : 'hidden' }} />
              {c.label}
            </MenuItem>
          ))}
        </Menu>
      )}
    </ScopeButton>
  );
}

/** Long lists open with a filter, a page at a time. Read only when it opens. */
function ScopeLevel({ connection, database, selected, onChoose }: { connection: CatalogConnection; database?: string; selected: string | null; onChoose: (name: string | null) => void }) {
  const words = levelWords(connection);
  const level = useCatalogLevel<CatalogDatabase | CatalogSchema>(connection.id, database);
  const one = database === undefined ? words.database : words.schema;
  return (
    <Box sx={{ width: 340, maxWidth: '100%', p: 1.5, display: 'flex', flexDirection: 'column', gap: 1 }}>
      <Button color="inherit" aria-pressed={selected === null} onClick={() => onChoose(null)} sx={{ minHeight: 44, justifyContent: 'flex-start', px: 1.5 }}>
        Any {one}
      </Button>
      <LevelList level={level} noun={database === undefined ? words.databases : words.schemas} selected={selected} onSelect={(item) => onChoose(item.name)} autoFocus />
    </Box>
  );
}

function LevelScope({ label, value, blocked, children }: { label: string; value: string; blocked: string | null; children: (close: () => void) => ReactNode }) {
  return (
    <ScopeButton label={label} value={value} popup="dialog">
      {(anchor, close, labelledBy) => (
        <Popover
          open={anchor !== null}
          anchorEl={anchor}
          onClose={close}
          anchorOrigin={{ vertical: 'bottom', horizontal: 'left' }}
          slotProps={{ paper: { role: 'dialog', 'aria-labelledby': labelledBy, sx: { mt: 0.5 } } }}
        >
          {blocked ? (
            <Typography tabIndex={-1} variant="body2" sx={{ p: 2 }}>
              {blocked}
            </Typography>
          ) : (
            children(close)
          )}
        </Popover>
      )}
    </ScopeButton>
  );
}

const capital = (word: string) => word[0].toUpperCase() + word.slice(1);

/** A filter that is on or off. */
function ToggleChip({ label, on, onToggle }: { label: string; on: boolean; onToggle: () => void }) {
  return (
    <Chip
      component="button"
      type="button"
      clickable
      variant="outlined"
      color={on ? 'primary' : 'default'}
      label={label}
      aria-pressed={on}
      onClick={onToggle}
      sx={{ height: 44, borderRadius: 22, px: 0.75, typography: 'body2', fontWeight: 600, ...(on && { bgcolor: 'action.selected' }) }}
    />
  );
}

/** `used`: the connections in scope whose query history can be read. */
export function ScopeBar({ picker, used }: { picker: TablePicker; used: readonly UsedConnection[] }) {
  const { finder, sources } = picker;
  const { scope, documents } = finder;
  const queried = finder.queried && used.length > 0;
  const connection = sources.find((c) => c.id === scope.connectionId);
  const words = levelWords(connection);
  // A connection with a saved database may be searched in that one only
  const databases = connection && !connection.databaseName ? finder.databaseCounts[connection.id] : undefined;

  const kinds = new Set((connection ? [connection] : sources).map((c) => c.kind));
  const types: Choice<CatalogTableType | null>[] = [
    { value: null, label: kinds.has('warehouse') ? (kinds.has('files') ? 'Any' : 'Tables and views') : 'Files' },
    ...(kinds.has('warehouse') ? [{ value: 'table', label: 'Tables' } as const, { value: 'view', label: 'Views' } as const] : []),
    ...(kinds.size > 1 ? [{ value: 'files', label: 'Files' } as const] : []),
  ];

  return (
    <Box role="group" aria-label="Where to search" sx={{ display: 'flex', flexWrap: 'wrap', gap: 1 }}>
      <ScopeMenu
        label="Connection"
        value={scope.connectionId}
        choices={[...(sources.length > 1 ? [{ value: null, label: `Any of ${n(sources.length)}` }] : []), ...sources.map((c) => ({ value: c.id, label: c.name }))]}
        onChoose={(connectionId) => finder.setScope({ connectionId })}
      />
      <LevelScope
        label={capital(words.database)}
        value={scope.database ?? (databases !== undefined && databases > 1 ? `Any of ${n(databases)}` : 'Any')}
        blocked={connection ? null : 'Choose a connection first.'}
      >
        {(close) =>
          connection && (
            <ScopeLevel
              connection={connection}
              selected={scope.database}
              onChoose={(database) => {
                finder.setScope({ database });
                close();
              }}
            />
          )
        }
      </LevelScope>
      <LevelScope
        label={capital(words.schema)}
        value={scope.schema === null ? 'Any' : schemaLabel(scope.schema)}
        blocked={connection ? (scope.database === null ? `Choose a ${words.database} first.` : null) : 'Choose a connection first.'}
      >
        {(close) =>
          connection &&
          scope.database !== null && (
            <ScopeLevel
              connection={connection}
              database={scope.database}
              selected={scope.schema}
              onChoose={(schema) => {
                finder.setScope({ schema });
                close();
              }}
            />
          )
        }
      </LevelScope>
      {/* The query history does not tell a table from a view */}
      {types.length > 1 && !queried && <ScopeMenu label="Type" value={types.some((t) => t.value === scope.type) ? scope.type : null} choices={types} onChoose={(type) => finder.setScope({ type })} />}
      {used.length > 0 && <ToggleChip label={queriedLabel(used)} on={queried} onToggle={() => finder.setQueried(!queried)} />}
      <ToggleChip label="In your documents" on={documents} onToggle={() => finder.setDocuments(!documents)} />
    </Box>
  );
}
