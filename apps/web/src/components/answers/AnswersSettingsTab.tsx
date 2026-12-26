// The Settings tab (ANS.9, #980): Answers and feedback on or off, how long the
// history goes back, and the download of all of it; and question usage (QU.8,
// #1059): on or off, how long it is kept, and its rebuild. It reads and writes
// the system settings (`dataAgent.diagnostics`, `.feedback` and `.usage`), not
// the Answers routes, so it works while Answers is off. Defaults follow
// apps/api/src/common/schemas/settings.schema.ts, which also checks them on save.
import FileDownloadOutlinedIcon from '@mui/icons-material/FileDownloadOutlined';
import { Alert, Box, Button, Chip, Paper, Stack, Switch, TextField, ToggleButton, ToggleButtonGroup, Typography } from '@mui/material';
import { useId, useState, type ReactNode } from 'react';

import { usePermissions } from '../../hooks/usePermissions';
import { useSystemSettings } from '../../hooks/useSystemSettings';
import { ANSWERS_EXPORT_MAX, exportAllAnswers } from '../../services/answers';
import type { SystemSettings } from '../../types';
import type { AnswersExportFormat } from '../../types/answers';
import { CardSkeleton, ErrorBanner, useConfirm, DateTime } from '../../ui';
import { retentionDaysError, usageDaysError } from '../admin/retentionDays';
import { useDiagnosticsDownload } from '../diagnostics/useDiagnosticsDownload';
import { useSaveFeedback } from '../settings/useSaveFeedback';
import { truncationText } from './format';
import { RebuildUsage } from './RebuildUsage';
import type { AnswersTabProps } from './tabs';

const DEFAULTS = { answers: true, feedback: true, days: 90, usage: true, usageDays: 0 };

const HISTORY_CHOICES = [
  { days: 30, label: '30 days' },
  { days: 90, label: '90 days' },
  { days: 180, label: '180 days' },
  { days: 365, label: '1 year' },
  { days: 0, label: 'Keep everything' },
] as const;
const OTHER = 'other';

/** What the field starts from when "Always" is stored. */
const USAGE_DAYS_SUGGESTED = 365;

const TEXT_WIDTH = '72ch';
/** A row of choices that wraps on a phone. */
const CHOICES_SX = { display: 'flex', flexWrap: 'wrap', gap: 1, mt: 2, '& .MuiToggleButtonGroup-grouped': { m: 0, border: 1, borderColor: 'divider', borderRadius: 1, '&.Mui-selected': { borderColor: 'primary.main' } } } as const;
const CHOICE_SX = { minHeight: 44, px: 2, textTransform: 'none' } as const;
const BUTTON_SX = { minHeight: 44, width: { xs: '100%', sm: 'auto' } } as const;

/** Whether `next` days keep less than `current` days do; 0 keeps everything. */
export function shortensHistory(current: number, next: number): boolean {
  const kept = (days: number) => (days === 0 ? Infinity : days);
  return kept(next) < kept(current);
}

/** What the person changed and has not saved. */
interface Draft {
  answers?: boolean;
  feedback?: boolean;
  /** As typed, for the "Other" field. */
  days?: string;
  other?: boolean;
  usage?: boolean;
  /** Usage is kept always, or for `usageDays`, as typed. */
  usageAlways?: boolean;
  usageDays?: string;
}

function Card({ titleId, title, children }: { titleId?: string; title: string; children: ReactNode }) {
  const ownId = useId();
  const id = titleId ?? ownId;
  return (
    <Paper component="section" variant="outlined" aria-labelledby={id} sx={{ p: { xs: 2, sm: 3 }, minWidth: 0 }}>
      <Typography id={id} variant="h6" component="h2" gutterBottom>
        {title}
      </Typography>
      {children}
    </Paper>
  );
}

function Facts({ items }: { items: string[] }) {
  return (
    <Box component="ul" sx={{ m: 0, mt: 2, pl: 2.5, color: 'text.secondary', '& li + li': { mt: 0.75 } }}>
      {items.map((text) => (
        <Typography key={text} component="li" variant="body2">
          {text}
        </Typography>
      ))}
    </Box>
  );
}

interface SwitchCardProps {
  title: string;
  body: string;
  /** The saved value, and what it means. */
  stored: boolean;
  states: { on: string; off: string };
  checked: boolean;
  onChange: (checked: boolean) => void;
  disabled: boolean;
}

function SwitchCard({ title, body, stored, states, checked, onChange, disabled }: SwitchCardProps) {
  const id = useId();
  return (
    <Paper component="section" variant="outlined" aria-labelledby={`${id}-title`} sx={{ p: { xs: 2, sm: 3 }, display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: 2 }}>
      <Box sx={{ minWidth: 0 }}>
        <Typography id={`${id}-title`} variant="h6" component="h2" gutterBottom>
          {title}
        </Typography>
        <Typography id={`${id}-body`} variant="body2" color="text.secondary" sx={{ maxWidth: TEXT_WIDTH }}>
          {body}
        </Typography>
        <Stack direction="row" sx={{ alignItems: 'center', gap: 1, mt: 1.5 }}>
          <Chip size="small" variant="outlined" color={stored ? 'success' : 'default'} label={stored ? 'On' : 'Off'} />
          <Typography variant="body2" color="text.secondary">
            {stored ? states.on : states.off}
            {checked !== stored && ` Save to turn it ${checked ? 'on' : 'off'}.`}
          </Typography>
        </Stack>
      </Box>
      <Switch
        checked={checked}
        onChange={(e) => onChange(e.target.checked)}
        disabled={disabled}
        inputProps={{ role: 'switch', 'aria-labelledby': `${id}-title`, 'aria-describedby': `${id}-body` }}
        sx={{ flexShrink: 0 }}
      />
    </Paper>
  );
}

function DownloadCard({ available }: { available: boolean }) {
  const { run, busy, feedback } = useDiagnosticsDownload();
  const [note, setNote] = useState<string | null>(null);
  const download = async (format: AnswersExportFormat) => {
    setNote(null);
    const file = await run(() => exportAllAnswers(format), 'Answers');
    if (!file) return;
    const { count } = file;
    setNote(truncationText(file, ANSWERS_EXPORT_MAX) ?? (count === null ? null : `The file holds ${count.toLocaleString()} ${count === 1 ? 'answer' : 'answers'}.`));
  };
  return (
    <Card title="Download the data">
      <Typography variant="body2" color="text.secondary" sx={{ maxWidth: TEXT_WIDTH }}>
        Everything in the history, for every ontology, as a spreadsheet: one row per answer with the question, who asked, outcome, rating,
        model, tokens and duration.
      </Typography>
      <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1.5} sx={{ mt: 2 }}>
        {(
          [
            ['xlsx', 'Excel (.xlsx)'],
            ['csv', 'CSV'],
          ] as const
        ).map(([format, label]) => (
          <Button
            key={format}
            variant="outlined"
            startIcon={<FileDownloadOutlinedIcon />}
            aria-label={`Download ${label}`}
            disabled={!available || busy}
            onClick={() => void download(format)}
            sx={BUTTON_SX}
          >
            {label}
          </Button>
        ))}
      </Stack>
      {!available && (
        <Typography variant="body2" sx={{ mt: 1.5 }}>
          Answers for administrators is off. Turn it on and save to download.
        </Typography>
      )}
      {note && (
        <Alert severity="info" onClose={() => setNote(null)} sx={{ mt: 2 }}>
          {note}
        </Alert>
      )}
      <Facts
        items={[
          `A file holds at most the newest ${ANSWERS_EXPORT_MAX.toLocaleString()} answers.`,
          'Download before you shorten the history: older answers cannot be downloaded afterwards.',
          'The file holds question text. Each download is recorded in the audit log.',
        ]}
      />
      {feedback}
    </Card>
  );
}

export function AnswersSettingsTab({ onSwitchesChanged }: Pick<AnswersTabProps, 'onSwitchesChanged'>) {
  const { hasPermission } = usePermissions();
  const canWrite = hasPermission('system_settings:write');
  const { settings, error, isSaving, updateSettings, refresh } = useSystemSettings();
  const { succeed, fail, feedback } = useSaveFeedback();
  const confirm = useConfirm();
  const [draft, setDraft] = useState<Draft>({});
  const historyId = useId();
  const usageId = useId();

  // Not while it loads: a save refused as stale (409) reads the settings again, and keeps the edits.
  if (!settings) return error ? <ErrorBanner error={error} onRetry={() => void refresh()} /> : <CardSkeleton rows={4} />;

  const stored = {
    answers: settings.dataAgent?.diagnostics?.enabled ?? DEFAULTS.answers,
    feedback: settings.dataAgent?.feedback?.enabled ?? DEFAULTS.feedback,
    days: settings.dataAgent?.diagnostics?.retentionDays ?? DEFAULTS.days,
    usage: settings.dataAgent?.usage?.enabled ?? DEFAULTS.usage,
    usageDays: settings.dataAgent?.usage?.retentionDays ?? DEFAULTS.usageDays,
  };
  const answers = draft.answers ?? stored.answers;
  const feedbackOn = draft.feedback ?? stored.feedback;
  const daysText = draft.days ?? String(stored.days);
  const daysError = retentionDaysError(daysText);
  const days = Number(daysText);
  const preset = HISTORY_CHOICES.some((c) => String(c.days) === daysText);
  const choice = draft.other || !preset ? OTHER : daysText;
  const usageOn = draft.usage ?? stored.usage;
  const usageAlways = draft.usageAlways ?? stored.usageDays === 0;
  const usageDaysText = draft.usageDays ?? String(stored.usageDays || USAGE_DAYS_SUGGESTED);
  const usageError = usageAlways ? null : usageDaysError(usageDaysText);
  const usageDays = usageAlways ? 0 : Number(usageDaysText);

  const diagnostics = {
    ...(answers !== stored.answers ? { enabled: answers } : {}),
    ...(days !== stored.days ? { retentionDays: days } : {}),
  };
  const diagnosticsChanged = Object.keys(diagnostics).length > 0;
  const feedbackChanged = feedbackOn !== stored.feedback;
  const usage = {
    ...(usageOn !== stored.usage ? { enabled: usageOn } : {}),
    ...(usageDays !== stored.usageDays ? { retentionDays: usageDays } : {}),
  };
  const usageChanged = Object.keys(usage).length > 0;
  const hasChanges = diagnosticsChanged || feedbackChanged || usageChanged;
  const disabled = !canWrite || isSaving;

  const change = (value: Draft) => setDraft((prev) => ({ ...prev, ...value }));

  const save = async () => {
    if (shortensHistory(stored.days, days)) {
      const agreed = await confirm({
        title: `Shorten the history to ${days} days?`,
        body: `The detailed technical record of answers older than ${days} days is deleted for good at the next nightly run. Those answers also leave this page, Insights and the downloads. An answer a reviewer marked “keep” stays.`,
        confirmLabel: 'Shorten the history',
        destructive: true,
      });
      if (!agreed) return;
    }
    if (shortensHistory(stored.usageDays, usageDays)) {
      const agreed = await confirm({
        title: `Keep usage for ${usageDays} days only?`,
        body: `Usage records of answers older than ${usageDays} days are deleted for good at the next nightly run. No answer, chat or rating is deleted.`,
        confirmLabel: 'Shorten the usage',
        destructive: true,
      });
      if (!agreed) return;
    }
    // Only what changed: the API merges it key by key over the stored Data Agent settings.
    const dataAgent = { ...(diagnosticsChanged ? { diagnostics } : {}), ...(feedbackChanged ? { feedback: { enabled: feedbackOn } } : {}), ...(usageChanged ? { usage } : {}) };
    try {
      await updateSettings({ dataAgent } as Partial<SystemSettings>);
      setDraft({});
      succeed('Settings saved');
      onSwitchesChanged?.();
    } catch (err) {
      fail(err, 'Failed to save');
    }
  };

  return (
    <Stack spacing={2} sx={{ maxWidth: 840 }}>
      {(!canWrite || settings.updatedBy) && (
        <Box>
          {!canWrite && (
            <Typography variant="body2" color="text.secondary">
              Read-only: you can view these settings but not change them.
            </Typography>
          )}
          {settings.updatedBy && (
            <Typography variant="body2" color="text.secondary" sx={{ overflowWrap: 'anywhere' }}>
              Last updated by {settings.updatedBy.email} on <DateTime value={settings.updatedAt} />
            </Typography>
          )}
        </Box>
      )}

      <SwitchCard
        title="Answers for administrators"
        body="Lets administrators read what people asked and how Knecta answered, see Insights and download the data. Off also turns off the diagnostics download in chats. Nothing stored is deleted."
        stored={stored.answers}
        states={{ on: 'Administrators can open every answer on an ontology.', off: 'Administrators cannot read or download answers.' }}
        checked={answers}
        onChange={(value) => change({ answers: value })}
        disabled={disabled}
      />
      <SwitchCard
        title="Feedback in chats"
        body="Shows “Helpful”, “Not right” and “Request review” under each answer. Off hides the buttons. Ratings already given are kept."
        stored={stored.feedback}
        states={{ on: 'People can rate answers and ask for a review.', off: 'People cannot rate answers.' }}
        checked={feedbackOn}
        onChange={(value) => change({ feedback: value })}
        disabled={disabled}
      />
      <SwitchCard
        title="Record question usage"
        body="Records which metrics, fields and datasets each answer used, for the Questions tab. It changes no answer and stores no question, query or value."
        stored={stored.usage}
        states={{
          on: `New answers are recorded. The Questions tab is ${stored.answers ? 'shown' : 'hidden while Answers for administrators is off'}.`,
          off: 'New answers are not recorded and the Questions tab is hidden. What was recorded is kept. A later rebuild also records answers given while this is off.',
        }}
        checked={usageOn}
        onChange={(value) => change({ usage: value })}
        disabled={disabled}
      />

      <Card title="History" titleId={historyId}>
        <Typography variant="body2" color="text.secondary">
          How far back this page, Insights and the downloads go.
        </Typography>
        <ToggleButtonGroup
          exclusive
          value={choice}
          disabled={disabled}
          aria-labelledby={historyId}
          onChange={(_, value: string | null) => {
            if (value === OTHER) change({ other: true });
            else if (value !== null) change({ other: false, days: value });
          }}
          sx={CHOICES_SX}
        >
          {[...HISTORY_CHOICES.map((c) => ({ value: String(c.days), label: c.label })), { value: OTHER, label: 'Other' }].map((c) => (
            <ToggleButton key={c.value} value={c.value} sx={CHOICE_SX}>
              {c.label}
            </ToggleButton>
          ))}
        </ToggleButtonGroup>
        {choice === OTHER && (
          <TextField
            label="Days of history"
            type="number"
            value={daysText}
            onChange={(e) => change({ other: true, days: e.target.value })}
            disabled={disabled}
            error={daysError !== null}
            helperText={daysError ?? '0 keeps everything. Otherwise 7 to 3650.'}
            inputProps={{ min: 0, max: 3650, step: 1 }}
            sx={{ mt: 2, width: { xs: '100%', sm: 300 } }}
          />
        )}
        <Facts
          items={[
            'Older answers leave this page, Insights and the downloads.',
            'Their detailed technical record is deleted for good.',
            'People keep their own chats and ratings.',
            'An answer a reviewer marked “keep” is not removed.',
          ]}
        />
      </Card>

      <Card title="Keep usage for" titleId={usageId}>
        <Typography variant="body2" color="text.secondary" sx={{ maxWidth: TEXT_WIDTH }}>
          How far back the Questions tab goes. It has its own length, because usage records hold no question text.
        </Typography>
        <ToggleButtonGroup
          exclusive
          value={usageAlways ? 'always' : 'days'}
          disabled={disabled}
          aria-labelledby={usageId}
          onChange={(_, value: string | null) => value !== null && change({ usageAlways: value === 'always' })}
          sx={CHOICES_SX}
        >
          <ToggleButton value="always" sx={CHOICE_SX}>
            Always
          </ToggleButton>
          <ToggleButton value="days" sx={CHOICE_SX}>
            A number of days
          </ToggleButton>
        </ToggleButtonGroup>
        {!usageAlways && (
          <TextField
            label="Days usage is kept"
            type="number"
            value={usageDaysText}
            onChange={(e) => change({ usageDays: e.target.value })}
            disabled={disabled}
            error={usageError !== null}
            helperText={usageError ?? 'From 30 to 3650'}
            inputProps={{ min: 30, max: 3650, step: 1 }}
            sx={{ mt: 2, width: { xs: '100%', sm: 300 } }}
          />
        )}
        <Facts items={['Older usage records are deleted for good, once a day.', 'Deleting usage records removes no answer, chat or rating.']} />
      </Card>

      {hasPermission('data_agent:diagnostics') && (
        <Card title="Rebuild usage">
          <RebuildUsage off={stored.usage && stored.answers ? null : `${stored.usage ? 'Answers for administrators' : 'Record question usage'} is off. Turn it on and save to rebuild.`} />
        </Card>
      )}

      {hasPermission('data_agent:diagnostics') && <DownloadCard available={stored.answers} />}

      <Card title="Always recorded">
        <Typography variant="body2" color="text.secondary" sx={{ maxWidth: TEXT_WIDTH }}>
          Each answer stores its duration, tokens, model and outcome as part of the chat. These switches do not change that.
        </Typography>
      </Card>

      {canWrite && (
        <Stack direction={{ xs: 'column', sm: 'row' }} sx={{ alignItems: { sm: 'center' }, gap: 1.5 }}>
          <Button variant="contained" onClick={() => void save()} disabled={disabled || !hasChanges || daysError !== null || usageError !== null} sx={BUTTON_SX}>
            {isSaving ? 'Saving...' : 'Save changes'}
          </Button>
          <Button variant="outlined" color="inherit" onClick={() => setDraft({})} disabled={disabled || Object.keys(draft).length === 0} sx={BUTTON_SX}>
            Discard
          </Button>
          <Typography variant="body2" color="text.secondary">
            Changes are recorded in the audit log.
          </Typography>
        </Stack>
      )}
      {feedback}
    </Stack>
  );
}
