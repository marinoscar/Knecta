/** How much of the model's window a context takes (#643). An estimate, so it says "about"; there is no limit to count against. */
import { Alert, Box, Button, LinearProgress, Typography } from '@mui/material';
import { ErrorBanner } from '../../../ui';
import { areNotesOver, mayNotesBeOver, type ContextMeter, type SizedContext } from './useContextMeasure';

const n = (v: number) => v.toLocaleString('en-US');
/** Three digits that mean something: 81,934 is 81,900. */
const rounded = (v: number) => (v < 1000 ? v : Number(v.toPrecision(3)));
const about = (v: number) => `about ${n(rounded(v))}`;

function shareText(share: number): string {
  const percent = share * 100;
  if (percent > 0 && percent < 1) return 'less than 1%';
  // Never "100%" for a context that does not quite fit, or quite fits
  return `${n(share > 1 ? Math.ceil(percent) : Math.floor(percent))}%`;
}

/** What the steps will read (#1339). An API from before it always sent the whole context. */
function readingText(mode: 'whole' | 'selected' | null | undefined): string {
  if (mode === null) return 'Every step reads all of a small context. Of a large one, each step reads your notes, the general parts and the parts about its tables. Which applies here is not known, because the limit of the model is not known.';
  return mode === 'selected' ? 'It is large, so each step reads your notes, the general parts and the parts about its tables.' : 'Every step reads all of it.';
}

/** The typed text alone is too large: a file would be read in parts, a typed text is not. */
function notesOverText({ notesTokens, modelWindowTokens: window, limits }: SizedContext): string {
  const most = !limits
    ? `the model reads at most ${n(window ?? 0)} in one call`
    : `the context may take at most ${n(limits.callTokens)} of the ${n(limits.windowTokens)} the model reads in one call`;
  return `The text you wrote is too large for the AI model: about ${n(notesTokens)} tokens, and ${most}. Every step reads all of what you write. Shorten it, or put reference text in a file. Until then, AI runs and suggestions are refused.`;
}

export interface ContextSizeMeterProps {
  meter: ContextMeter;
  /** What cannot be done while the context is over the window. */
  overConsequence: string;
  /** The run's tables are known, but not the columns of all of them. */
  perRunUnknown?: boolean;
  bannerId?: string;
}

export function ContextSizeMeter({ meter, overConsequence, perRunUnknown, bannerId }: ContextSizeMeterProps) {
  const { status, measure, error, over } = meter;
  const window = measure?.modelWindowTokens ?? null;
  const share = measure?.share ?? null;
  const checking = status === 'measuring';
  const inParts = measure?.mode === 'selected' || measure?.mode === null;

  return (
    <Box component="section" aria-label="Size of the context" sx={{ borderTop: 1, borderColor: 'divider', pt: 1.5, minWidth: 0 }}>
      {over && measure && (
        <Box id={bannerId}>
          <ErrorBanner
            error={
              areNotesOver(measure)
                ? notesOverText(measure)
                : `The context is too large for the AI model: about ${n(measure.tokensEstimate)} tokens, and the model reads at most ${n(window ?? 0)} in one call. ${overConsequence}`
            }
          />
        </Box>
      )}
      {measure && mayNotesBeOver(measure) && (
        <Alert severity="warning" sx={{ mb: 1 }}>
          The text you wrote is long: about {n(measure.notesTokens)} tokens, and every step reads all of it. How much the AI model reads in one call is not known, so it may not fit. You can go on, or put reference text in a file.
        </Alert>
      )}
      <Box role="status" sx={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', columnGap: 2 }}>
        <Typography variant="body2">
          {measure ? `About ${n(rounded(measure.tokensEstimate))} ${measure.tokensEstimate === 1 ? 'token' : 'tokens'}` : status === 'empty' ? 'No context yet' : checking ? 'Checking the size...' : 'Size not known'}
          {measure && checking ? ', checking again...' : ''}
        </Typography>
        {measure && (
          <Typography variant="body2" color={over ? 'error.main' : 'text.secondary'}>
            {share === null ? 'How much the selected model can read at once is not known' : `${shareText(share)} of what the selected model can read at once`}
          </Typography>
        )}
      </Box>
      {share !== null && (
        <LinearProgress
          variant="determinate"
          value={Math.min(100, share * 100)}
          color={over ? 'error' : 'primary'}
          aria-label="Share of what the model can read at once"
          aria-valuetext={shareText(share)}
          sx={{ height: 8, borderRadius: 4, my: 0.75, bgcolor: 'action.selected', '& .MuiLinearProgress-bar': { borderRadius: 4 } }}
        />
      )}
      {status === 'failed' && error && (
        <Alert
          severity="warning"
          sx={{ my: 1 }}
          action={
            <Button color="inherit" size="small" onClick={() => void meter.retry()} sx={{ minHeight: 44, whiteSpace: 'nowrap' }}>
              Check again
            </Button>
          }
        >
          {error}
        </Alert>
      )}
      {measure?.perRunCalls != null && measure.perRunTokensEstimate !== null && measure.perRunCalls > 0 && (
        <Typography variant="body2" color="text.secondary">
          A run makes {about(measure.perRunCalls)} AI {measure.perRunCalls === 1 ? 'call' : 'calls'}{inParts ? '.' : ` and each reads the whole context: ${about(measure.perRunTokensEstimate)} tokens of context in all.`}
        </Typography>
      )}
      {perRunUnknown && measure && (
        <Typography variant="body2" color="text.secondary">
          {inParts ? 'Each AI call of the run reads context.' : 'Every AI call of the run reads the whole context.'} How many calls it makes is not known, because the source does not report the columns of every table.
        </Typography>
      )}
      {share !== null && measure?.fitsOneCall === null && !inParts && (
        <Typography variant="body2" color="text.secondary">
          The run also uses a model whose limit is not known, so it cannot be said in advance whether the context fits every call.
        </Typography>
      )}
      {measure && !over && (
        <Typography variant="body2" color="text.secondary">
          {readingText(measure.mode)}
        </Typography>
      )}
    </Box>
  );
}
