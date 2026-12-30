/**
 * The frame of the dataset, relationship and metric editors (#618, mocks 03
 * to 09): status chips in the header, a Form and a YAML tab over one draft,
 * and Check, Save and "Save and accept" in the footer. The state comes from
 * `useElementEditor`; the form, the check result and the AI panel are the
 * caller's. Full screen on a phone.
 *
 * Without write permission it shows the element and offers only Close.
 */
import { useEffect, useId, useRef, type ReactNode } from 'react';
import {
  Alert,
  AlertTitle,
  Box,
  Button,
  CircularProgress,
  Dialog,
  IconButton,
  Tab,
  Tabs,
  Typography,
} from '@mui/material';
import {
  CheckBoxOutlined as CheckIcon,
  CheckCircleOutline as PassedIcon,
  Close as CloseIcon,
  DoneAll as AcceptIcon,
  ErrorOutline as ProblemIcon,
  InfoOutlined as InfoIcon,
} from '@mui/icons-material';
import { STALE_VERSION_MESSAGE } from '../../../services/semanticModelElements';
import type { CheckElementResult } from '../../../services/semanticModelAuthoring';
import { YamlCodeEditor, useBreakpoint } from '../../../ui';
import { YamlDocumentEditor } from '../../ontologies/business/YamlDocumentEditor';
import { lineOfPointer } from '../../ontologies/business/yamlPointer';
import { isOwnFragmentProblem } from '../review/ossieProblems';
import { ReviewStatusChip } from '../review/ReviewParts';
import { problemLines } from './draftProblems';
import { READ_ONLY_MODEL } from '../../access/useItemAccess';
import { AiButton, AiDraftNote, CheckChip, type AiButtonProps } from './EditorParts';
import type { EditorTab, ElementEditor } from './useElementEditor';
import { kindWord } from '../../shell/flowText';

/** Pause before typed YAML is checked: longer than elsewhere, because these checks are limited per minute. */
export const YAML_CHECK_DEBOUNCE_MS = 1500;

export interface ElementEditorDialogProps<R extends CheckElementResult = CheckElementResult> {
  editor: ElementEditor<R>;
  /** "New relationship" or "Edit returns_to_orders". */
  title: string;
  subtitle?: ReactNode;
  /** The Form tab. Its inputs read `editor.fragment`, write with `editor.update` and take `editor.readOnly`. */
  form: ReactNode;
  /** The check result, under the form and the YAML. Shown whenever given: pass null without a result. */
  checkView?: ReactNode;
  /** A second column (AI candidates, a metric's checks). On a phone and a tablet it stacks. */
  side?: ReactNode;
  /** Where `side` goes when it stacks (default `top`). */
  sidePlacement?: 'top' | 'bottom';
  /** The AI button in the tab row (the header on a phone). Pass null when `useAiAvailable` is false. */
  ai?: Omit<AiButtonProps, 'short'> | null;
  /** What Check looks at, shown before the first check ("Check looks at the join on the data source."). */
  notCheckedHint: string;
  /** Replaces the footer's sentence. */
  footerHint?: ReactNode;
  /** Default "Save" ("Save dataset and 3 relationships"). */
  saveLabel?: string;
  /** Line above the YAML ("One relationship in Ossie 0.1.1. A change here is also in the form."). */
  yamlNote?: string;
  /** More chips after the status chips of the header ("Query tested"). */
  headerChips?: ReactNode;
}

const STEP_TEXT = { write: 'Saving...', check: 'Saved. Running the check on the data source...', accept: 'Accepting...' } as const;

type Hint = { text: string; tone: 'info' | 'passed' | 'problem' };

/** The footer's sentence: what stands between this draft and a save or an acceptance. */
function hintOf<R extends CheckElementResult>(e: ElementEditor<R>, notCheckedHint: string): Hint {
  if (e.step) return { text: STEP_TEXT[e.step], tone: 'info' };
  if (e.gone) return { text: `This ${kindWord(e.kind)} is no longer in the model, so it cannot be saved.`, tone: 'problem' };
  if (e.reloading) return { text: 'Loading the latest version...', tone: 'info' };
  if (e.stale) return { text: 'Load the latest version to save.', tone: 'problem' };
  if (e.busy === 'check') return { text: 'Checking the draft. Nothing is stored.', tone: 'info' };
  if (e.yamlInvalid) return { text: 'The YAML cannot be read. Fix it to save.', tone: 'problem' };
  if (e.result && !e.result.valid) {
    const n = e.result.problems.length + e.result.documentProblems.length;
    const line = e.tab === 'yaml' && n === 1 && e.result.problems.length === 1 ? lineOfPointer(e.yaml.text, e.result.problems[0].pointer) : null;
    return { text: line !== null ? `Fix the problem on line ${line} to save.` : `Fix the ${n === 1 ? 'problem' : `${n} problems`} to save.`, tone: 'problem' };
  }
  if (e.missing) return { text: e.missing, tone: 'info' };
  if (e.yamlPending) return { text: 'Checking the YAML...', tone: 'info' };
  if (e.applyLabel) return { text: 'Nothing is stored until you save.', tone: 'info' };
  // PUT keeps the review status, so only a waiting element "stays" Needs review
  const keeps = !e.element || e.element.reviewStatus === 'needs_review' ? 'Save keeps it as Needs review.' : 'Save keeps its review status.';
  if (e.textsOnly) return { text: `You can change the name, descriptions and synonyms. The rest: ${e.textsOnly.charAt(0).toLowerCase()}${e.textsOnly.slice(1)}. ${keeps}`, tone: 'info' };
  const status = e.result?.check?.status;
  if (status === 'passed' && !e.dirty && e.element?.reviewStatus === 'accepted') return { text: `The check passed. This ${kindWord(e.kind)} is already accepted, and nothing changed.`, tone: 'passed' };
  if (status === 'passed') return { text: `The check passed on this draft. ${keeps}`, tone: 'passed' };
  if (status === 'failed') return { text: 'Can be saved, cannot be accepted until the check passes.', tone: 'problem' };
  if (status === 'inconclusive') return { text: 'Could not be checked. It can be saved, and accepted later from the review list.', tone: 'problem' };
  return { text: e.dirty || e.isNew ? `Not checked yet. ${notCheckedHint}` : notCheckedHint, tone: 'info' };
}

const HINT_ICON = { info: InfoIcon, passed: PassedIcon, problem: ProblemIcon };

export function ElementEditorDialog<R extends CheckElementResult = CheckElementResult>({
  editor: e,
  title,
  subtitle,
  form,
  checkView,
  side,
  sidePlacement = 'top',
  ai,
  notCheckedHint,
  footerHint,
  saveLabel = 'Save',
  yamlNote,
  headerChips,
}: ElementEditorDialogProps<R>) {
  const { isPhone, isDesktop } = useBreakpoint();
  const titleId = useId();
  const tabId = useId();
  const hintId = useId();
  const saving = e.busy === 'save' || e.busy === 'accept';

  const chips = (
    <>
      <ReviewStatusChip reviewStatus={e.element?.reviewStatus ?? 'needs_review'} checkStatus={e.element?.checkStatus ?? 'not_checked'} />
      <CheckChip status={e.checkStatus} />
      {headerChips}
    </>
  );
  const close = (
    <IconButton aria-label="Close" onClick={() => void e.requestClose()} disabled={saving} sx={{ width: 44, height: 44, flexShrink: 0 }}>
      <CloseIcon />
    </IconButton>
  );
  const aiButton = ai && e.canWrite ? <AiButton {...ai} disabled={ai.disabled || saving} short={isPhone} /> : null;

  const lines = e.result && !e.result.valid ? problemLines(e.result) : [];
  // A long form is often scrolled down when Save or Check is pressed: bring what stops them, and its buttons, into view
  const alertsRef = useRef<HTMLDivElement | null>(null);
  const blocker = e.gone ?? e.error ?? (e.stale ? 'stale' : e.tab === 'form' && lines.length > 0 ? lines.join('\n') : null);
  useEffect(() => {
    if (blocker !== null) alertsRef.current?.scrollIntoView?.({ block: 'nearest' });
  }, [blocker]);

  const staleButtons = (
    <Box sx={{ display: 'flex', gap: 0.5, '& .MuiButton-root': { minHeight: { xs: 44, sm: 32 }, whiteSpace: 'nowrap' } }}>
      <Button color="inherit" size="small" onClick={() => e.reload(e.isNew)}>
        Reload
      </Button>
      {!e.isNew && e.dirty && (
        <Button color="inherit" size="small" onClick={() => e.reload(true)}>
          Keep my draft
        </Button>
      )}
    </Box>
  );
  const alerts = (
    <>
      {e.gone && (
        <Alert severity="error" role="alert" sx={{ overflowWrap: 'anywhere' }}>
          {e.gone} Your draft cannot be saved. Copy what you need from it, then close the editor.
        </Alert>
      )}
      {e.renamed && !e.gone && (
        <Alert severity="info" role="status" sx={{ overflowWrap: 'anywhere' }}>
          {e.renamed}
        </Alert>
      )}
      {e.stale && !e.gone && (
        <Alert
          severity="warning"
          role="alert"
          // Beside the text on a phone they would leave it a narrow column
          action={isPhone ? undefined : staleButtons}
        >
          {e.isNew
            ? 'Someone changed this model since you opened it. Reload to load the latest version; your draft stays.'
            : !e.dirty
              ? // Also after a write of the editor's own (a field of a dataset), so nobody else is named
                'This is not the latest version of the model. Reload to load it; you have no unsaved changes here.'
              : `${STALE_VERSION_MESSAGE} Reload replaces your draft with the stored version; "Keep my draft" keeps yours, to save over it.`}
          {isPhone && staleButtons}
        </Alert>
      )}
      {e.error && (
        <Alert severity="error" role="alert" onClose={e.clearError} sx={{ overflowWrap: 'anywhere' }}>
          {e.error}
        </Alert>
      )}
      {/* The YAML editor lists the problems itself, with their lines */}
      {e.tab === 'form' && lines.length > 0 && (
        <Alert severity="error" role="alert">
          <AlertTitle>{lines.length === 1 ? '1 problem' : `${lines.length} problems`}</AlertTitle>
          <Box component="ul" sx={{ m: 0, pl: 2 }}>
            {lines.map((l, i) => (
              <Box component="li" key={i} sx={{ overflowWrap: 'anywhere' }}>
                {l}
              </Box>
            ))}
          </Box>
        </Alert>
      )}
      {e.aiDrafted && <AiDraftNote />}
    </>
  );

  const panel = (value: EditorTab, content: ReactNode) =>
    e.tab === value && (
      <Box role="tabpanel" id={`${tabId}-${value}`} aria-labelledby={`${tabId}-${value}-tab`} sx={{ minWidth: 0 }}>
        {content}
      </Box>
    );

  const sideBox = side ? (
    <Box sx={isDesktop ? { flex: '0 0 340px', minWidth: 0, borderLeft: 1, borderColor: 'divider', bgcolor: 'action.hover', p: 2.5, overflowY: 'auto' } : { minWidth: 0 }}>{side}</Box>
  ) : null;

  const main = (
    <Box sx={{ display: 'flex', flexDirection: 'column', gap: 2, minWidth: 0, ...(isDesktop ? { flex: '1 1 0', p: 3, overflowY: 'auto' } : {}) }}>
      <Box ref={alertsRef} sx={{ display: 'flex', flexDirection: 'column', gap: 2, scrollMargin: '16px', '&:empty': { display: 'none' } }}>
        {alerts}
      </Box>
      {!isDesktop && sidePlacement === 'top' && sideBox}
      {panel('form', form)}
      {panel(
        'yaml',
        e.canWrite && !e.textsOnly ? (
          <YamlDocumentEditor
            key={e.yaml.key}
            embedded
            initialText={e.yaml.text}
            onChange={e.yaml.onChange}
            validate={e.yaml.validate}
            problems={e.yaml.problems}
            isOwnProblem={isOwnFragmentProblem}
            readOnly={e.readOnly}
            debounceMs={YAML_CHECK_DEBOUNCE_MS}
            note={yamlNote ?? `One ${kindWord(e.kind)} in Ossie 0.1.1. A change here is also in the form.`}
            aria-label={`YAML of ${e.name}`}
          />
        ) : (
          <YamlCodeEditor value={e.yaml.text} readOnly minHeight="240px" maxHeight="56vh" aria-label={`YAML of ${e.name}`} />
        ),
      )}
      {checkView}
      {!isDesktop && sidePlacement === 'bottom' && sideBox}
    </Box>
  );

  const hint = hintOf(e, notCheckedHint);
  const HintIcon = HINT_ICON[hint.tone];
  const spinner = <CircularProgress size={16} color="inherit" />;
  const checkButton = e.textsOnly ? null : (
    <Button variant="outlined" startIcon={e.busy === 'check' ? spinner : <CheckIcon aria-hidden />} onClick={() => void e.check()} disabled={!e.canCheck}>
      Check
    </Button>
  );
  const primary = e.applyLabel ? (
    <Button variant="contained" onClick={e.apply} disabled={!e.canSave} aria-describedby={e.canSave ? undefined : hintId}>
      {e.applyLabel}
    </Button>
  ) : e.textsOnly ? null : (
    <Button
      variant="contained"
      startIcon={e.busy === 'accept' ? spinner : <AcceptIcon aria-hidden />}
      onClick={() => void e.save(true)}
      disabled={!e.canAccept}
      aria-describedby={e.canAccept ? undefined : hintId}
    >
      Save and accept
    </Button>
  );
  const saveButton = e.applyLabel ? null : (
    <Button variant={e.textsOnly ? 'contained' : 'outlined'} startIcon={e.busy === 'save' ? spinner : undefined} onClick={() => void e.save(false)} disabled={!e.canSave}>
      {saveLabel}
    </Button>
  );

  return (
    <Dialog
      open
      onClose={() => void e.requestClose()}
      fullWidth
      maxWidth={side ? 'lg' : 'md'}
      fullScreen={isPhone}
      aria-labelledby={titleId}
      PaperProps={{ sx: { display: 'flex', flexDirection: 'column' } }}
    >
      <Box component="header" sx={{ px: { xs: 1, sm: 3 }, pt: { xs: 1, sm: 2.5 }, flexShrink: 0 }}>
        <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
          {isPhone && close}
          <Box sx={{ flex: '1 1 0', minWidth: 0 }}>
            <Typography id={titleId} component="h2" variant="h6" sx={{ overflowWrap: 'anywhere' }}>
              {title}
            </Typography>
            {subtitle && (
              <Typography component="div" variant="body2" color="text.secondary" sx={{ overflowWrap: 'anywhere' }}>
                {subtitle}
              </Typography>
            )}
          </Box>
          {isPhone ? (
            aiButton
          ) : (
            <>
              <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 1, justifyContent: 'flex-end' }}>{chips}</Box>
              {close}
            </>
          )}
        </Box>
        {isPhone && <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 1, mt: 1, px: 1 }}>{chips}</Box>}
      </Box>
      <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, px: { xs: 0, sm: 3 }, mt: 1, borderBottom: 1, borderColor: 'divider', flexShrink: 0 }}>
        <Tabs
          value={e.tab}
          onChange={(_ev, v: EditorTab) => void e.switchTab(v)}
          variant={isPhone ? 'fullWidth' : 'standard'}
          aria-label="Editor views"
          sx={{ flex: '1 1 0', '& .MuiTab-root': { minHeight: 44, textTransform: 'none' } }}
        >
          <Tab value="form" label="Form" id={`${tabId}-form-tab`} aria-controls={`${tabId}-form`} disabled={saving} />
          <Tab value="yaml" label="YAML" id={`${tabId}-yaml-tab`} aria-controls={`${tabId}-yaml`} disabled={saving} />
        </Tabs>
        {!isPhone && aiButton}
      </Box>

      {isDesktop ? (
        <Box sx={{ display: 'flex', flex: '1 1 auto', minHeight: 0 }}>
          {main}
          {sideBox}
        </Box>
      ) : (
        <Box sx={{ flex: '1 1 auto', minHeight: 0, overflowY: 'auto', p: 2 }}>{main}</Box>
      )}

      <Box
        component="footer"
        sx={{
          borderTop: 1,
          borderColor: 'divider',
          px: { xs: 2, sm: 3 },
          py: 2,
          flexShrink: 0,
          display: 'flex',
          flexDirection: { xs: 'column', md: 'row' },
          gap: 1.5,
          alignItems: { xs: 'stretch', md: 'center' },
          '& .MuiButton-root': { minHeight: 44, textTransform: 'none' },
        }}
      >
        <Box id={hintId} aria-live="polite" sx={{ flex: '1 1 0', minWidth: 0 }}>
          {!e.canWrite ? (
            <Typography variant="body2" color="text.secondary">
              {READ_ONLY_MODEL}
            </Typography>
          ) : (
            footerHint ?? (
              <Typography variant="body2" color="text.secondary" component="div" sx={{ display: 'flex', gap: 1, alignItems: 'flex-start' }}>
                <HintIcon fontSize="small" aria-hidden sx={{ mt: '1px' }} color={hint.tone === 'passed' ? 'success' : 'inherit'} />
                <span>{hint.text}</span>
              </Typography>
            )
          )}
        </Box>
        {!e.canWrite ? (
          <Button onClick={() => void e.requestClose()}>Close</Button>
        ) : isPhone ? (
          // The thumb's order: the main action across, then the two others (the close button is Cancel)
          <>
            {primary}
            <Box sx={{ display: 'flex', gap: 1, '& > *': { flex: '1 1 0' } }}>
              {checkButton}
              {saveButton}
            </Box>
          </>
        ) : (
          <Box sx={{ display: 'flex', gap: 1, justifyContent: 'flex-end', flexShrink: 0, flexWrap: 'wrap' }}>
            <Button onClick={() => void e.requestClose()} disabled={saving}>
              Cancel
            </Button>
            {checkButton}
            {saveButton}
            {primary}
          </Box>
        )}
      </Box>
    </Dialog>
  );
}
