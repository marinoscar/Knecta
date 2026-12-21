/**
 * The "kind of" tree of Browse (BO.12): one level at a time (`GET
 * /business/hierarchy?parent=`), loaded when a branch is opened. A concept
 * with several parents is listed under each, tagged "2 parents". Choosing a
 * concept filters the table to the kinds of it.
 */
import { useCallback, useEffect, useState } from 'react';
import { Box, ButtonBase, Chip, IconButton, Skeleton, Typography } from '@mui/material';
import { ArrowDropDown as OpenIcon, ArrowRight as ClosedIcon } from '@mui/icons-material';
import { getHierarchy } from '../../../services/businessOntology';
import type { HierarchyLevel } from '../../../services/businessOntology';
import { ErrorBanner } from '../../../ui';

/** Rows asked for per level. */
export const TREE_LEVEL_LIMIT = 500;

export interface KindTreeProps {
  ontologyId: string;
  /** The chosen concept (URL `kind`). */
  selected: string | null;
  onSelect: (name: string | null) => void;
}

interface LevelState {
  loading: boolean;
  level: HierarchyLevel | null;
  error: string | null;
}

const ROOT = '';

export function KindTree({ ontologyId, selected, onSelect }: KindTreeProps) {
  const [levels, setLevels] = useState<Record<string, LevelState>>({});
  /** Open branches, by path (a concept can appear under several parents). */
  const [open, setOpen] = useState<Set<string>>(new Set());

  const load = useCallback(
    (parent: string) => {
      setLevels((prev) => (prev[parent]?.level || prev[parent]?.loading ? prev : { ...prev, [parent]: { loading: true, level: null, error: null } }));
      getHierarchy(ontologyId, parent || undefined, TREE_LEVEL_LIMIT)
        .then((level) => setLevels((prev) => ({ ...prev, [parent]: { loading: false, level, error: null } })))
        .catch((err: unknown) =>
          setLevels((prev) => ({ ...prev, [parent]: { loading: false, level: null, error: err instanceof Error ? err.message : 'Failed to load' } })),
        );
    },
    [ontologyId],
  );

  useEffect(() => {
    setLevels({});
    setOpen(new Set());
    load(ROOT);
  }, [load]);

  const toggle = (path: string, name: string) => {
    const opening = !open.has(path);
    setOpen((prev) => {
      const next = new Set(prev);
      if (opening) next.add(path);
      else next.delete(path);
      return next;
    });
    if (opening && !levels[name]) load(name);
  };

  const renderLevel = (parent: string, depth: number, path: string): React.ReactNode => {
    const state = levels[parent];
    if (!state || state.loading) {
      return (
        <Box role="status" aria-label="Loading" sx={{ pl: depth * 2 + 1, py: 0.5 }}>
          <Skeleton width="70%" />
          <Skeleton width="50%" />
        </Box>
      );
    }
    if (state.error) return <ErrorBanner error={state.error} />;
    const level = state.level!;
    if (depth === 0 && level.rows.length === 0) {
      return (
        <Typography variant="body2" color="text.secondary" sx={{ px: 1, py: 1 }}>
          No concepts yet.
        </Typography>
      );
    }
    return (
      <Box component="ul" role={depth === 0 ? 'tree' : 'group'} aria-label={depth === 0 ? 'Kinds of things' : undefined} sx={{ listStyle: 'none', m: 0, p: 0 }}>
        {level.rows.map((row) => {
          const rowPath = `${path}/${row.name}`;
          const isOpen = open.has(rowPath);
          const hasChildren = row.children > 0;
          const isSelected = selected === row.name;
          const label = row.displayName || row.name;
          return (
            <Box
              component="li"
              key={rowPath}
              role="treeitem"
              aria-expanded={hasChildren ? isOpen : undefined}
              aria-selected={isSelected}
              aria-label={label}
            >
              <Box
                sx={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: 0.5,
                  pl: depth * 2,
                  borderRadius: 1,
                  bgcolor: isSelected ? 'action.selected' : undefined,
                }}
              >
                {hasChildren ? (
                  <IconButton
                    size="small"
                    aria-label={`${isOpen ? 'Close' : 'Open'} ${label}`}
                    onClick={() => toggle(rowPath, row.name)}
                    sx={{ width: { xs: 44, sm: 28 }, height: { xs: 44, sm: 28 } }}
                  >
                    {isOpen ? <OpenIcon /> : <ClosedIcon />}
                  </IconButton>
                ) : (
                  <Box sx={{ width: { xs: 44, sm: 28 }, flex: 'none' }} />
                )}
                <ButtonBase
                  onClick={() => onSelect(isSelected ? null : row.name)}
                  aria-pressed={isSelected}
                  sx={{
                    flex: 1,
                    minWidth: 0,
                    justifyContent: 'flex-start',
                    gap: 1,
                    py: 0.75,
                    pr: 1,
                    minHeight: { xs: 44, sm: 32 },
                    borderRadius: 1,
                    textAlign: 'left',
                    '&.Mui-focusVisible': { outline: 2, outlineStyle: 'solid', outlineColor: 'primary.main' },
                  }}
                >
                  <Typography variant="body2" sx={{ flex: 1, fontWeight: depth === 0 ? 600 : 400 }} noWrap>
                    {label}
                  </Typography>
                  {row.parents.length > 1 && (
                    <Chip size="small" variant="outlined" label={`${row.parents.length} parents`} sx={{ height: 20, fontSize: 11 }} />
                  )}
                  {row.descendants > 0 && (
                    <Typography variant="caption" color="text.secondary" aria-label={`${row.descendants} kinds`}>
                      {row.descendants}
                    </Typography>
                  )}
                </ButtonBase>
              </Box>
              {isOpen && renderLevel(row.name, depth + 1, rowPath)}
            </Box>
          );
        })}
        {level.total > level.rows.length && (
          <Typography component="li" variant="caption" color="text.secondary" sx={{ pl: depth * 2 + 1, py: 0.5 }}>
            {level.total - level.rows.length} more not listed. Use the table filters.
          </Typography>
        )}
      </Box>
    );
  };

  return renderLevel(ROOT, 0, '');
}
