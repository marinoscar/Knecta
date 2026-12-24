/**
 * Connection → database → schema, as a tree a keyboard can walk: arrows move
 * and open, Enter chooses where the table list looks. One flat list of rows;
 * `aria-level` gives the depth.
 */
import { useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { Box, CircularProgress, Typography } from '@mui/material';
import { alpha, type Theme } from '@mui/material/styles';
import { ChevronRight as ClosedIcon, ExpandMore as OpenIcon, FolderOutlined as FilesIcon, StorageOutlined as WarehouseIcon } from '@mui/icons-material';
import { catalogReasonText, schemaLabel, type CatalogConnection } from '../../../services/catalog';
import { databaseKey } from './useCatalogTree';
import { schemaKey } from './useTableSelection';
import type { TablePicker } from './useTablePicker';

/** Schemas shown per database before "Show more". */
const SCHEMAS_SHOWN = 100;

interface Row {
  key: string;
  level: 1 | 2 | 3;
  parent: string | null;
  label: string;
  /** The row's words for a screen reader, when the label and count do not say enough. */
  spoken?: string;
  secondary?: string;
  count?: ReactNode;
  icon?: ReactNode;
  mono?: boolean;
  disabled?: boolean;
  selected?: boolean;
  /** Undefined: the row has nothing under it. */
  expanded?: boolean;
  busy?: boolean;
  onOpen?: () => void;
  onClose?: () => void;
  /** Enter, Space or a click on the row. */
  onChoose?: () => void;
  /** A message in place of a node. */
  note?: boolean;
}

const n = (v: number) => v.toLocaleString('en-US');

export function ConnectionTree({ picker }: { picker: TablePicker }) {
  const { tree, visible, scope, setScope, selection } = picker;
  const [showMore, setShowMore] = useState<Record<string, number>>({});
  const [focused, setFocused] = useState<string | null>(null);
  const refs = useRef(new Map<string, HTMLElement>());

  const isScope = (id: string, database?: string, schema?: string) => scope.kind === 'node' && scope.connectionId === id && scope.database === database && scope.schema === schema;

  const connectionNote = (c: CatalogConnection): string => {
    const parts = [picker.typeLabelOf(c)];
    if (!c.capabilities.discovery) return [...parts, 'Knecta cannot list its tables yet'].join(' · ');
    const test = picker.tests[c.id]?.state;
    if (test === 'testing') parts.push('testing the connection');
    else if (test === 'failed') parts.push('the last test failed');
    else if (picker.needsTest(c.id)) parts.push('not tested yet');
    const level = tree.databases[c.id];
    if (level?.status === 'ready') parts.push(`${n(level.items.length)} ${c.kind === 'files' ? (level.items.length === 1 ? 'bucket' : 'buckets') : level.items.length === 1 ? 'database' : 'databases'}`);
    else if (!level && parts.length === 1) parts.push('not opened yet');
    const chosen = selection.counts.get(c.id);
    if (chosen) parts.push(`${n(chosen)} selected`);
    return parts.join(' · ');
  };

  const rows: Row[] = [];
  const note = (key: string, level: 2 | 3, parent: string, label: string, onChoose?: () => void, busy?: boolean) => rows.push({ key, level, parent, label, note: true, onChoose, busy });

  for (const c of visible) {
    const expandable = c.capabilities.discovery;
    const expanded = expandable && tree.expanded.has(c.id);
    const total = expandable ? tree.tableCount(c) : undefined;
    rows.push({
      key: c.id,
      level: 1,
      parent: null,
      label: c.name,
      secondary: connectionNote(c),
      count: total === undefined ? undefined : n(total),
      spoken: [c.name, connectionNote(c), total === undefined ? null : `${n(total)} tables`].filter(Boolean).join(', '),
      icon: c.kind === 'files' ? <FilesIcon fontSize="small" /> : <WarehouseIcon fontSize="small" />,
      disabled: !expandable,
      selected: isScope(c.id),
      ...(expandable
        ? {
            expanded,
            onOpen: () => tree.open(c.id),
            onClose: () => tree.close(c.id),
            onChoose: () => {
              tree.open(c.id);
              setScope({ kind: 'node', connectionId: c.id });
            },
          }
        : {}),
    });
    if (!expanded) continue;
    const databases = tree.databases[c.id];
    if (!databases || databases.status === 'loading') note(`${c.id}:note`, 2, c.id, 'Loading...', undefined, true);
    else if (databases.status === 'error') note(`${c.id}:note`, 2, c.id, `${databases.message} Try again`, () => tree.retry(c.id));
    else if (databases.items.length === 0) note(`${c.id}:note`, 2, c.id, "No database is visible. The connection's user needs access to one. Try again", () => tree.retry(c.id));
    else
      for (const d of databases.items) {
        const dbKey = databaseKey(c.id, d);
        const dbExpanded = tree.expanded.has(dbKey);
        const dbTotal = tree.tableCount(c, d);
        rows.push({
          key: dbKey,
          level: 2,
          parent: c.id,
          label: d,
          mono: true,
          count: dbTotal === undefined ? undefined : n(dbTotal),
          spoken: dbTotal === undefined ? d : `${d}, ${n(dbTotal)} tables`,
          selected: isScope(c.id, d),
          expanded: dbExpanded,
          onOpen: () => tree.open(c.id, d),
          onClose: () => tree.close(c.id, d),
          onChoose: () => {
            tree.open(c.id, d);
            setScope({ kind: 'node', connectionId: c.id, database: d });
          },
        });
        if (!dbExpanded) continue;
        const schemas = tree.schemas[dbKey];
        if (!schemas || schemas.status === 'loading') note(`${dbKey}:note`, 3, dbKey, 'Loading...', undefined, true);
        else if (schemas.status === 'error') note(`${dbKey}:note`, 3, dbKey, `${schemas.message} Try again`, () => tree.retry(c.id, d));
        else if (schemas.items.length === 0)
          note(
            `${dbKey}:note`,
            3,
            dbKey,
            c.kind === 'files' ? 'No folder is visible. Check that the credentials can list it. Try again' : "No schema is visible. The connection's role needs USAGE on the schemas and SELECT on their tables. Try again",
            () => tree.retry(c.id, d),
          );
        else {
          const limit = showMore[dbKey] ?? SCHEMAS_SHOWN;
          for (const s of schemas.items.slice(0, limit)) {
            const key = schemaKey(c.id, d, s.name);
            const chosen = selection.counts.get(key) ?? 0;
            const label = schemaLabel(s.name);
            const count = s.tableCount === null ? (chosen ? `${n(chosen)} selected` : 'Not counted') : `${n(chosen)} of ${n(s.tableCount)}`;
            rows.push({
              key,
              level: 3,
              parent: dbKey,
              label,
              mono: label === s.name,
              secondary: s.tableCount === null ? sentence(catalogReasonText(s.reason)) : undefined,
              count: (
                <Box component="span" sx={chosen ? { color: 'primary.main', fontWeight: 600 } : undefined}>
                  {count}
                </Box>
              ),
              spoken: s.tableCount === null ? `${label}, ${n(chosen)} selected, tables not counted: ${catalogReasonText(s.reason)}` : `${label}, ${n(chosen)} of ${n(s.tableCount)} tables selected`,
              selected: isScope(c.id, d, s.name),
              onChoose: () => setScope({ kind: 'node', connectionId: c.id, database: d, schema: s.name }),
            });
          }
          const uncounted = schemas.items.filter((s) => s.tableCount === null).length;
          if (uncounted > 0) note(`${dbKey}:recount`, 3, dbKey, `${uncounted === 1 ? '1 schema was' : `${n(uncounted)} schemas were`} not counted. Try again`, () => tree.retry(c.id, d));
          const rest = schemas.items.length - limit;
          if (rest > 0) note(`${dbKey}:more`, 3, dbKey, `Show ${n(Math.min(rest, SCHEMAS_SHOWN))} more of ${n(rest)}`, () => setShowMore((m) => ({ ...m, [dbKey]: limit + SCHEMAS_SHOWN })));
        }
      }
  }

  // Exactly one row takes part in the Tab order
  const tabStop = rows.some((r) => r.key === focused) ? focused : (rows.find((r) => r.selected)?.key ?? rows[0]?.key);
  const focus = (key: string | null | undefined) => {
    if (!key) return;
    setFocused(key);
    refs.current.get(key)?.focus();
  };
  const onKeyDown = (e: KeyboardEvent, row: Row, i: number) => {
    const act: Record<string, () => void> = {
      ArrowDown: () => focus(rows[i + 1]?.key),
      ArrowUp: () => focus(rows[i - 1]?.key),
      Home: () => focus(rows[0]?.key),
      End: () => focus(rows[rows.length - 1]?.key),
      ArrowRight: () => (row.expanded === false ? row.onOpen?.() : row.expanded && rows[i + 1]?.parent === row.key ? focus(rows[i + 1].key) : undefined),
      ArrowLeft: () => (row.expanded ? row.onClose?.() : focus(row.parent)),
      Enter: () => row.onChoose?.(),
      ' ': () => row.onChoose?.(),
    };
    if (!act[e.key] || e.ctrlKey || e.metaKey || e.altKey) return;
    e.preventDefault();
    act[e.key]();
  };

  return (
    <Box role="tree" aria-label="Connections" sx={{ display: 'flex', flexDirection: 'column', gap: 0.25 }}>
      {rows.map((row, i) => (
        <Box
          key={row.key}
          ref={(el: HTMLElement | null) => {
            if (el) refs.current.set(row.key, el);
            else refs.current.delete(row.key);
          }}
          role="treeitem"
          aria-level={row.level}
          aria-label={row.spoken ?? row.label}
          aria-expanded={row.expanded}
          aria-selected={Boolean(row.selected)}
          aria-disabled={row.disabled || undefined}
          aria-busy={row.busy || undefined}
          tabIndex={row.key === tabStop ? 0 : -1}
          onFocus={() => setFocused(row.key)}
          onKeyDown={(e) => onKeyDown(e, row, i)}
          onClick={row.onChoose}
          sx={{
            display: 'flex',
            alignItems: 'center',
            gap: 0.5,
            minHeight: { xs: 44, md: row.level === 1 ? 44 : 36 },
            pl: (row.level - 1) * 1.5,
            pr: 1,
            py: 0.5,
            borderRadius: 1,
            cursor: row.onChoose ? 'pointer' : 'default',
            color: row.disabled ? 'text.secondary' : undefined,
            ...(row.selected ? { bgcolor: (t: Theme) => alpha(t.palette.primary.main, 0.16) } : row.onChoose ? { '&:hover': { bgcolor: 'action.hover' } } : {}),
            '&:focus-visible': { outline: 2, outlineStyle: 'solid', outlineColor: 'primary.main', outlineOffset: -2 },
          }}
        >
          <Box
            aria-hidden
            data-testid={row.expanded === undefined ? undefined : 'tree-toggle'}
            onClick={
              row.expanded === undefined
                ? undefined
                : (e) => {
                    e.stopPropagation();
                    if (row.expanded) row.onClose?.();
                    else row.onOpen?.();
                  }
            }
            sx={{ flexShrink: 0, alignSelf: 'stretch', display: 'grid', placeItems: 'center', width: { xs: 44, md: 28 }, my: -0.5, color: 'text.secondary' }}
          >
            {row.busy ? <CircularProgress size={14} /> : row.expanded === undefined ? null : row.expanded ? <OpenIcon fontSize="small" /> : <ClosedIcon fontSize="small" />}
          </Box>
          {row.icon && (
            <Box aria-hidden sx={{ display: 'flex', color: 'text.secondary', mr: 0.5 }}>
              {row.icon}
            </Box>
          )}
          <Box sx={{ flex: '1 1 0', minWidth: 0 }}>
            <Typography
              variant="body2"
              color={row.note && row.onChoose ? 'primary' : row.note ? 'text.secondary' : undefined}
              sx={{ fontWeight: row.level === 1 ? 600 : 400, overflowWrap: 'anywhere', ...(row.mono ? { fontFamily: 'monospace' } : {}) }}
            >
              {row.label}
            </Typography>
            {row.secondary && (
              <Typography variant="caption" color="text.secondary" sx={{ display: 'block', lineHeight: 1.35 }}>
                {row.secondary}
              </Typography>
            )}
          </Box>
          {row.count !== undefined && (
            <Typography component="span" variant="body2" color="text.secondary" sx={{ flexShrink: 0, fontVariantNumeric: 'tabular-nums' }}>
              {row.count}
            </Typography>
          )}
        </Box>
      ))}
    </Box>
  );
}

const sentence = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
