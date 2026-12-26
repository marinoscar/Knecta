// The four figures above the Answers list (ANS.5, #976). They count the whole
// period, whatever the list filters; "To verify" is a shortcut that sets them.
import { Box, Skeleton } from '@mui/material';
import { useEffect, useState } from 'react';

import { getAnswersSummary } from '../../services/answers';
import type { AnswersSummary } from '../../types/answers';
import { ErrorBanner } from '../../ui';
import { percentText } from './format';
import { Tile, TILE_GRID } from './Tile';
import type { AnswersPeriod } from './useAnswersAddress';

export interface AnswersTilesProps {
  ontologyId: string;
  period: AnswersPeriod;
  /** The list shows the answers to verify. */
  toVerifyActive: boolean;
  onToVerify: () => void;
}

export function AnswersTiles({ ontologyId, period, toVerifyActive, onToVerify }: AnswersTilesProps) {
  const { from, to, timeZone } = period;
  const [summary, setSummary] = useState<AnswersSummary | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (period.error) return;
    let cancelled = false;
    setSummary(null);
    setError(null);
    getAnswersSummary(ontologyId, { from, to, timeZone })
      .then((res) => {
        if (!cancelled) setSummary(res);
      })
      .catch((err) => {
        if (!cancelled) setError(err instanceof Error && err.message ? err.message : 'Failed to load the figures');
      });
    return () => {
      cancelled = true;
    };
  }, [ontologyId, from, to, timeZone, period.error, attempt]);

  if (period.error) return null;
  if (error) return <ErrorBanner error={error} onRetry={() => setAttempt((n) => n + 1)} />;
  const figure = (value: (s: AnswersSummary) => string) => (summary ? value(summary) : <Skeleton width={64} />);
  return (
    <Box component="section" aria-label="Figures" aria-busy={!summary} sx={{ ...TILE_GRID, mb: 3 }}>
      <Tile label="Answers" value={figure((s) => s.answers.toLocaleString())} caption={period.phrase} />
      <Tile
        label="Helpful"
        value={figure((s) => percentText(s.helpful, s.rated) ?? '—')}
        caption={summary && (summary.rated > 0 ? `${summary.helpful.toLocaleString()} of ${summary.rated.toLocaleString()} rated answers` : 'No answer rated yet')}
      />
      <Tile
        label="Not right"
        value={figure((s) => s.notRight.toLocaleString())}
        caption={summary && (summary.openReviews > 0 ? `${summary.openReviews.toLocaleString()} with a review open` : 'No review open')}
      />
      <Tile
        label="To verify"
        value={figure((s) => s.toVerify.toLocaleString())}
        caption={toVerifyActive ? 'helpful, not verified yet, can be saved · shown below' : 'helpful, not verified yet, can be saved'}
        onClick={onToVerify}
        active={toVerifyActive}
      />
    </Box>
  );
}
