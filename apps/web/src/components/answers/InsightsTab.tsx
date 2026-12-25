// The Insights tab (ANS.8, #979): how good the answers of one ontology and
// period were, why not, and what to do next. The API counts; the rates and the
// lines of "What to do next" come from `insightsView.ts`. No cost anywhere.
import ChevronRightIcon from '@mui/icons-material/ChevronRight';
import ExpandMoreIcon from '@mui/icons-material/ExpandMore';
import InsightsOutlinedIcon from '@mui/icons-material/InsightsOutlined';
import {
  Accordion,
  AccordionDetails,
  AccordionSummary,
  Alert,
  Box,
  Button,
  Chip,
  Link,
  Paper,
  Skeleton,
  Stack,
  Table,
  TableBody,
  TableCell,
  TableContainer,
  TableHead,
  TableRow,
  Typography,
  useTheme,
} from '@mui/material';
import { lazy, Suspense, useEffect, useId, useState, type ReactNode } from 'react';
import { Link as RouterLink } from 'react-router-dom';

import { getAnswerInsights } from '../../services/answers';
import { BRAND_SERIES } from '../../theme';
import type { AnswerInsights, InsightsDataset, InsightsModel, InsightsTopic } from '../../types/answers';
import { CardSkeleton, EmptyState, ErrorBanner, ResponsiveList, type Column } from '../../ui';
import { formatDay } from '../benchmarks/format';
import { useDiagnosticsDownload } from '../diagnostics/useDiagnosticsDownload';
import { AnswersDownloadMenu } from './AnswersDownloadMenu';
import { durationText, NOT_RECORDED, percentText, RATING_LABELS, REASON_LABELS, tokensText } from './format';
import { chartWeeks, helpfulRate, largeNumberText, listLink, nextSteps, topicText, weakestDataset, weekText } from './insightsView';
import type { AnswersTabProps } from './tabs';
import { Tile, TILE_GRID } from './Tile';
import { useAnswersAddress, type AnswersPeriod } from './useAnswersAddress';

const RatingsPerWeekChart = lazy(() => import('./RatingsPerWeekChart'));

const CHART_HEIGHT = 260;
/** Rows of a table before "Show all". */
const FIRST_ROWS = 10;
const TWO_COLUMNS = { display: 'grid', gridTemplateColumns: { xs: 'minmax(0, 1fr)', lg: 'repeat(2, minmax(0, 1fr))' }, gap: { xs: 1.5, sm: 2 } } as const;
const LINK = { display: 'inline-flex', alignItems: 'center', minHeight: { xs: 44, md: 32 } } as const;
const number = (n: number) => n.toLocaleString();

/** The days the figures cover, as the API used them (its end is exclusive). */
function periodText({ from, to }: AnswerInsights['period']): string {
  const last = formatDay(new Date(new Date(to).getTime() - 1).toISOString()) ?? '';
  // "All time" starts before there was any answer
  return new Date(from).getUTCFullYear() < 2000 ? `Until ${last}` : `${formatDay(from) ?? ''} to ${last}`;
}

function Section({ title, subtitle, children }: { title: string; subtitle?: ReactNode; children: ReactNode }) {
  const id = useId();
  return (
    <Paper variant="outlined" component="section" aria-labelledby={id} sx={{ p: { xs: 2, sm: 2.5 }, minWidth: 0 }}>
      <Typography id={id} variant="h6" component="h2">
        {title}
      </Typography>
      {subtitle && (
        <Typography variant="body2" color="text.secondary">
          {subtitle}
        </Typography>
      )}
      <Box sx={{ mt: 2 }}>{children}</Box>
    </Paper>
  );
}

function Note({ children }: { children: ReactNode }) {
  return (
    <Typography variant="body2" color="text.secondary" sx={{ mt: 1.5, overflowWrap: 'anywhere' }}>
      {children}
    </Typography>
  );
}

/** A helpful rate in a table or card: a percentage, or the counts and why there is none. */
function Rate({ of }: { of: { rated: number; helpful: number } }) {
  const { text, note } = helpfulRate(of);
  return (
    <>
      {text}
      {note && (
        <Typography variant="caption" color="text.secondary" component="span" sx={{ display: 'block' }}>
          {note}
        </Typography>
      )}
    </>
  );
}

/** One row of a table as a card on a phone. */
function FactsCard({ title, facts }: { title: ReactNode; facts: ReadonlyArray<readonly [string, ReactNode]> }) {
  return (
    <Paper variant="outlined" sx={{ p: 1.5, minWidth: 0, bgcolor: 'transparent' }}>
      <Box sx={{ overflowWrap: 'anywhere', fontWeight: 500 }}>{title}</Box>
      <Box component="dl" sx={{ display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', columnGap: 2, rowGap: 1, m: 0, mt: 1 }}>
        {facts.map(([label, value]) => (
          <Box key={label}>
            <Typography component="dt" variant="caption" color="text.secondary">
              {label}
            </Typography>
            <Typography component="dd" variant="body2" sx={{ m: 0 }}>
              {value}
            </Typography>
          </Box>
        ))}
      </Box>
    </Paper>
  );
}

interface FiguresTableProps<T> {
  label: string;
  items: readonly T[];
  getKey: (item: T) => string;
  nameHeader: string;
  name: (item: T) => ReactNode;
  facts: ReadonlyArray<readonly [header: string, value: (item: T) => ReactNode]>;
  /** A row that shows even when it is not among the first. */
  always?: T | null;
}

/** A name and its figures: a table, or cards on a phone, with the first rows until all are asked for. */
function FiguresTable<T>({ label, items, getKey, nameHeader, name, facts, always }: FiguresTableProps<T>) {
  const [all, setAll] = useState(false);
  const first = items.slice(0, FIRST_ROWS);
  const shown = all ? items : always && !first.includes(always) ? [...first, always] : first;
  const columns: Column<T>[] = [
    { key: 'name', header: nameHeader, render: name },
    ...facts.map(([header, value]): Column<T> => ({ key: header, header, align: 'right', render: value })),
  ];
  return (
    <ResponsiveList
      items={shown}
      columns={columns}
      getKey={getKey}
      aria-label={label}
      renderCard={(item) => <FactsCard title={name(item)} facts={facts.map(([header, value]) => [header, value(item)] as const)} />}
      footer={
        items.length > FIRST_ROWS && (
          <Button onClick={() => setAll((v) => !v)} sx={{ mt: 1, minHeight: { xs: 44, md: 36 } }}>
            {all ? 'Show fewer' : `Show all ${number(items.length)}`}
          </Button>
        )
      }
    />
  );
}

function Tiles({ insights, period }: { insights: AnswerInsights; period: AnswersPeriod }) {
  const { totals, outcomes } = insights;
  const rate = helpfulRate(totals);
  const rated = `${number(totals.helpful)} of ${number(totals.rated)} rated answers`;
  return (
    <Box component="section" aria-label="Figures" sx={TILE_GRID}>
      <Tile label="Helpful rate" value={totals.rated === 0 ? '—' : rate.text} caption={totals.rated === 0 ? 'No answer rated yet' : rate.note ? `rated answers, ${rate.note}` : rated} />
      <Tile label="Answers rated" value={percentText(totals.rated, totals.answers)} caption={`${number(totals.rated)} of ${number(totals.answers)} answers`} />
      <Tile label="Could not answer" value={number(outcomes.cannot_answer)} caption={`${percentText(outcomes.cannot_answer, totals.answers)} of answers`} />
      <Tile label="Verified queries" value={number(totals.verifiedQueries)} caption={`${number(totals.toVerify)} helpful ${totals.toVerify === 1 ? 'answer' : 'answers'} to verify`} />
      <Box sx={{ gridColumn: { md: 'span 2' }, display: 'grid', minWidth: 0 }}>
        <Tile label="Median duration" value={durationText(totals.medianDurationMs)} caption="per answer" />
      </Box>
      <Box sx={{ gridColumn: { md: 'span 2' }, display: 'grid', minWidth: 0 }}>
        <Tile
          label="Tokens per answer"
          value={tokensText(totals.tokensPerAnswer)}
          caption={totals.tokensPerAnswer === null ? undefined : `${largeNumberText(totals.tokensTotal)} ${period.phrase}`}
        />
      </Box>
    </Box>
  );
}

function RatingsPerWeek({ weekly }: { weekly: AnswerInsights['weekly'] }) {
  const tableId = useId();
  const [helpful, notRight] = BRAND_SERIES[useTheme().palette.mode].series;
  const weeks = chartWeeks(weekly);
  const cut = weeks.length < weekly.length;
  const subtitle = `Rated answers, ${cut ? `the last ${weeks.length} of ${number(weekly.length)} weeks` : `${weeks.length} ${weeks.length === 1 ? 'week' : 'weeks'}`}`;
  if (!weeks.some((w) => w.helpful + w.notRight > 0)) {
    return (
      <Section title="Ratings per week">
        <Typography variant="body2" color="text.secondary">
          {cut ? `No answer of the last ${weeks.length} weeks was rated.` : 'No answer was rated in this period.'}
        </Typography>
      </Section>
    );
  }
  return (
    <Section title="Ratings per week" subtitle={subtitle}>
      <Stack component="ul" aria-label="Legend" direction="row" spacing={2} sx={{ listStyle: 'none', p: 0, m: 0, mb: 1 }}>
        {([[RATING_LABELS.up, helpful], [RATING_LABELS.down, notRight]] as const).map(([label, color]) => (
          <Stack key={label} component="li" direction="row" spacing={0.75} sx={{ alignItems: 'center' }}>
            <Box component="span" aria-hidden sx={{ width: 12, height: 12, borderRadius: 0.5, bgcolor: color, flexShrink: 0 }} />
            <Typography variant="body2">{label}</Typography>
          </Stack>
        ))}
      </Stack>
      <Box role="img" aria-label="Rated answers per week, helpful and not right, one column per week" aria-describedby={tableId} sx={{ width: '100%', minWidth: 0, minHeight: CHART_HEIGHT }}>
        <Suspense fallback={<Skeleton variant="rectangular" height={CHART_HEIGHT} sx={{ borderRadius: 1 }} />}>
          <RatingsPerWeekChart weeks={weeks} height={CHART_HEIGHT} colors={{ helpful, notRight }} />
        </Suspense>
      </Box>
      <Accordion disableGutters variant="outlined" sx={{ mt: 1.5, bgcolor: 'transparent', '&::before': { display: 'none' } }}>
        <AccordionSummary expandIcon={<ExpandMoreIcon />} sx={{ minHeight: 44 }}>
          <Typography variant="body2">Ratings per week as a table</Typography>
        </AccordionSummary>
        <AccordionDetails sx={{ p: 0 }}>
          <TableContainer tabIndex={0} role="region" aria-label="Ratings per week, as a table" sx={{ maxHeight: 320, '&:focus-visible': { outline: 2, outlineColor: 'primary.main', outlineOffset: 2 } }}>
            <Table size="small" id={tableId} aria-label="Rated answers per week">
              <TableHead>
                <TableRow>
                  <TableCell>Week of</TableCell>
                  <TableCell align="right">{RATING_LABELS.up}</TableCell>
                  <TableCell align="right">{RATING_LABELS.down}</TableCell>
                  <TableCell align="right">Total</TableCell>
                </TableRow>
              </TableHead>
              <TableBody>
                {weeks.map((w) => (
                  <TableRow key={w.weekStart}>
                    <TableCell component="th" scope="row">
                      {weekText(w.weekStart)}
                    </TableCell>
                    <TableCell align="right">{number(w.helpful)}</TableCell>
                    <TableCell align="right">{number(w.notRight)}</TableCell>
                    <TableCell align="right">{number(w.helpful + w.notRight)}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </TableContainer>
        </AccordionDetails>
      </Accordion>
    </Section>
  );
}

/** Horizontal bars with their numbers in text, so they need no second table. */
function WhyNotRight({ insights, to }: { insights: AnswerInsights; to: string }) {
  const color = BRAND_SERIES[useTheme().palette.mode].series[0];
  const { notRight } = insights.totals;
  if (notRight === 0) {
    return (
      <Section title="Why answers were not right">
        <Typography variant="body2" color="text.secondary">
          No answer was rated “Not right” in this period.
        </Typography>
      </Section>
    );
  }
  const most = Math.max(1, ...insights.reasons.map((r) => r.count));
  const without = notRight - insights.reasons.reduce((sum, r) => sum + r.count, 0);
  return (
    <Section title="Why answers were not right" subtitle={`${number(notRight)} ${notRight === 1 ? 'answer' : 'answers'}, by the reason people chose`}>
      <Stack component="ul" aria-label="Answers that were not right, by reason" spacing={1.5} sx={{ listStyle: 'none', p: 0, m: 0 }}>
        {insights.reasons.map(({ reason, count }) => (
          <Box
            key={reason}
            component="li"
            sx={{ display: 'grid', alignItems: 'center', columnGap: 2, rowGap: 0.5, gridTemplateColumns: { xs: 'minmax(0, 1fr) auto', sm: '190px minmax(0, 1fr) 40px' } }}
          >
            <Typography variant="body2">{REASON_LABELS[reason] ?? topicText({ topic: reason, kind: 'reason' })}</Typography>
            <Box aria-hidden sx={{ gridRow: { xs: 2, sm: 'auto' }, height: 16 }}>
              <Box data-testid={`reason-bar-${reason}`} sx={{ height: '100%', width: `${(count / most) * 100}%`, bgcolor: color, borderRadius: '0 4px 4px 0' }} />
            </Box>
            <Typography variant="body2" sx={{ textAlign: 'right', gridRow: { xs: 2, sm: 'auto' }, minWidth: 24 }}>
              {number(count)}
            </Typography>
          </Box>
        ))}
      </Stack>
      {without > 0 && <Note>{number(without)} without a reason.</Note>}
      <Link component={RouterLink} to={to} sx={{ ...LINK, mt: 1.5 }}>
        {notRight === 1 ? 'Open the answer' : `Open the ${number(notRight)} answers`} <ChevronRightIcon fontSize="small" aria-hidden />
      </Link>
    </Section>
  );
}

function ByDataset({ datasets }: { datasets: readonly InsightsDataset[] }) {
  const weakest = weakestDataset(datasets);
  return (
    <Section title="Quality by dataset" subtitle="Where answers are weakest, and where verified queries are missing">
      {datasets.length === 0 ? (
        <Typography variant="body2" color="text.secondary">
          No answer of this period recorded the datasets it read.
        </Typography>
      ) : (
        <>
          <FiguresTable
            label="Quality by dataset"
            items={datasets}
            getKey={(d) => d.dataset}
            always={weakest}
            nameHeader="Dataset"
            name={(d) => (
              <Stack direction="row" useFlexGap sx={{ alignItems: 'center', flexWrap: 'wrap', columnGap: 1.5, rowGap: 0.5 }}>
                <span>{d.dataset}</span>
                {d === weakest && <Chip size="small" variant="outlined" color="warning" label="Weakest" />}
              </Stack>
            )}
            facts={[
              ['Answers', (d) => number(d.answers)],
              ['Rated', (d) => number(d.rated)],
              ['Helpful rate', (d) => <Rate of={d} />],
              ['Verified queries', (d) => (d.verifiedQueries === null ? NOT_RECORDED : number(d.verifiedQueries))],
            ]}
          />
          <Note>An answer counts under each dataset it read, so the rows can add up to more than the total.</Note>
        </>
      )}
    </Section>
  );
}

function ByModel({ models }: { models: readonly InsightsModel[] }) {
  // The provider tells two rows of the same model apart
  const twice = (m: InsightsModel) => m.model !== null && models.filter((other) => other.model === m.model).length > 1;
  const name = (m: InsightsModel) => (m.model === null ? NOT_RECORDED : twice(m) ? `${m.model} (${m.provider ?? 'provider not recorded'})` : m.model);
  const rated = models.filter((m) => m.rated > 0).map((m) => `${number(m.rated)} for ${m.model === null ? 'answers without a model' : name(m)}`);
  return (
    <Section title="By AI model" subtitle="Quality, speed and tokens of each model that wrote answers">
      <FiguresTable
        label="By AI model"
        items={models}
        getKey={(m) => JSON.stringify([m.provider, m.model])}
        nameHeader="Model"
        name={name}
        facts={[
          ['Answers', (m) => number(m.answers)],
          ['Helpful rate', (m) => <Rate of={m} />],
          ['Median duration', (m) => durationText(m.medianDurationMs)],
          ['Tokens per answer', (m) => tokensText(m.tokensPerAnswer)],
        ]}
      />
      {rated.length > 0 && <Note>Helpful rate counts rated answers only: {rated.length > 1 ? `${rated.slice(0, -1).join(', ')} and ${rated[rated.length - 1]}` : rated[0]}.</Note>}
    </Section>
  );
}

function NotAnswered({ topics, questions }: { topics: readonly InsightsTopic[]; questions: number }) {
  return (
    <Section title="What Knecta could not answer" subtitle={topics.length > 0 ? `${number(questions)} ${questions === 1 ? 'question' : 'questions'}, grouped by the missing topic or the reason` : undefined}>
      {topics.length === 0 ? (
        <Typography variant="body2" color="text.secondary">
          Every question of this period could be answered from the data.
        </Typography>
      ) : (
        <FiguresTable
          label="What Knecta could not answer"
          items={topics}
          getKey={(t) => `${t.kind}:${t.topic}`}
          nameHeader="Missing topic"
          name={(t) => (
            <>
              {topicText(t)}
              {t.kind === 'reason' && (
                <Typography variant="caption" color="text.secondary" component="span" sx={{ display: 'block' }}>
                  no topic recorded
                </Typography>
              )}
            </>
          )}
          facts={[
            ['Questions', (t) => number(t.questions)],
            ['People', (t) => number(t.people)],
          ]}
        />
      )}
    </Section>
  );
}

export function InsightsTab({ ontologyId, ontologyName, semanticModelId }: AnswersTabProps) {
  const { params, period, setValues } = useAnswersAddress();
  const { from, to, error: rangeError } = period;
  const [insights, setInsights] = useState<AnswerInsights | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const { run, busy, feedback } = useDiagnosticsDownload();
  const [note, setNote] = useState<string | null>(null);
  useEffect(() => {
    let cancelled = false;
    setInsights(null);
    setError(null);
    setNote(null);
    if (rangeError) return;
    getAnswerInsights(ontologyId, { from, to })
      .then((res) => {
        if (!cancelled) setInsights(res);
      })
      .catch((err) => {
        if (!cancelled) setError(err instanceof Error && err.message ? err.message : 'Failed to load the figures');
      });
    return () => {
      cancelled = true;
    };
  }, [ontologyId, from, to, rangeError, attempt]);

  if (rangeError) return null;
  if (error) return <ErrorBanner error={error} onRetry={() => setAttempt((n) => n + 1)} />;
  if (!insights) return <CardSkeleton rows={4} />;
  if (insights.totals.answers === 0) {
    return period.key === 'all' ? (
      <EmptyState Icon={InsightsOutlinedIcon} title="No answers yet" body={`Nobody has asked the Data Agent about ${ontologyName} yet.`} />
    ) : (
      <EmptyState
        Icon={InsightsOutlinedIcon}
        title="No answers in this period"
        body={`Nobody asked the Data Agent about ${ontologyName} ${period.phrase}.`}
        action={{ key: 'all', label: 'Show all time', onClick: () => setValues({ period: 'all', from: null, to: null }) }}
      />
    );
  }

  const steps = nextSteps(insights, { params, ontologyId, semanticModelId });
  return (
    <Box sx={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1fr)', gap: { xs: 1.5, sm: 2 } }}>
      <Stack direction="row" sx={{ alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 1 }}>
        <Typography variant="body2" color="text.secondary">
          {periodText(insights.period)}
        </Typography>
        <AnswersDownloadMenu
          dataOnly
          ontologyId={ontologyId}
          filters={{ from, to }}
          // Cut figures do not say how many answers the period has
          total={insights.truncated ? null : insights.totals.answers}
          disabled={busy}
          run={run}
          onNote={setNote}
        />
      </Stack>
      {note && (
        <Alert severity="info" onClose={() => setNote(null)}>
          {note}
        </Alert>
      )}
      {insights.truncated && (
        <Alert severity="info">
          This period has more answers than Insights reads. The figures are of the newest {number(insights.totals.answers)}; choose a shorter period to see all of it.
        </Alert>
      )}
      <Tiles insights={insights} period={period} />
      <Box sx={TWO_COLUMNS}>
        <RatingsPerWeek weekly={insights.weekly} />
        <WhyNotRight insights={insights} to={listLink(params, { rating: 'down' })} />
      </Box>
      <ByDataset datasets={insights.datasets} />
      <ByModel models={insights.models} />
      <Box sx={TWO_COLUMNS}>
        <NotAnswered topics={insights.cannotAnswer} questions={insights.outcomes.cannot_answer} />
        <Section title="What to do next">
          {steps.length === 0 ? (
            <Typography variant="body2" color="text.secondary">
              Nothing waits for you in this period.
            </Typography>
          ) : (
            <Stack component="ul" spacing={2} sx={{ listStyle: 'none', p: 0, m: 0 }}>
              {steps.map((step) => (
                <Box key={step.key} component="li" sx={{ overflowWrap: 'anywhere' }}>
                  <Typography sx={{ fontWeight: 500 }}>{step.title}</Typography>
                  <Typography variant="body2" color="text.secondary">
                    {step.detail}
                  </Typography>
                  <Link component={RouterLink} to={step.link.to} variant="body2" sx={LINK}>
                    {step.link.label} <ChevronRightIcon fontSize="small" aria-hidden />
                  </Link>
                </Box>
              ))}
            </Stack>
          )}
        </Section>
      </Box>
      {feedback}
    </Box>
  );
}
