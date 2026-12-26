// The Questions tab (QU.7, #1058; docs/specs/QUESTION-USAGE.md, "Screens"):
// what people ask about one ontology in a period, and what the answers used.
// The API counts and this tab divides. No cost anywhere.
import InsightsOutlinedIcon from '@mui/icons-material/InsightsOutlined';
import { Alert, Box, Button, Stack, Typography } from '@mui/material';
import { useCallback, useState } from 'react';

import { usePermissions } from '../../hooks/usePermissions';
import { exportUsage, getUsageSummary, USAGE_EXPORT_MAX } from '../../services/answers';
import type { UsageExportFormat, UsageSummary } from '../../types/answers';
import { CardSkeleton, EmptyState, ErrorBanner, useDisplayTimeZone } from '../../ui';
import { useDiagnosticsDownload } from '../diagnostics/useDiagnosticsDownload';
import { ElementsUsed } from './ElementsUsed';
import { TOUCH_BUTTON } from './FilterButton';
import { daysText, lastDayText, percentText, tokensText, truncationText } from './format';
import { rebuildUsagePath } from './paths';
import { QuestionGroups, type QuestionsBlockProps } from './QuestionGroups';
import { Note, Section } from './Section';
import { SuggestedVerifiedQueries } from './SuggestedVerifiedQueries';
import type { AnswersTabProps } from './tabs';
import { Tile, TILE_GRID } from './Tile';
import { useAnswersAddress } from './useAnswersAddress';
import { gapText } from './usageText';
import { useUsageRead } from './useUsageRead';

const STACK = { display: 'grid', gridTemplateColumns: 'minmax(0, 1fr)', gap: { xs: 1.5, sm: 2 } } as const;
const number = (n: number) => n.toLocaleString();
const answersText = (n: number) => `${number(n)} ${n === 1 ? 'answer' : 'answers'}`;

export interface TierTokens {
  label: string;
  answers: number;
  /** Null when no answer of the group recorded its tokens. */
  perAnswer: number | null;
}

/** Tokens per answer over the answers that recorded them: all, then simple, analytical and the rest. */
export function tokensByTier(byTier: UsageSummary['byTier']): { all: TierTokens; withTokens: number; tiers: TierTokens[] } {
  const group = (label: string, rows: UsageSummary['byTier']) => {
    const sum = (key: 'answers' | 'tokensTotal' | 'answersWithTokens') => rows.reduce((total, row) => total + row[key], 0);
    const withTokens = sum('answersWithTokens');
    return { label, answers: sum('answers'), withTokens, perAnswer: withTokens > 0 ? Math.round(sum('tokensTotal') / withTokens) : null };
  };
  const all = group('All', byTier);
  const tiers = [
    group('Simple', byTier.filter((row) => row.tier === 'simple')),
    group('Analytical', byTier.filter((row) => row.tier === 'analytical')),
    group('Other', byTier.filter((row) => row.tier !== 'simple' && row.tier !== 'analytical')),
  ].filter((row) => row.answers > 0);
  return { all, withTokens: all.withTokens, tiers };
}

function Tiles({ summary }: { summary: UsageSummary }) {
  const { answers, dataAnswers, repeated, patterns, nearVerified } = summary;
  const near = nearVerified.matched + nearVerified.high;
  const { all, withTokens, tiers } = tokensByTier(summary.byTier);
  const noData = 'No answer read data';
  return (
    <Box component="section" aria-label="Figures" sx={TILE_GRID}>
      <Tile label="Repeated questions" value={percentText(repeated.answers, answers) ?? '—'} caption={`${number(repeated.answers)} of ${answersText(answers)} were for a question asked at least twice`} />
      <Tile
        label="Answers with a complete pattern"
        value={percentText(patterns.complete, dataAnswers) ?? '—'}
        caption={dataAnswers > 0 ? `${number(patterns.complete)} of ${answersText(dataAnswers)} with data` : noData}
      />
      <Tile
        label="Close to a verified query"
        value={percentText(near, dataAnswers) ?? '—'}
        caption={dataAnswers > 0 ? `${number(near)} of ${number(dataAnswers)}: ${number(nearVerified.matched)} matched one, ${number(nearVerified.high)} scored high` : noData}
      />
      <Tile label="Tokens per answer" value={all.perAnswer === null ? '—' : number(all.perAnswer)} caption={withTokens < answers ? `${number(withTokens)} of ${answersText(answers)} recorded tokens` : answersText(answers)}>
        <Box component="dl" aria-label="Tokens per answer, by tier" sx={{ m: 0, mt: 1, pt: 1, borderTop: 1, borderColor: 'divider' }}>
          {tiers.map((tier) => (
            <Stack key={tier.label} direction="row" sx={{ justifyContent: 'space-between', flexWrap: 'wrap', columnGap: 1 }}>
              <Typography component="dt" variant="body2" color="text.secondary">
                {tier.label}
                <Box component="span" sx={{ display: { xs: 'none', sm: 'inline' } }}> ({number(tier.answers)})</Box>
              </Typography>
              <Typography component="dd" variant="body2" sx={{ m: 0 }}>
                {tokensText(tier.perAnswer)}
              </Typography>
            </Stack>
          ))}
        </Box>
      </Tile>
    </Box>
  );
}

/** A short list of sentences with a count each, so it needs no cards on a phone. */
function Gaps({ summary: { gaps, patterns } }: { summary: UsageSummary }) {
  const without = patterns.partial + patterns.none;
  const rows = gaps.reduce((sum, gap) => sum + gap.answers, 0);
  return (
    <Section title="Why an answer has no complete pattern" subtitle={without > 0 ? `${number(without)} of ${number(without + patterns.complete)} questions that got an answer` : undefined}>
      {gaps.length === 0 ? (
        <Typography variant="body2" color="text.secondary">
          {without + patterns.complete === 0 ? 'No question of this period got an answer.' : 'Every answer of this period has a complete pattern.'}
        </Typography>
      ) : (
        <>
          <Box component="table" aria-label="Why an answer has no complete pattern" sx={{ width: '100%', borderCollapse: 'collapse', typography: 'body2', '& th, & td': { py: 1.25, px: 0, borderBottom: 1, borderColor: 'divider', textAlign: 'left', verticalAlign: 'top' }, '& :is(th, td):last-child': { textAlign: 'right', pl: 2 } }}>
            <thead>
              <tr>
                <th scope="col">Reason</th>
                <th scope="col">Answers</th>
              </tr>
            </thead>
            <tbody>
              {gaps.map((gap) => (
                <tr key={gap.code}>
                  <td>{gapText(gap.code)}</td>
                  <td>{number(gap.answers)}</td>
                </tr>
              ))}
            </tbody>
          </Box>
          {rows > without && <Note>An answer can have several reasons, so the rows add up to more than {number(without)}.</Note>}
        </>
      )}
    </Section>
  );
}

function Download({ ontologyId, from, to }: Omit<QuestionsBlockProps, 'onMissing'>) {
  const { run, busy, feedback } = useDiagnosticsDownload();
  const [note, setNote] = useState<string | null>(null);
  const download = async (format: UsageExportFormat) => {
    setNote(null);
    const file = await run(() => exportUsage(ontologyId, { from, to }, format), 'Question usage');
    if (file) setNote(truncationText(file, USAGE_EXPORT_MAX));
  };
  return (
    <Section title="Download">
      <Typography variant="body2" color="text.secondary">
        One row per answer in this period: its pattern, tokens, duration and outcome. The file holds no question text, query or value.
      </Typography>
      <Stack direction="row" sx={{ flexWrap: 'wrap', gap: 1, mt: 2 }}>
        {([['csv', 'CSV'], ['jsonl', 'JSON lines']] as const).map(([format, label]) => (
          <Button key={format} variant="outlined" disabled={busy} aria-label={`Download ${label}`} onClick={() => void download(format)} sx={TOUCH_BUTTON}>
            {label}
          </Button>
        ))}
      </Stack>
      {note && (
        <Alert severity="info" onClose={() => setNote(null)} sx={{ mt: 2 }}>
          {note}
        </Alert>
      )}
      <Note>Each download is recorded in the audit log.</Note>
      {feedback}
    </Section>
  );
}

/** Everything that follows the period of the page. */
function PeriodBlocks({ ontologyId, from, to, onMissing }: QuestionsBlockProps) {
  // The period's days are written as text: render again when the zone changes.
  useDisplayTimeZone();
  const { period, setValues } = useAnswersAddress();
  const { hasPermission } = usePermissions();
  const read = useCallback(() => getUsageSummary(ontologyId, { from, to }), [ontologyId, from, to]);
  const { data: summary, loading, error, reload } = useUsageRead(read, onMissing);

  if (loading) return <CardSkeleton rows={4} />;
  if (summary?.answers === 0) {
    const settings = { key: 'settings', label: 'Open Settings', to: rebuildUsagePath(ontologyId), hidden: !hasPermission('system_settings:read') };
    const allTime = { key: 'all', label: 'Show all time', onClick: () => setValues({ period: 'all', from: null, to: null }) };
    return (
      <EmptyState
        Icon={InsightsOutlinedIcon}
        title="No answers recorded in this period"
        body={
          <>
            Older answers appear after <strong>Rebuild usage</strong> in Settings.
          </>
        }
        action={period.key === 'all' ? settings : allTime}
        secondary={period.key === 'all' ? undefined : settings}
      />
    );
  }
  const block = { ontologyId, from, to, onMissing };
  return (
    <>
      {summary && (
        <Typography variant="body2" color="text.secondary">
          {from ? daysText(summary.period) : `Every recorded answer up to ${lastDayText(summary.period.to)}`}
        </Typography>
      )}
      {error && <ErrorBanner error={error} onRetry={reload} />}
      {summary && <Tiles summary={summary} />}
      <QuestionGroups {...block} />
      <ElementsUsed {...block} />
      <Box sx={{ display: 'grid', gridTemplateColumns: { xs: 'minmax(0, 1fr)', lg: summary ? 'minmax(0, 4fr) minmax(0, 3fr)' : 'minmax(0, 1fr)' }, alignItems: 'start', gap: { xs: 1.5, sm: 2 } }}>
        {summary && <Gaps summary={summary} />}
        <Download ontologyId={ontologyId} from={from} to={to} />
      </Box>
    </>
  );
}

export function QuestionsTab({ ontologyId, onSwitchesChanged }: AnswersTabProps) {
  const { period, setValues } = useAnswersAddress();
  // Turned off since the page was read: the Answers tab says what is left, and
  // the page reads the switches again, so this tab goes away.
  const leave = () => {
    setValues({ tab: null });
    onSwitchesChanged?.();
  };
  return (
    <Box sx={STACK}>
      {/* They cover the last 90 days, whatever the period, so they stand outside the blocks below. */}
      <SuggestedVerifiedQueries ontologyId={ontologyId} onMissing={leave} />
      {!period.error && <PeriodBlocks ontologyId={ontologyId} from={period.from} to={period.to} onMissing={leave} />}
    </Box>
  );
}
