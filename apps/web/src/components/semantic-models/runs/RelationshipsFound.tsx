/**
 * The relationships a run over several connections has checked so far (#646):
 * from, to, kind and proof, with the ones that were not added and why. Those
 * across connections come first; most of the others wait behind a button.
 */
import { useState } from 'react';
import { Box, Button, Card, CardContent, Chip, Paper, Typography } from '@mui/material';
import {
  CheckCircleOutline as PassedIcon,
  ErrorOutline as FailedIcon,
  HelpOutline as InconclusiveIcon,
  Storage as InsideIcon,
} from '@mui/icons-material';
import type { CheckedRelationship } from '../../../services/semanticModelRunProgress';
import { ResponsiveList, useBreakpoint, type Column } from '../../../ui';
import { AcrossConnectionsChip } from '../AcrossConnectionsChip';
import { CodeText, breakAtDots } from '../review/ReviewParts';
import { endText, foundSentence } from './runPhases';

/** Relationships inside a connection that show before "Show more". */
export const INSIDE_SHOWN = 3;

const OUTCOME = {
  passed: { Icon: PassedIcon, color: 'success.main' },
  inconclusive: { Icon: InconclusiveIcon, color: 'warning.main' },
  failed: { Icon: FailedIcon, color: 'error.main' },
} as const;

function KindChip({ r }: { r: CheckedRelationship }) {
  return r.crossSource ? <AcrossConnectionsChip /> : <Chip size="small" variant="outlined" icon={<InsideIcon aria-hidden />} label="Same connection" sx={{ maxWidth: '100%' }} />;
}

function Proof({ r }: { r: CheckedRelationship }) {
  const { Icon, color } = OUTCOME[r.outcome];
  return (
    <Box data-outcome={r.outcome} sx={{ display: 'flex', gap: 0.75, alignItems: 'flex-start', whiteSpace: 'normal', minWidth: { md: 180 } }}>
      <Icon aria-hidden fontSize="small" sx={{ color }} />
      <Typography variant="body2" sx={{ overflowWrap: 'anywhere' }}>
        {foundSentence(r)}
      </Typography>
    </Box>
  );
}

const from = (r: CheckedRelationship) => endText(r.fromDataset, r.fromColumns);
const to = (r: CheckedRelationship) => endText(r.toDataset, r.toColumns);

/** One end in the table: the dataset above its column when there is no room for both. */
function End({ text }: { text: string }) {
  return (
    <Box sx={{ whiteSpace: 'normal', minWidth: 144 }}>
      <CodeText>{breakAtDots(text)}</CodeText>
    </Box>
  );
}

const COLUMNS: Column<CheckedRelationship>[] = [
  { key: 'from', header: 'From', render: (r) => <End text={from(r)} /> },
  { key: 'to', header: 'To', render: (r) => <End text={to(r)} /> },
  { key: 'kind', header: 'Kind', render: (r) => <KindChip r={r} /> },
  { key: 'proof', header: 'Proof', grow: true, render: (r) => <Proof r={r} /> },
];

export function RelationshipsFound({ relationships }: { relationships: readonly CheckedRelationship[] }) {
  const { isDesktop } = useBreakpoint();
  const [all, setAll] = useState(false);
  const across = relationships.filter((r) => r.crossSource);
  const inside = relationships.filter((r) => !r.crossSource);
  const hidden = all ? 0 : Math.max(0, inside.length - INSIDE_SHOWN);
  const items = [...across, ...(hidden > 0 ? inside.slice(0, INSIDE_SHOWN) : inside)];
  const kept = (list: CheckedRelationship[]) => list.filter((r) => r.outcome !== 'failed').length;
  const notAdded = relationships.length - kept(inside) - kept(across);

  return (
    <Paper variant="outlined" component="section" aria-labelledby="run-found-title" sx={{ p: { xs: 2, sm: 3 }, minWidth: 0 }}>
      <Box sx={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'baseline', columnGap: 2, mb: 1.5 }}>
        <Typography id="run-found-title" variant="h6" component="h2">
          Relationships found so far
        </Typography>
        {relationships.length > 0 && (
          <Typography variant="body2" color="text.secondary">
            {`${kept(inside)} inside a connection · ${kept(across)} across · ${notAdded} not added`}
          </Typography>
        )}
      </Box>
      {relationships.length === 0 ? (
        <Typography variant="body2" color="text.secondary">
          None yet. They appear here as each one is checked.
        </Typography>
      ) : (
        <>
          <Box sx={isDesktop ? { mx: -3 } : undefined}>
            <ResponsiveList
              aria-label="Relationships found so far"
              items={items}
              columns={COLUMNS}
              getKey={(r) => JSON.stringify([from(r), to(r)])}
              renderCard={(r) => (
                <Card variant="outlined">
                  <CardContent sx={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-start', gap: 1 }}>
                    <CodeText>{breakAtDots(`${from(r)} → ${to(r)}`)}</CodeText>
                    <KindChip r={r} />
                    <Proof r={r} />
                  </CardContent>
                </Card>
              )}
            />
          </Box>
          {hidden > 0 && (
            <Button onClick={() => setAll(true)} sx={{ mt: 1, minHeight: 44 }}>
              {`Show ${hidden} more inside a connection`}
            </Button>
          )}
          <Typography variant="body2" color="text.secondary" sx={{ mt: 1 }}>
            Every relationship waits for your review before it is used.
          </Typography>
        </>
      )}
    </Paper>
  );
}

const HOW = [
  { title: 'Candidates', text: 'Keys with matching names, types and value patterns, plus the links you wrote in the context.' },
  { title: 'Sample', text: 'Each connection is read with its own read-only query. Only key values are sampled, never whole rows.' },
  { title: 'Prove', text: 'DuckDB compares the samples. A low match is not added; a check that cannot run is marked not proven.' },
];

/** How relationships between connections are found: three short steps. */
export function HowAcrossIsFound() {
  return (
    <Paper variant="outlined" component="section" aria-labelledby="run-how-title" sx={{ p: { xs: 2, sm: 3 } }}>
      <Typography id="run-how-title" variant="h6" component="h2" sx={{ mb: 1.5 }}>
        How relationships across connections are found
      </Typography>
      <Box component="ol" sx={{ listStyle: 'none', m: 0, p: 0, display: 'grid', gridTemplateColumns: { xs: '1fr', sm: 'repeat(3, minmax(0, 1fr))' }, gap: 1.5 }}>
        {HOW.map((h, i) => (
          <Box component="li" key={h.title} sx={{ border: 1, borderColor: 'divider', borderRadius: 1, p: 1.5 }}>
            <Typography variant="subtitle2" component="h3" sx={{ mb: 0.5 }}>
              {`${i + 1}. ${h.title}`}
            </Typography>
            <Typography variant="body2" color="text.secondary">
              {h.text}
            </Typography>
          </Box>
        ))}
      </Box>
    </Paper>
  );
}
