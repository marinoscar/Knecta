/**
 * The result of "Validate against Ossie" (SMQ.15): the Ossie schema check and
 * Knecta's structural, reference and source checks, side by side. A source
 * check that could not run is shown as inconclusive or skipped, never as a
 * pass. Used by the page's dialog (the stored model) and the YAML tab (the
 * unsaved text).
 */
import {
  Alert,
  AlertTitle,
  Box,
  Button,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  Typography,
  useMediaQuery,
  useTheme,
} from '@mui/material';
import { isOssie03, sourceCheckSentence, type LocatedProblem, type ValidateResult } from '../../../services/semanticModelInterchange';
import { Ossie03Notice } from './Ossie03Notice';
import { ProblemList } from './ProblemList';

function count(n: number, word: string): string {
  return `${n.toLocaleString('en-US')} ${word}${n === 1 ? '' : 's'}`;
}

export interface OssieValidationResultProps {
  result: ValidateResult;
  linkFor?: (problem: LocatedProblem) => string | null;
  lineFor?: (problem: LocatedProblem) => number | null;
  onNavigate?: () => void;
}

export function OssieValidationResult({ result, linkFor, lineFor, onNavigate }: OssieValidationResultProps) {
  const { ossie, knecta } = result;
  const sources = sourceCheckSentence(knecta.sources);
  const sourceWarnings = knecta.warnings.filter((w) => w.code === 'SOURCE_NOT_FOUND' || w.code === 'SOURCE_CHECK_INCONCLUSIVE');
  const otherWarnings = knecta.warnings.filter((w) => !sourceWarnings.includes(w));
  const listProps = { linkFor, lineFor, onNavigate };
  return (
    <Box sx={{ display: 'flex', flexDirection: 'column', gap: 1.5 }} data-testid="ossie-validation-result">
      <Typography variant="subtitle2" component="h3">
        {`Ossie ${ossie.specVersion} schema`}
      </Typography>
      {ossie.valid ? (
        <Alert severity="success">{`Valid against the Ossie ${ossie.specVersion} schema.`}</Alert>
      ) : (
        <Alert severity="error">
          <AlertTitle>{count(ossie.problems.length, 'schema problem')}</AlertTitle>
          <ProblemList problems={ossie.problems} aria-label="Ossie schema problems" {...listProps} />
          {ossie.truncated && <Typography variant="body2" sx={{ mt: 1 }}>Only the first problems are listed.</Typography>}
        </Alert>
      )}
      <Ossie03Notice specVersion={ossie.specVersion} lossy={result.lossy} when="validate" />

      <Typography variant="subtitle2" component="h3" sx={{ mt: 1 }}>
        Knecta checks
      </Typography>
      {knecta.valid ? (
        <Alert severity="success">Names, references and relationship columns are consistent.</Alert>
      ) : (
        <Alert severity="error">
          <AlertTitle>{count(knecta.problems.length, 'problem')}</AlertTitle>
          <ProblemList problems={knecta.problems} aria-label="Knecta problems" {...listProps} />
        </Alert>
      )}
      <Alert severity={sources.severity} data-testid="source-check">
        {sources.text}
        {sourceWarnings.length > 0 && <ProblemList problems={sourceWarnings} aria-label="Source warnings" {...listProps} />}
      </Alert>
      {otherWarnings.length > 0 && (
        <Alert severity="warning">
          <AlertTitle>{count(otherWarnings.length, 'warning')}</AlertTitle>
          <ProblemList problems={otherWarnings} aria-label="Warnings" {...listProps} />
        </Alert>
      )}
      {knecta.fixedIssues.length > 0 && (
        <Alert severity="info">
          <AlertTitle>{isOssie03(ossie.specVersion) ? 'Fixed automatically on import' : 'Fixed automatically when saved'}</AlertTitle>
          <Box component="ul" sx={{ m: 0, pl: 2 }}>
            {knecta.fixedIssues.map((f, i) => (
              <Typography key={i} component="li" variant="body2">
                {f}
              </Typography>
            ))}
          </Box>
        </Alert>
      )}
      <Typography variant="body2" color="text.secondary">
        {result.stored
          ? `The check ran on the stored model (version ${result.modelVersion}) and its Ossie result was saved. The model did not change.`
          : 'The check ran on the text in the editor. Nothing was saved.'}
      </Typography>
    </Box>
  );
}

export interface OssieValidationDialogProps {
  result: ValidateResult | null;
  onClose: () => void;
  linkFor?: (problem: LocatedProblem) => string | null;
}

/** "Validate against Ossie" on the stored model: full screen on a phone. */
export function OssieValidationDialog({ result, onClose, linkFor }: OssieValidationDialogProps) {
  const theme = useTheme();
  const fullScreen = useMediaQuery(theme.breakpoints.down('sm'));
  return (
    <Dialog open={result !== null} onClose={onClose} fullScreen={fullScreen} fullWidth maxWidth="md" aria-labelledby="ossie-validation-title">
      <DialogTitle id="ossie-validation-title">Validate against Ossie</DialogTitle>
      <DialogContent dividers>{result && <OssieValidationResult result={result} linkFor={linkFor} onNavigate={onClose} />}</DialogContent>
      <DialogActions>
        <Button onClick={onClose} sx={{ minHeight: 44 }}>
          Close
        </Button>
      </DialogActions>
    </Dialog>
  );
}
