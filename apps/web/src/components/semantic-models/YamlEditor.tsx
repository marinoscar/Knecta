import { useState, useEffect } from 'react';
import {
  Box,
  Button,
  Chip,
  Alert,
  Snackbar,
  CircularProgress,
  Typography,
  List,
  ListItem,
  AlertTitle,
} from '@mui/material';
import {
  Save as SaveIcon,
  Check as CheckIcon,
  Undo as UndoIcon,
  ContentCopy as ContentCopyIcon,
  Download as DownloadIcon,
} from '@mui/icons-material';
import * as yamlParser from 'js-yaml';
import { ApiError, updateSemanticModel } from '../../services/api';
import { STALE_VERSION_MESSAGE, isStaleVersion } from '../../services/semanticModelElements';
import { elementLink, validateSemanticModelDocument, type LocatedProblem, type ValidateResult } from '../../services/semanticModelInterchange';
import { isOssie03Text } from './interchange/ossie03';
import { YamlCodeEditor, type YamlLineMark } from '../../ui';
import { lineOfPointer } from '../ontologies/business/yamlPointer';
import { OssieValidationResult } from './interchange/OssieValidationResult';
import { problemsOf } from './review/ossieProblems';
import { ProblemList } from './interchange/ProblemList';

interface YamlEditorProps {
  initialYaml: string;
  fileName: string;
  modelId: string;
  onSaveSuccess: (updatedModel: any, validation?: { fixedIssues: string[]; warnings: string[] }) => void;
  /** Without `semantic_models:write`: the text cannot change and Save, Validate and Cancel are not shown. */
  readOnly?: boolean;
  /** The model version the text was loaded at: sent as `If-Match`, so a stale save is refused (409). */
  modelVersion?: number;
  /** "Reload" of the stale-version message: load the latest model. */
  onReload?: () => void;
}

/** 422 details of `PATCH /semantic-models/:id`: structural issues, or Ossie schema problems. */
function refusedSave(err: unknown): { fatalIssues: string[]; warnings: string[] } {
  if (!(err instanceof ApiError)) return { fatalIssues: [err instanceof Error ? err.message : 'Validation failed'], warnings: [] };
  return { fatalIssues: problemsOf(err), warnings: (err.details as { warnings?: string[] } | undefined)?.warnings ?? [] };
}

interface ValidationResults {
  isValid: boolean;
  fatalIssues: string[];
  fixedIssues: string[];
  warnings: string[];
}

interface SnackbarState {
  open: boolean;
  message: string;
  severity: 'success' | 'error' | 'info' | 'warning';
}

export function YamlEditor({
  initialYaml,
  fileName,
  modelId,
  onSaveSuccess,
  readOnly = false,
  modelVersion,
  onReload,
}: YamlEditorProps) {
  const [stale, setStale] = useState(false);
  const [yamlContent, setYamlContent] = useState(initialYaml);
  const [savedYaml, setSavedYaml] = useState(initialYaml);
  const [saving, setSaving] = useState(false);
  const [validating, setValidating] = useState(false);
  const [validationResults, setValidationResults] = useState<ValidationResults | null>(null);
  /** "Validate" (SMQ.15): the Ossie and Knecta result for the text in the editor, or the parse problems. */
  const [ossieResult, setOssieResult] = useState<ValidateResult | null>(null);
  const [parseProblems, setParseProblems] = useState<LocatedProblem[]>([]);
  const [snackbar, setSnackbar] = useState<SnackbarState>({
    open: false,
    message: '',
    severity: 'success',
  });

  const isDirty = yamlContent !== savedYaml;
  /** #768: the editor saves the stored 0.1.1 shape only; a 0.3 document comes in through Import. */
  const is03 = !readOnly && isOssie03Text(yamlContent);

  // Update when initialYaml prop changes (e.g., after parent refreshes)
  useEffect(() => {
    setYamlContent(initialYaml);
    setSavedYaml(initialYaml);
  }, [initialYaml]);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(yamlContent);
      setSnackbar({ open: true, message: 'Copied to clipboard!', severity: 'success' });
    } catch (err) {
      console.error('Failed to copy:', err);
      setSnackbar({ open: true, message: 'Failed to copy to clipboard', severity: 'error' });
    }
  };

  const handleDownload = () => {
    const blob = new Blob([yamlContent], { type: 'text/yaml' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = fileName;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
  };

  const clearCheck = () => {
    setOssieResult(null);
    setParseProblems([]);
  };

  const handleCancel = () => {
    setYamlContent(savedYaml);
    setValidationResults(null);
    clearCheck();
  };

  /** Checks the unsaved text against Ossie and Knecta's checks (`POST /validate` with a document): nothing is stored. */
  const handleValidate = async () => {
    setValidating(true);
    setValidationResults(null);
    clearCheck();
    try {
      const result = await validateSemanticModelDocument(modelId, { document: yamlContent, format: 'yaml' });
      setOssieResult(result);
      if (result.ossie.valid && result.knecta.valid) {
        setSnackbar({ open: true, message: 'Validation passed', severity: 'success' });
      }
    } catch (err: any) {
      const problems = (err instanceof ApiError ? (err.details as { problems?: LocatedProblem[] } | undefined)?.problems : undefined) ?? [];
      if (err instanceof ApiError && err.status === 422 && problems.length > 0) {
        setParseProblems(problems);
      } else {
        setSnackbar({ open: true, message: err.message || 'The document could not be checked', severity: 'error' });
      }
    } finally {
      setValidating(false);
    }
  };

  const lineFor = (p: LocatedProblem): number | null => p.line ?? lineOfPointer(yamlContent, p.pointer);
  const marks: YamlLineMark[] = [
    ...parseProblems,
    ...(ossieResult ? [...ossieResult.ossie.problems, ...ossieResult.knecta.problems, ...ossieResult.knecta.warnings] : []),
  ].flatMap((p) => {
    const line = lineFor(p);
    return line === null ? [] : [{ line, severity: p.severity, message: p.message }];
  });

  const handleSave = async () => {
    setSaving(true);
    setValidationResults(null);

    // 1. Client-side YAML parse check
    let parsed;
    try {
      parsed = yamlParser.load(yamlContent);
    } catch (err: any) {
      setValidationResults({
        isValid: false,
        fatalIssues: [`YAML syntax error: ${err.message}`],
        fixedIssues: [],
        warnings: [],
      });
      setSaving(false);
      return;
    }

    if (!parsed || typeof parsed !== 'object') {
      setValidationResults({
        isValid: false,
        fatalIssues: ['YAML must parse to a valid object'],
        fixedIssues: [],
        warnings: [],
      });
      setSaving(false);
      return;
    }

    // 2. Call PATCH endpoint
    try {
      const result = await updateSemanticModel(modelId, { model: parsed as Record<string, unknown> }, modelVersion);

      // 3. Handle validation feedback from response
      if (result.validation) {
        setValidationResults({
          isValid: true,
          fatalIssues: [],
          fixedIssues: result.validation.fixedIssues || [],
          warnings: result.validation.warnings || [],
        });
      }

      // 4. Update saved state
      onSaveSuccess(result, result.validation);
      setSavedYaml(yamlContent); // Reset dirty tracking
      setStale(false);
      setSnackbar({ open: true, message: 'Model saved successfully', severity: 'success' });
    } catch (err: any) {
      // 5. A stale version (409): someone saved since this text was loaded
      if (isStaleVersion(err)) {
        setStale(true);
      } else if (err?.status === 422) {
        // 6. Structural issues or Ossie schema problems
        setValidationResults({ isValid: false, fixedIssues: [], ...refusedSave(err) });
      } else {
        setSnackbar({ open: true, message: err.message || 'Failed to save', severity: 'error' });
      }
    } finally {
      setSaving(false);
    }
  };

  return (
    <Box>
      {stale && (
        <Alert
          severity="warning"
          sx={{ mb: 2 }}
          action={
            onReload ? (
              <Button color="inherit" size="small" onClick={() => { setStale(false); onReload(); }}>
                Reload
              </Button>
            ) : undefined
          }
          onClose={() => setStale(false)}
        >
          {STALE_VERSION_MESSAGE} Your text is kept here until you reload.
        </Alert>
      )}
      {/* Toolbar */}
      <Box sx={{ display: 'flex', gap: 1, mb: 2, alignItems: 'center', flexWrap: 'wrap', '& .MuiButton-root': { minHeight: { xs: 44, sm: 0 } } }}>
        {!readOnly && (
          <>
            <Button
              startIcon={saving ? <CircularProgress size={16} /> : <SaveIcon />}
              variant="contained"
              onClick={handleSave}
              disabled={!isDirty || saving || readOnly || is03}
            >
              Save
            </Button>
            <Button
              startIcon={validating ? <CircularProgress size={16} /> : <CheckIcon />}
              variant="outlined"
              onClick={handleValidate}
              disabled={saving || validating || readOnly}
            >
              Validate
            </Button>
            <Button
              startIcon={<UndoIcon />}
              variant="text"
              onClick={handleCancel}
              disabled={!isDirty || saving}
            >
              Cancel
            </Button>
          </>
        )}
        <Box sx={{ flex: 1, display: { xs: 'none', sm: 'block' } }} />
        {readOnly && <Chip label="Read only" size="small" />}
        {isDirty && <Chip label="Unsaved changes" color="warning" size="small" />}
        <Button startIcon={<ContentCopyIcon />} variant="outlined" onClick={handleCopy}>
          Copy
        </Button>
        <Button startIcon={<DownloadIcon />} variant="outlined" onClick={handleDownload}>
          Download
        </Button>
      </Box>

      {is03 && (
        <Alert severity="info" sx={{ mb: 2 }}>
          This text is an Ossie 0.3 document, and only Ossie 0.1.1 can be saved here. Validate checks it; to bring it into the model, use Import on this page.
        </Alert>
      )}

      {/* CodeMirror Editor (the app's shared YAML editor) */}
      <YamlCodeEditor
        value={yamlContent}
        height="600px"
        readOnly={readOnly}
        marks={readOnly ? undefined : marks}
        onChange={(value) => {
          setYamlContent(value);
          clearCheck();
        }}
        aria-label="Semantic model YAML"
      />

      {/* "Validate": the Ossie and Knecta result for this text (SMQ.15) */}
      {parseProblems.length > 0 && (
        <Alert severity="error" sx={{ mt: 2 }} onClose={clearCheck}>
          <AlertTitle>The text cannot be read</AlertTitle>
          <ProblemList problems={parseProblems} lineFor={lineFor} aria-label="Parse problems" />
        </Alert>
      )}
      {ossieResult && (
        <Box sx={{ mt: 2 }}>
          <OssieValidationResult
            result={ossieResult}
            lineFor={lineFor}
            linkFor={(p) => (p.element ? elementLink(modelId, p.element) : null)}
          />
        </Box>
      )}

      {/* Validation Panel */}
      {validationResults && (
        <Box sx={{ mt: 2, display: 'flex', flexDirection: 'column', gap: 1 }}>
          {/* Fatal errors */}
          {validationResults.fatalIssues.length > 0 && (
            <Alert severity="error" onClose={() => setValidationResults(null)}>
              <AlertTitle>Validation Errors</AlertTitle>
              <List dense sx={{ m: 0, p: 0 }}>
                {validationResults.fatalIssues.map((issue, idx) => (
                  <ListItem key={idx} sx={{ py: 0.5, px: 0, display: 'list-item', ml: 2 }}>
                    <Typography variant="body2">{issue}</Typography>
                  </ListItem>
                ))}
              </List>
            </Alert>
          )}

          {/* Auto-fixed issues */}
          {validationResults.fixedIssues.length > 0 && (
            <Alert severity="info" onClose={() => setValidationResults(null)}>
              <AlertTitle>Auto-fixed Issues</AlertTitle>
              <List dense sx={{ m: 0, p: 0 }}>
                {validationResults.fixedIssues.map((issue, idx) => (
                  <ListItem key={idx} sx={{ py: 0.5, px: 0, display: 'list-item', ml: 2 }}>
                    <Typography variant="body2">{issue}</Typography>
                  </ListItem>
                ))}
              </List>
            </Alert>
          )}

          {/* Warnings */}
          {validationResults.warnings.length > 0 && (
            <Alert severity="warning" onClose={() => setValidationResults(null)}>
              <AlertTitle>Warnings</AlertTitle>
              <List dense sx={{ m: 0, p: 0 }}>
                {validationResults.warnings.map((warning, idx) => (
                  <ListItem key={idx} sx={{ py: 0.5, px: 0, display: 'list-item', ml: 2 }}>
                    <Typography variant="body2">{warning}</Typography>
                  </ListItem>
                ))}
              </List>
            </Alert>
          )}

          {/* Success message when valid and no issues */}
          {validationResults.isValid &&
            validationResults.fatalIssues.length === 0 &&
            validationResults.fixedIssues.length === 0 &&
            validationResults.warnings.length === 0 && (
              <Alert severity="success" onClose={() => setValidationResults(null)}>
                Validation passed successfully
              </Alert>
            )}
        </Box>
      )}

      {/* Snackbar */}
      <Snackbar
        open={snackbar.open}
        autoHideDuration={3000}
        onClose={() => setSnackbar({ ...snackbar, open: false })}
        anchorOrigin={{ vertical: 'bottom', horizontal: 'center' }}
      >
        <Alert
          onClose={() => setSnackbar({ ...snackbar, open: false })}
          severity={snackbar.severity}
          sx={{ width: '100%' }}
        >
          {snackbar.message}
        </Alert>
      </Snackbar>
    </Box>
  );
}
