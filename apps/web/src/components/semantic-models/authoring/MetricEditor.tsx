/**
 * Add or edit one metric (#625, mocks 07 and 08): the metric's form over the
 * shared editor, an AI draft from a sentence for a new one, and the eight
 * checks by name with what each found. The dry run proves that the formula
 * runs; no value from the data is ever shown.
 *
 * Mount it to open it, with a `key` per metric. A stored metric comes with its
 * fragment, so one that is not in the document cannot open as a blank draft.
 */
import { useRef, useState, useLayoutEffect } from 'react';
import { Box, Button, Typography } from '@mui/material';
import type { Fragment } from '../../../services/semanticModelAuthoring';
import { blocksMetric, useWarehouseAccess } from '../../access/WarehouseAccess';
import { useBreakpoint, useConfirm } from '../../../ui';
import { MetricCheckList } from '../review/MetricCheckList';
import { metricScope } from '../review/MetricPanel';
import { CheckOutcome } from '../review/ReviewParts';
import { NEW_METRIC, datasetNames, hasDraftedValues, keepOwnValues, metricValues, prepareMetric } from '../review/metricDocument';
import { allMetricChecks, passedChecks } from '../review/metricEvidence';
import { CheckResultCard } from './EditorParts';
import { ElementEditorDialog } from './ElementEditorDialog';
import { MetricDraftPanel } from './MetricDraftPanel';
import { MetricForm } from './MetricForm';
import { numberFormatMissing } from './numberFormatValue';
import type { SaveOutcome } from './saveSequence';
import type { StoredElement } from './storedElement';
import { useAiAvailable, useAiDraft } from './useAiDraft';
import { useElementEditor, type EditorTab, type ElementEditor } from './useElementEditor';

export interface MetricEditorProps {
  modelId: string;
  /** The stored Ossie document (its datasets and fields) and the version it was loaded at. */
  document: Record<string, unknown> | null;
  modelVersion: number;
  /** The stored metric and its fragment; null adds one at model level. Read when the editor opens. */
  opened: StoredElement | null;
  canWrite: boolean;
  /** Default `form`. */
  initialTab?: EditorTab;
  onSaved: (outcome: SaveOutcome) => void;
  onClose: () => void;
  onReload: () => void;
}

const CHECK_TITLE = { passed: 'Check passed', failed: 'Check failed', inconclusive: 'Could not be checked' } as const;

/** What still stands between the draft and a save. */
function missingOf(fragment: Fragment): string | null {
  const v = metricValues(fragment);
  if (v.name.trim() === '') return v.expression.trim() === '' ? 'Give the metric a name and a formula to save it.' : 'Give the metric a name to save it.';
  if (v.expression.trim() === '') return 'Write a formula to save the metric.';
  return numberFormatMissing(v.numberFormat);
}

/** The checks to show: of the draft, or the stored ones while a stored metric is unchanged. */
function shownCheck(e: ElementEditor) {
  if (e.result?.check) return { status: e.result.check.status, evidence: e.result.check.evidence, reasonCode: e.result.check.reasonCode, of: 'On this draft' };
  if (!e.dirty && !e.result && e.element && e.element.checkStatus !== 'not_checked') {
    return { status: e.element.checkStatus, evidence: e.element.evidence, reasonCode: e.element.reasonCode, of: 'When it was last checked' };
  }
  return null;
}

function MetricChecks({ editor: e }: { editor: ElementEditor }) {
  const shown = shownCheck(e);
  const evidence = shown?.evidence ?? null;
  const checks = allMetricChecks(evidence);
  const list = <MetricCheckList checks={checks} evidence={evidence} reasonCode={shown?.reasonCode} explainPassed />;
  const warned = checks.filter((c) => c.status === 'warning').length;
  // The plain aggregate is in the list; any other warning of the API is said here
  const others = (e.result?.warnings ?? []).filter((w) => w.code !== 'plain_aggregate');
  return (
    <Box sx={{ display: 'flex', flexDirection: 'column', gap: 1.5 }}>
      {shown ? (
        <CheckResultCard status={shown.status} title={CHECK_TITLE[shown.status]} note={`${shown.of} · ${passedChecks(checks)} of ${checks.length} passed${warned > 0 ? `, ${warned} with a warning` : ''}`}>
          {list}
        </CheckResultCard>
      ) : (
        <Box component="section" aria-label="Checks of the metric" sx={{ border: 1, borderColor: 'divider', borderRadius: 1, p: 2 }}>
          <Typography component="h3" variant="subtitle1" sx={{ fontWeight: 600 }}>
            {e.busy === 'check' ? 'Checking...' : 'Not checked yet'}
          </Typography>
          <Typography variant="body2" color="text.secondary" sx={{ mb: 1.5 }}>
            {e.textsOnly ? `${e.textsOnly}.` : e.result && !e.result.valid ? 'These run once the problems of the draft are fixed.' : 'Check runs these on the draft. Nothing is stored.'}
          </Typography>
          {list}
        </Box>
      )}
      {others.map((w, i) => (
        <Typography key={i} variant="body2" color="warning.main">
          {w.message}
        </Typography>
      ))}
      <Typography variant="body2" color="text.secondary">
        The dry run proves the formula runs. It never shows a value from your data.
      </Typography>
    </Box>
  );
}

export function MetricEditor({ modelId, document, modelVersion, opened, canWrite, initialTab = 'form', onSaved, onClose, onReload }: MetricEditorProps) {
  const { isPhone } = useBreakpoint();
  const confirm = useConfirm();
  const warehouse = useWarehouseAccess();
  const e = useElementEditor({
    modelId,
    modelVersion,
    kind: 'metric',
    element: opened?.element ?? null,
    initialFragment: opened?.fragment ?? NEW_METRIC,
    canWrite,
    textsOnly: blocksMetric(warehouse, document, opened?.fragment ?? null) ? warehouse.reason : null,
    fallbackName: opened ? 'this metric' : 'the new metric',
    missing: missingOf,
    prepare: prepareMetric,
    onSaved,
    onClose,
    onReload,
  });
  // A reload can bring another row: a new name, status or check
  const { element: metric } = e;
  const openOn = useRef(initialTab);
  const { switchTab } = e;
  useLayoutEffect(() => {
    if (openOn.current !== 'form') void switchTab(openOn.current);
    openOn.current = 'form';
  }, [switchTab]);

  const aiAvailable = useAiAvailable(canWrite);
  const draft = useAiDraft(modelId);
  /** On a phone the panel opens from the header (mock 08); wider screens show it above the form. */
  const [askOpen, setAskOpen] = useState(false);
  const [notApplied, setNotApplied] = useState<string | null>(null);
  const latest = useRef(e.fragment);
  latest.current = e.fragment;
  /** The person's own values, which another draft starts from instead of the last answer. */
  const own = useRef<Fragment>(e.fragment);

  const askDraft = async (request: string, dataset: string) => {
    setNotApplied(null);
    const from = e.aiDrafted ? own.current : e.fragment;
    if (!e.aiDrafted && hasDraftedValues(from)) {
      const ok = await confirm({
        title: 'Replace what you wrote?',
        body: 'The AI draft replaces the display name, formula, description and business question in the form. The name and your synonyms stay.',
        confirmLabel: 'Draft with AI',
      });
      if (!ok) return;
    }
    const shown = latest.current;
    const answer = await draft.ask({ kind: 'metric', request, fragment: from, ...(dataset ? { dataset } : {}) });
    const found = answer?.drafts[0];
    if (!found) return;
    if (latest.current !== shown) {
      setNotApplied('You changed the metric while the AI was writing, so its draft was not used. Ask again to replace your changes.');
      return;
    }
    own.current = from;
    e.applyAiDraft(keepOwnValues(found.fragment, from));
    if (answer.dropped.length === 0) setAskOpen(false);
  };

  const offerDraft = aiAvailable && e.isNew;
  const saving = e.busy === 'save' || e.busy === 'accept';
  const draftPanel = (
    <MetricDraftPanel datasets={datasetNames(document)} onDraft={(r, d) => void askDraft(r, d)} loading={draft.loading} disabled={saving} error={draft.error ?? notApplied} result={draft.result} />
  );

  const checksRef = useRef<HTMLDivElement | null>(null);
  const check = shownCheck(e);
  const shownChecks = check ? allMetricChecks(check.evidence) : [];

  return (
    <ElementEditorDialog
      editor={e}
      title={metric ? (canWrite ? `Edit ${metric.name}` : metric.name) : 'New metric'}
      subtitle={
        metric ? (
          metricScope(metric)
        ) : (
          <>
            Saved at model level
            {metricValues(e.fragment).name && (
              <>
                {' · '}
                <code>{metricValues(e.fragment).name}</code>
              </>
            )}
          </>
        )
      }
      form={
        <Box sx={{ display: 'flex', flexDirection: 'column', gap: 2.5 }}>
          {offerDraft && (!isPhone || askOpen) && draftPanel}
          <MetricForm editor={e} modelId={modelId} document={document} suggestFor={aiAvailable ? metric : null} />
        </Box>
      }
      side={
        <Box ref={checksRef}>
          <MetricChecks editor={e} />
        </Box>
      }
      sidePlacement="bottom"
      ai={
        offerDraft && isPhone
          ? {
              label: 'Draft with AI',
              active: askOpen && e.tab === 'form',
              loading: draft.loading,
              onClick: () => {
                if (e.tab === 'form') setAskOpen((o) => !o);
                else {
                  setAskOpen(true);
                  void e.switchTab('form');
                }
              },
            }
          : null
      }
      notCheckedHint="Check reads the formula and dry-runs it on the warehouse."
      footerHint={
        // The checks are below the form on a phone: say the outcome where the buttons are, unless something blocks the save
        isPhone && check && !e.busy && !e.missing && !e.stale && !e.reloading && !e.gone ? (
          <Box sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', columnGap: 1 }}>
            <CheckOutcome status={check.status} />
            <Typography variant="body2" color="text.secondary" sx={{ flexGrow: 1 }}>
              {passedChecks(shownChecks)} of {shownChecks.length} checks passed
            </Typography>
            <Button size="small" onClick={() => checksRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' })}>
              See the checks
            </Button>
          </Box>
        ) : undefined
      }
    />
  );
}
