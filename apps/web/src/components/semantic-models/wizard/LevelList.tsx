/** The databases of a connection or the schemas of a database: a filter, one page of names, and what is shown of how many (#1343). */
import { Box, Button, ButtonBase, InputAdornment, TextField, Typography } from '@mui/material';
import { alpha } from '@mui/material/styles';
import { Search as SearchIcon } from '@mui/icons-material';
import { catalogReasonText, schemaLabel, type CatalogDatabase, type CatalogSchema } from '../../../services/catalog';
import { ErrorBanner, ListSkeleton } from '../../../ui';
import type { CatalogLevel } from './useCatalogLevel';

const n = (v: number) => v.toLocaleString('en-US');

export interface LevelListProps<T> {
  level: CatalogLevel<T>;
  /** "databases", "schemas", "buckets", "folders". */
  noun: string;
  selected: string | null;
  onSelect: (item: T) => void;
  autoFocus?: boolean;
}

export function LevelList<T extends CatalogDatabase | CatalogSchema>({ level, noun, selected, onSelect, autoFocus }: LevelListProps<T>) {
  const { data, loading, error, page } = level;
  const pages = data?.totalPages ?? 1;
  const items = data?.items ?? [];
  let footer = '';
  if (loading) footer = `Reading the ${noun}...`;
  else if (data && items.length === 0) footer = level.q ? `No ${noun} have this in their name.` : `No ${noun} are visible. The connection's user needs access.`;
  else if (data) footer = data.total > items.length ? `Showing ${n(items.length)} of ${n(data.total)}. Type to find another.` : `Showing ${items.length === 1 ? 'the only one' : `all ${n(data.total)}`}${level.q ? ' with this name' : ''}.`;

  return (
    <Box sx={{ display: 'flex', flexDirection: 'column', gap: 1, minWidth: 0 }}>
      <TextField
        fullWidth
        size="small"
        type="search"
        placeholder={`Filter ${noun}`}
        value={level.typed}
        onChange={(e) => level.setTyped(e.target.value)}
        autoFocus={autoFocus}
        inputProps={{ 'aria-label': `Filter ${noun}`, maxLength: 200 }}
        InputProps={{
          sx: { minHeight: 44 },
          startAdornment: (
            <InputAdornment position="start">
              <SearchIcon fontSize="small" aria-hidden />
            </InputAdornment>
          ),
        }}
      />
      <ErrorBanner error={error} onRetry={level.refresh} retryLabel="Try again" />
      {!data && loading && <ListSkeleton rows={3} />}
      {items.length > 0 && (
        // As high as eight names; the rest scrolls, so that the step stays short
        <Box component="ul" role="list" aria-label={noun} aria-busy={loading} sx={{ listStyle: 'none', m: 0, p: 0, maxHeight: 368, overflowY: 'auto' }}>
          {items.map((item) => {
            const chosen = item.name === selected;
            const label = schemaLabel(item.name);
            const count = 'tableCount' in item ? item.tableCount : undefined;
            const reason = 'tableCount' in item && count === null ? catalogReasonText(item.reason) : undefined;
            return (
              <Box component="li" key={item.name}>
                <ButtonBase
                  aria-pressed={chosen}
                  onClick={() => onSelect(item)}
                  title={reason && `Not counted: ${reason}`}
                  sx={{
                    display: 'flex', width: '100%', minHeight: 44, px: 1.5, gap: 1.5, justifyContent: 'space-between', textAlign: 'left', borderRadius: 1, border: 1, borderColor: 'transparent', typography: 'body2',
                    '&:hover, &.Mui-focusVisible': { bgcolor: 'action.hover' },
                    '&.Mui-focusVisible': { borderColor: 'primary.main' },
                    ...(chosen && { borderColor: 'primary.main', bgcolor: (t) => alpha(t.palette.primary.main, 0.12) }),
                  }}
                >
                  <Box component="span" sx={{ fontWeight: 600, minWidth: 0, overflowWrap: 'anywhere' }}>
                    {label}
                  </Box>
                  {'default' in item && item.default && (
                    <Typography component="span" variant="caption" color="text.secondary" sx={{ flexShrink: 0 }}>
                      saved
                    </Typography>
                  )}
                  {typeof count === 'number' && (
                    <Typography component="span" variant="caption" color="text.secondary" aria-label={`${n(count)} ${count === 1 ? 'table' : 'tables'}`} sx={{ flexShrink: 0, fontVariantNumeric: 'tabular-nums' }}>
                      {n(count)}
                    </Typography>
                  )}
                </ButtonBase>
              </Box>
            );
          })}
        </Box>
      )}
      <Typography role="status" variant="caption" color="text.secondary" sx={{ px: 0.5, minHeight: 20 }}>
        {footer}
      </Typography>
      {pages > 1 && (
        <Box sx={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 1 }}>
          <Typography variant="caption" color="text.secondary" sx={{ px: 0.5 }}>
            Page {n(page)} of {n(pages)}
          </Typography>
          <Box sx={{ display: 'flex', gap: 0.5 }}>
            <Button size="small" aria-label={`Previous ${noun}`} disabled={page === 1} onClick={() => level.setPage(page - 1)} sx={{ minHeight: 44 }}>
              Previous
            </Button>
            <Button size="small" aria-label={`Next ${noun}`} disabled={page >= pages} onClick={() => level.setPage(page + 1)} sx={{ minHeight: 44 }}>
              Next
            </Button>
          </Box>
        </Box>
      )}
    </Box>
  );
}
