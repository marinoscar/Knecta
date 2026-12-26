// `/admin/settings/answers` (epic #971, ANS.5 #976): what people asked the
// Data Agent on one ontology, and how good the answers were. This page owns the
// ontology, the period and the tab bar; each tab is a component listed in
// `components/answers/tabs.ts`. Needs `data_agent:diagnostics` (the card's gate
// in `ADMIN_SECTIONS`, which is what the API enforces).
//
// Everything chosen lives in the address, so a view can be reloaded and shared.
import QuestionAnswerOutlinedIcon from '@mui/icons-material/QuestionAnswerOutlined';
import VisibilityOffOutlinedIcon from '@mui/icons-material/VisibilityOffOutlined';
import { Box, MenuItem, Tab, Tabs, TextField } from '@mui/material';
import { useEffect, useState } from 'react';

import { ANSWERS_PATH, ANSWERS_SETTINGS_PATH } from '../../components/answers/paths';
import { ANSWERS_TABS } from '../../components/answers/tabs';
import { PERIOD_LABELS, useAnswersAddress } from '../../components/answers/useAnswersAddress';
import { useAnswersSwitch } from '../../components/answers/useAnswersSwitch';
import { settingsCard } from '../../components/settings/registry';
import { SettingsPage } from '../../components/settings/SettingsPage';
import { ADMIN_SECTIONS } from '../../config/adminSections';
import { usePermissions } from '../../hooks/usePermissions';
import { getOntologies } from '../../services/api';
import type { Ontology } from '../../types';
import { EmptyState, ErrorBanner, ListSkeleton } from '../../ui';
import { ADMIN_BACK } from './AdminSettingsPage';

/** Below `md` a field is a touch target: at least 44 px tall. */
const TOUCH_FIELD = { '& .MuiInputBase-root': { minHeight: { xs: 44, md: 0 } } } as const;

export default function AnswersPage() {
  const { params, ontologyId, period, setValues } = useAnswersAddress();
  const { hasPermission } = usePermissions();
  const asked = params.get('tab');
  const allowed = ANSWERS_TABS.filter((t) => !t.permission || hasPermission(t.permission));
  const { state: answersSwitch, usage, reload: reloadSwitches } = useAnswersSwitch(allowed.find((t) => t.key === asked)?.scope !== 'none');
  // Until the switch is read, the tab the address asks for keeps its place.
  const tabs = allowed.filter((t) => !t.needsUsage || usage || (usage === null && t.key === asked));
  const tab = tabs.find((t) => t.key === asked) ?? tabs[0];
  const canOpenSettings = tabs.some((t) => t.key === 'settings');

  const [ontologies, setOntologies] = useState<Ontology[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let cancelled = false;
    setError(null);
    getOntologies({ pageSize: 100, sortBy: 'name', sortOrder: 'asc' })
      .then((res) => {
        // The answers of one that is being deleted go with it.
        if (!cancelled) setOntologies(res.items.filter((o) => o.status !== 'deleting'));
      })
      .catch((err) => {
        if (!cancelled) setError(err instanceof Error && err.message ? err.message : 'Failed to load the ontologies');
      });
    return () => {
      cancelled = true;
    };
  }, [attempt]);
  const selected = ontologies?.find((o) => o.id === ontologyId);

  const dayField = (key: 'from' | 'to', label: string, fieldError?: string | null) => (
    <TextField
      size="small"
      type="date"
      label={label}
      value={period[key] ?? ''}
      onChange={(e) => setValues({ period: 'custom', [key]: e.target.value || null })}
      InputLabelProps={{ shrink: true }}
      error={Boolean(fieldError)}
      helperText={fieldError ?? undefined}
      sx={{ width: { sm: 170 }, ...TOUCH_FIELD }}
    />
  );

  const pickers = (
    <Box sx={{ display: 'grid', gridTemplateColumns: { xs: 'repeat(2, minmax(0, 1fr))', sm: 'none' }, gridAutoFlow: { sm: 'column' }, justifyContent: { sm: 'start' }, alignItems: 'start', gap: 1.5, mt: 2 }}>
      <TextField
        select
        size="small"
        label="Ontology"
        value={selected ? ontologyId : ''}
        onChange={(e) => setValues({ ontology: e.target.value || null })}
        disabled={!ontologies}
        helperText={ontologies && ontologies.length === 0 ? 'No ontology yet' : undefined}
        sx={{ width: { sm: 260 }, ...TOUCH_FIELD }}
      >
        {(ontologies ?? []).map((o) => (
          <MenuItem key={o.id} value={o.id} sx={{ minHeight: 44 }}>
            {o.name}
          </MenuItem>
        ))}
      </TextField>
      <TextField
        select
        size="small"
        label="Period"
        value={period.key}
        // Chosen days start from the period shown.
        onChange={(e) => setValues({ period: e.target.value, from: e.target.value === 'custom' ? (period.from ?? null) : null, to: null })}
        sx={{ width: { sm: 170 }, ...TOUCH_FIELD }}
      >
        {Object.entries(PERIOD_LABELS).map(([key, label]) => (
          <MenuItem key={key} value={key} sx={{ minHeight: 44 }}>
            {label}
          </MenuItem>
        ))}
      </TextField>
      {period.key === 'custom' && dayField('from', 'From')}
      {period.key === 'custom' && dayField('to', 'To', period.error)}
    </Box>
  );

  return (
    <SettingsPage card={settingsCard(ADMIN_SECTIONS, ANSWERS_PATH)} back={ADMIN_BACK} width="wide" meta={tab.scope === 'ontology' && answersSwitch !== 'off' ? pickers : undefined}>
      <Tabs
        value={tab.key}
        onChange={(_, key: string) => setValues({ tab: key === ANSWERS_TABS[0].key ? null : key })}
        // No scroll buttons on a phone: they appear after the selected tab was scrolled to, and cover it.
        variant="scrollable"
        aria-label="Answers sections"
        sx={{ mb: 3, borderBottom: 1, borderColor: 'divider' }}
      >
        {tabs.map((t) => (
          <Tab key={t.key} value={t.key} label={t.label} id={`answers-tab-${t.key}`} aria-controls="answers-tabpanel" />
        ))}
      </Tabs>
      <Box role="tabpanel" id="answers-tabpanel" aria-labelledby={`answers-tab-${tab.key}`}>
        {tab.scope === 'none' ? (
          <tab.Component ontologyId="" ontologyName="" onSwitchesChanged={reloadSwitches} />
        ) : answersSwitch === 'loading' ? (
          <ListSkeleton rows={6} />
        ) : answersSwitch === 'off' ? (
          <EmptyState
            Icon={VisibilityOffOutlinedIcon}
            title="Answers is off"
            body={`${canOpenSettings ? 'Turn on “Answers for administrators” in Settings' : 'Someone who manages the system settings can turn it on'} to read what people asked. Nothing stored was deleted.`}
            action={canOpenSettings ? { key: 'settings', label: 'Open Settings', to: ANSWERS_SETTINGS_PATH } : undefined}
          />
        ) : (
          <>
            <ErrorBanner error={error} onRetry={() => setAttempt((n) => n + 1)} />
            {ontologyId ? (
              // Keyed: a new ontology starts from nothing.
              <tab.Component key={ontologyId} ontologyId={ontologyId} ontologyName={selected?.name ?? 'this ontology'} semanticModelId={selected?.semanticModelId} onSwitchesChanged={reloadSwitches} />
            ) : (
              <EmptyState Icon={QuestionAnswerOutlinedIcon} title="Choose an ontology" body="What people asked about it is listed here, with how each answer went." />
            )}
          </>
        )}
      </Box>
    </SettingsPage>
  );
}
