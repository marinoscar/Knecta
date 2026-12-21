// What differs between the two runs besides the results (issue #254,
// docs/specs/BENCHMARKS.md §10): commit, semantics and the settings keys whose
// values differ (keys only, never values), and the arms only one side has.
import { Box, Chip, List, ListItem, Stack, Typography } from '@mui/material';

import type { BenchmarkCompareArm, BenchmarkComparison } from '../../../types/benchmarks';
import { StatusChip } from '../../../ui';
import { Section } from './ArmComparison';

const MODE = { ontology: 'Ontology', schema_only: 'Schema only (control)' } as const;

function Fact({ label, chip, detail }: { label: string; chip: { status: string; label: string }; detail?: string | null }) {
  return (
    <Box sx={{ minWidth: 0 }}>
      <Typography variant="body2" color="text.secondary">
        {label}
      </Typography>
      <Box sx={{ mt: 0.5 }}>
        <StatusChip status={chip.status} label={chip.label} />
      </Box>
      {detail && (
        <Typography variant="body2" sx={{ mt: 0.5, overflowWrap: 'anywhere' }}>
          {detail}
        </Typography>
      )}
    </Box>
  );
}

function same(value: boolean | null, yes: string, no: string): { status: string; label: string } {
  if (value === null) return { status: 'draft', label: 'Not recorded' };
  return value ? { status: 'ready', label: yes } : { status: 'partial', label: no };
}

const short = (sha: string | null) => (sha ? sha.slice(0, 7) : 'not recorded');

export function CompareDifferences({ comparison }: { comparison: BenchmarkComparison }) {
  const { current, baseline, sameCommit, sameSemantics, settingsDifferences } = comparison;
  return (
    <Section id="compare-differences" title="What else differs">
      <Box sx={{ display: 'grid', gap: 2, gridTemplateColumns: { xs: 'minmax(0, 1fr)', sm: 'repeat(2, minmax(0, 1fr))', lg: 'minmax(0, 1fr) minmax(0, 1fr) minmax(0, 2fr)' } }}>
        <Fact label="Commit" chip={same(sameCommit, 'Same commit', 'Different commits')} detail={`Baseline ${short(baseline.commit)} · this ${short(current.commit)}`} />
        <Fact
          label="Semantics"
          chip={same(sameSemantics, 'Same semantics', 'Different semantics')}
          detail={`Baseline ${baseline.semanticsState ?? 'not recorded'} · this ${current.semanticsState ?? 'not recorded'}`}
        />
        <Box sx={{ minWidth: 0 }}>
          <Typography variant="body2" color="text.secondary">
            Settings
          </Typography>
          {settingsDifferences.length === 0 ? (
            <Box sx={{ mt: 0.5 }}>
              <StatusChip status="ready" label="Same settings" />
            </Box>
          ) : (
            <>
              <Typography variant="body2" sx={{ mt: 0.5 }}>
                {settingsDifferences.length} {settingsDifferences.length === 1 ? 'setting differs' : 'settings differ'} (names only):
              </Typography>
              <Stack direction="row" spacing={0.5} useFlexGap sx={{ flexWrap: 'wrap', mt: 0.5 }} component="ul" aria-label="Settings that differ" style={{ padding: 0, margin: 0, listStyle: 'none' }}>
                {settingsDifferences.map((key) => (
                  <li key={key} style={{ minWidth: 0, maxWidth: '100%' }}>
                    {/* A long key (agentConfigs.dataAgent.anthropic.phases.sql.model) wraps inside its chip, never past the page. */}
                    <Chip
                      size="small"
                      variant="outlined"
                      label={key}
                      sx={{
                        fontFamily: 'monospace',
                        maxWidth: '100%',
                        height: 'auto',
                        minHeight: 24,
                        '& .MuiChip-label': { whiteSpace: 'normal', overflowWrap: 'anywhere', py: 0.25 },
                      }}
                    />
                  </li>
                ))}
              </Stack>
            </>
          )}
        </Box>
      </Box>
    </Section>
  );
}

function ArmList({ title, arms }: { title: string; arms: readonly BenchmarkCompareArm[] }) {
  return (
    <Box sx={{ minWidth: 0 }}>
      <Typography variant="subtitle2" component="h3">
        {title}
      </Typography>
      {arms.length === 0 ? (
        <Typography variant="body2" color="text.secondary">
          None
        </Typography>
      ) : (
        <List dense disablePadding aria-label={title}>
          {arms.map((a) => (
            <ListItem key={a.ref} disableGutters>
              <Typography variant="body2" sx={{ overflowWrap: 'anywhere' }}>
                {a.label} · {MODE[a.mode]}
              </Typography>
            </ListItem>
          ))}
        </List>
      )}
    </Box>
  );
}

/** The arms with no match on the other side (by reference, then by label). Rendered only when there is one. */
export function UnmatchedArms({ unmatched }: { unmatched: BenchmarkComparison['unmatchedArms'] }) {
  if (unmatched.current.length === 0 && unmatched.baseline.length === 0) return null;
  return (
    <Section id="compare-unmatched" title="Arms not compared" aside="No arm with the same reference or label on the other side">
      <Box sx={{ display: 'grid', gap: 2, gridTemplateColumns: { xs: 'minmax(0, 1fr)', sm: 'repeat(2, minmax(0, 1fr))' } }}>
        <ArmList title="Only in this benchmark" arms={unmatched.current} />
        <ArmList title="Only in the baseline" arms={unmatched.baseline} />
      </Box>
    </Section>
  );
}
