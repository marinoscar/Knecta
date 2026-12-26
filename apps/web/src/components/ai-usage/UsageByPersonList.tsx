// "By person" of the AI usage page: a table from `md`, cards below, with a last
// row for everyone. A name opens that person's page.
import { Box, Link, Paper, Stack, TablePagination, Typography } from '@mui/material';
import type { ReactNode } from 'react';
import { Link as RouterLink } from 'react-router-dom';

import type { UsageTotals, UsageUserRow } from '../../types/aiUsage';
import { ResponsiveList, type Column } from '../../ui';
import { BudgetMeter, BudgetStateChip } from './BudgetMeter';
import { TokenCount } from './TokenCount';
import { TOKEN_TYPES } from './tokenTypes';

export const USAGE_PAGE_SIZES = [25, 50, 100];

export const personName = (person: { displayName: string | null; email: string | null }): string => person.displayName || person.email || 'No person';

export interface UsageByPersonListProps {
  rows: readonly UsageUserRow[];
  /** The last row; null on a list of one person. */
  everyone: { people: number; totals: UsageTotals } | null;
  /** Where a person's name leads. */
  personPath: (userId: string) => string;
  /** The page shown, from 1; null shows no pagination. */
  paging: { page: number; pageSize: number; total: number; onPage: (page: number) => void; onPageSize: (pageSize: number) => void } | null;
}

type Item = { key: string; figures: UsageTotals; person: UsageUserRow | null; name: string };

export function UsageByPersonList({ rows, everyone, personPath, paging }: UsageByPersonListProps) {
  const items: Item[] = rows.map((row) => ({ key: row.userId ?? 'no-person', figures: row, person: row, name: personName(row) }));
  if (everyone) {
    items.push({ key: 'everyone', figures: everyone.totals, person: null, name: `All ${everyone.people.toLocaleString()} ${everyone.people === 1 ? 'person' : 'people'}` });
  }

  const nameOf = ({ person, name }: Item) =>
    person?.userId ? (
      <Link component={RouterLink} to={personPath(person.userId)} variant="subtitle2" underline="hover" sx={{ display: 'inline-flex', alignItems: 'center', minHeight: { xs: 44, md: 0 }, overflowWrap: 'anywhere' }}>
        {name}
      </Link>
    ) : (
      <Typography variant="subtitle2" component="div">
        {name}
      </Typography>
    );
  const secondOf = ({ person }: Item) =>
    person && (
      <Typography variant="caption" color="text.secondary" component="div" sx={{ overflowWrap: 'anywhere' }}>
        {person.userId ? (person.displayName ? person.email : null) : 'Deleted accounts, and calls nobody started'}
      </Typography>
    );
  // Calls without a person count toward no cap.
  const meterOf = ({ person }: Item) => (person?.userId ? <BudgetMeter {...person.today} /> : null);
  const bold = (item: Item) => (item.person ? undefined : { fontWeight: 600 });

  const columns: Column<Item>[] = [
    { key: 'person', header: 'Person', render: (item) => <>{nameOf(item)}{secondOf(item)}</> },
    { key: 'calls', header: 'Calls', align: 'right', render: (item) => <Box component="span" sx={bold(item)}>{item.figures.calls.toLocaleString()}</Box> },
    ...TOKEN_TYPES.map(
      (type): Column<Item> => ({
        key: type.key,
        header: type.key === 'cachedInputTokens' ? <Box component="span" sx={{ display: 'inline-block', whiteSpace: 'normal', width: 52 }}>{type.label}</Box> : type.label,
        align: 'right',
        // Between 900 and 1200 px they would not fit beside the admin rail; the person's page has them.
        hideBelow: 'lg',
        render: (item) => <TokenCount value={item.figures[type.key]} sx={bold(item)} />,
      }),
    ),
    { key: 'total', header: 'Total', align: 'right', render: (item) => <TokenCount value={item.figures.totalTokens} sx={{ fontWeight: 600 }} /> },
    { key: 'today', header: 'Today', width: 110, render: meterOf },
    { key: 'state', header: 'Cap', render: ({ person }) => (person ? <BudgetStateChip state={person.today.state} /> : null) },
  ];

  const renderCard = (item: Item) => (
    <Paper variant="outlined" sx={{ p: 2, minWidth: 0 }}>
      <Stack direction="row" spacing={1} sx={{ justifyContent: 'space-between', alignItems: 'center' }}>
        {nameOf(item)}
        {item.person && <BudgetStateChip state={item.person.today.state} />}
      </Stack>
      {secondOf(item)}
      <Box sx={{ display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: 1.5, mt: 1.5 }}>
        <Fact label="Total">
          <TokenCount value={item.figures.totalTokens} sx={{ fontWeight: 600 }} />
        </Fact>
        <Fact label="Calls">{item.figures.calls.toLocaleString()}</Fact>
        {TOKEN_TYPES.map((type) => (
          <Fact key={type.key} label={type.label}>
            <TokenCount value={item.figures[type.key]} />
          </Fact>
        ))}
        {item.person?.userId && <Fact label="Today">{meterOf(item)}</Fact>}
      </Box>
    </Paper>
  );

  return (
    <Box sx={{ '& .MuiTableCell-root': { px: { md: 1, xl: 1.5 } } }}>
      <ResponsiveList
        items={items}
        columns={columns}
        renderCard={renderCard}
        getKey={(item) => item.key}
        aria-label="Usage by person"
        footer={
          paging && (
            <TablePagination
              component="div"
              count={paging.total}
              page={Math.min(paging.page - 1, Math.max(0, Math.ceil(paging.total / paging.pageSize) - 1))}
              onPageChange={(_, next) => paging.onPage(next + 1)}
              rowsPerPage={paging.pageSize}
              onRowsPerPageChange={(e) => paging.onPageSize(Number(e.target.value))}
              rowsPerPageOptions={USAGE_PAGE_SIZES}
              labelRowsPerPage="Rows"
            />
          )
        }
      />
    </Box>
  );
}

/** One labelled fact on a phone card. */
function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <Box sx={{ minWidth: 0 }}>
      <Typography variant="caption" color="text.secondary" component="div">
        {label}
      </Typography>
      <Typography variant="body2" component="div">
        {children}
      </Typography>
    </Box>
  );
}
