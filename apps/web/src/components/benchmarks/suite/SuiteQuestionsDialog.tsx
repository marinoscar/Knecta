// "View questions" on the suite page (issue #251, docs/specs/BENCHMARKS.md §4.3, §5):
// a read-only list of the suite's questions with their category and reference
// SQL (or expected outcome). Questions are fixed per suite version, so nothing
// here is editable. Full screen on a phone.
import ExpandMoreIcon from '@mui/icons-material/ExpandMore';
import {
  Accordion,
  AccordionDetails,
  AccordionSummary,
  Box,
  Button,
  Chip,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  MenuItem,
  TextField,
  Typography,
} from '@mui/material';
import { useEffect, useMemo, useState } from 'react';

import { getBenchmarkSuiteQuestions } from '../../../services/benchmarks';
import type { BenchmarkSuiteQuestions } from '../../../types/benchmarks';
import { ErrorBanner, ListSkeleton, useBreakpoint } from '../../../ui';
import { CodeBlock } from './CodeBlock';

const ALL = '__all__';

function categoryLabel(category: string): string {
  return category.replace(/_/g, ' ');
}

export interface SuiteQuestionsDialogProps {
  suiteKey: string;
  suiteTitle: string;
  open: boolean;
  onClose: () => void;
}

export function SuiteQuestionsDialog({ suiteKey, suiteTitle, open, onClose }: SuiteQuestionsDialogProps) {
  const { isPhone } = useBreakpoint();
  const [data, setData] = useState<BenchmarkSuiteQuestions | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [category, setCategory] = useState(ALL);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (!open || data) return;
    let cancelled = false;
    setError(null);
    getBenchmarkSuiteQuestions(suiteKey)
      .then((d) => !cancelled && setData(d))
      .catch((err: unknown) => !cancelled && setError(err instanceof Error && err.message ? err.message : 'Could not load the questions'));
    return () => {
      cancelled = true;
    };
  }, [open, data, suiteKey, attempt]);

  const shown = useMemo(
    () => (data?.questions ?? []).filter((q) => category === ALL || q.category === category),
    [data, category],
  );

  return (
    <Dialog open={open} onClose={onClose} fullScreen={isPhone} fullWidth maxWidth="md" aria-labelledby="suite-questions-title">
      <DialogTitle id="suite-questions-title">Questions of {suiteTitle}</DialogTitle>
      <DialogContent dividers>
        <ErrorBanner error={error} onRetry={() => setAttempt((a) => a + 1)} />
        {!data && !error && <ListSkeleton rows={4} />}
        {data && (
          <>
            <Typography variant="body2" color="text.secondary" sx={{ mb: 2 }}>
              {data.total} questions, fixed for suite version {data.version} so results stay comparable. Read only.
            </Typography>
            <TextField
              select
              size="small"
              label="Category"
              value={category}
              onChange={(e) => setCategory(e.target.value)}
              sx={{ mb: 2, minWidth: { xs: '100%', sm: 240 } }}
            >
              <MenuItem value={ALL}>All categories ({data.total})</MenuItem>
              {Object.entries(data.categories).map(([name, count]) => (
                <MenuItem key={name} value={name}>
                  {categoryLabel(name)} ({count})
                </MenuItem>
              ))}
            </TextField>
            <Box role="list" aria-label="Questions">
              {shown.map((q) => (
                <Accordion key={q.id} disableGutters variant="outlined" role="listitem" sx={{ '&:not(:last-of-type)': { borderBottom: 0 } }}>
                  <AccordionSummary expandIcon={<ExpandMoreIcon />} aria-controls={`question-${q.id}`} id={`question-${q.id}-header`}>
                    <Box sx={{ minWidth: 0 }}>
                      <Typography variant="body2" sx={{ overflowWrap: 'anywhere' }}>
                        {q.question}
                      </Typography>
                      <Box sx={{ display: 'flex', gap: 1, mt: 0.5, flexWrap: 'wrap', alignItems: 'center' }}>
                        <Typography variant="caption" color="text.secondary">
                          {q.id}
                        </Typography>
                        <Chip size="small" label={categoryLabel(q.category)} variant="outlined" />
                      </Box>
                    </Box>
                  </AccordionSummary>
                  <AccordionDetails id={`question-${q.id}`}>
                    {q.referenceSql ? (
                      <>
                        <Typography variant="caption" color="text.secondary" component="p" sx={{ mb: 0.5 }}>
                          Reference SQL{q.orderMatters ? ' · row order matters' : ''}
                        </Typography>
                        <CodeBlock code={q.referenceSql} label={`Reference SQL of ${q.id}`} />
                      </>
                    ) : (
                      <Typography variant="body2" sx={{ overflowWrap: 'anywhere' }}>
                        Graded by its expected outcome: {typeof q.expect === 'string' ? q.expect : JSON.stringify(q.expect)}
                      </Typography>
                    )}
                    {q.followUpOf && (
                      <Typography variant="caption" color="text.secondary" component="p" sx={{ mt: 1 }}>
                        Follow-up of {q.followUpOf}
                      </Typography>
                    )}
                  </AccordionDetails>
                </Accordion>
              ))}
            </Box>
          </>
        )}
      </DialogContent>
      <DialogActions>
        <Button onClick={onClose} sx={{ minHeight: { xs: 44, sm: 'auto' } }}>
          Close
        </Button>
      </DialogActions>
    </Dialog>
  );
}
