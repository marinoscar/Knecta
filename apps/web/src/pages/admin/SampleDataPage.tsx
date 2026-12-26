// `/admin/settings/sample-data` (#1007): installs the Adventure Works sample in
// the background, follows it, and removes it again. The card needs
// `system_settings:read`; the buttons need the permissions their routes check.
import DownloadOutlinedIcon from '@mui/icons-material/DownloadOutlined';
import { Box, Button, Stack, Typography } from '@mui/material';
import { useEffect, useRef, useState } from 'react';

import { BudgetRetryButton } from '../../components/ai-usage/BudgetRetryButton';
import { isBudgetStop } from '../../components/ai-usage/budgetText';
import { SampleDataJobCard } from '../../components/sample-data/SampleDataJobCard';
import { SampleDataBlockerNotice, SampleDataInUseNotice } from '../../components/sample-data/SampleDataNotices';
import { SampleDataAbout, SampleDataInstalled } from '../../components/sample-data/SampleDataPanels';
import { errorText, isRemoval, refusalOf, type Refusal } from '../../components/sample-data/sampleDataText';
import { SettingsPage } from '../../components/settings/SettingsPage';
import { settingsCard } from '../../components/settings/registry';
import { useSaveFeedback } from '../../components/settings/useSaveFeedback';
import { ADMIN_SECTIONS, SAMPLE_DATA_PATH } from '../../config/adminSections';
import { usePermissions } from '../../hooks/usePermissions';
import { useSampleData } from '../../hooks/useSampleData';
import { installSampleData, removeSampleData } from '../../services/sampleData';
import type { SampleDataState, SampleDataView } from '../../types/sampleData';
import { CATCHES_UP, CardSkeleton, ConnectionNotice, ErrorBanner, useConfirm } from '../../ui';
import { storeOntologyId } from '../HomePage';
import { ADMIN_BACK } from './AdminSettingsPage';

const REMOVED = [
  'The database, with its data.',
  'The connection.',
  'The semantic model, with every change made to it.',
  'The ontology, with its verified questions and every person’s chats on it.',
];

export default function SampleDataPage() {
  const { hasAllPermissions } = usePermissions();
  const confirm = useConfirm();
  const { view, setView, error, reload, busy, failing, lastSuccessAt } = useSampleData();
  const { succeed, feedback } = useSaveFeedback();
  const [refusal, setRefusal] = useState<Refusal>({});
  /** A request is on its way. */
  const [starting, setStarting] = useState(false);

  const canInstall = hasAllPermissions('system_settings:write', 'connections:write', 'semantic_models:write', 'ontologies:write');
  const canRemove = hasAllPermissions('system_settings:write', 'connections:delete', 'semantic_models:delete', 'ontologies:delete');

  // It ended while this page followed it.
  const before = useRef<SampleDataState>();
  useEffect(() => {
    if (!view) return;
    if (before.current === 'installing' && view.complete) succeed('Sample data installed');
    if (before.current === 'removing' && view.state === 'not_installed') succeed('Sample data removed');
    before.current = view.state;
  }, [view, succeed]);

  const run = async (request: () => Promise<SampleDataView | void>) => {
    setStarting(true);
    setRefusal({});
    try {
      const next = await request();
      if (next) setView(next);
    } catch (err) {
      setRefusal(refusalOf(err));
      // Someone else may have started one, or this one started and its answer got lost.
      await reload();
    } finally {
      setStarting(false);
    }
  };
  const install = () => void run(installSampleData);
  const checkAgain = () => void run(reload);
  const remove = async () => {
    const ok = await confirm({
      title: 'Remove the sample data?',
      body: (
        <>
          This deletes for good:
          <Box component="ul" sx={{ m: 0, mt: 1, pl: 3 }}>
            {REMOVED.map((text) => (
              <li key={text}>{text}</li>
            ))}
          </Box>
        </>
      ),
      confirmLabel: 'Remove',
      destructive: true,
      size: 'sm',
    });
    if (ok) await run(removeSampleData);
  };

  const blocker = view?.blocker ?? refusal.blocker;
  const blockerNotice = view && blocker && (
    <SampleDataBlockerNotice blocker={blocker} databaseName={view.databaseName} checking={starting} onCheckAgain={checkAgain} />
  );
  const failedRemoval = isRemoval(view?.progress ?? null);
  const notice = failing ? <ConnectionNotice>This does not stop what runs. {CATCHES_UP}</ConnectionNotice> : null;

  const failureActions = (
    <>
      {failedRemoval
        ? // It was confirmed when it started.
          canRemove && (
            <Button variant="contained" onClick={() => void run(removeSampleData)} disabled={starting}>
              {starting ? 'Starting…' : 'Try again'}
            </Button>
          )
        : canInstall &&
          !blocker && (
            <BudgetRetryButton budgetStop={isBudgetStop(view?.errorCode)} onClick={install} disabled={starting}>
              {starting ? 'Starting…' : 'Try again'}
            </BudgetRetryButton>
          )}
      {!failedRemoval && canRemove && (
        <Button variant="outlined" color="error" onClick={() => void remove()} disabled={starting}>
          Remove
        </Button>
      )}
    </>
  );

  return (
    <SettingsPage card={settingsCard(ADMIN_SECTIONS, SAMPLE_DATA_PATH)} back={ADMIN_BACK} width="default">
      <ErrorBanner error={error} onRetry={() => void reload()} />
      <ErrorBanner error={refusal.message ?? null} onClose={() => setRefusal({})} />
      {refusal.inUse && <SampleDataInUseNotice inUse={refusal.inUse} onClose={() => setRefusal({})} />}

      {!view ? (
        !error && <CardSkeleton rows={2} />
      ) : (
        <Stack spacing={2}>
          {busy &&
            (view.progress ? (
              <SampleDataJobCard progress={view.progress} notice={notice} lastUpdateAt={lastSuccessAt} />
            ) : (
              <CardSkeleton rows={1} />
            ))}
          {view.state === 'failed' &&
            (view.progress ? (
              <SampleDataJobCard progress={view.progress} actions={failureActions}>
                {!failedRemoval && blockerNotice}
              </SampleDataJobCard>
            ) : (
              <Box>
                <ErrorBanner error={errorText(view.errorCode)} />
                {failureActions}
              </Box>
            ))}
          {view.state === 'ready' && blockerNotice}
          {view.state === 'ready' && (
            <SampleDataInstalled
              view={view}
              canInstall={canInstall}
              starting={starting}
              onFinish={install}
              onAsk={storeOntologyId}
              onRemove={canRemove ? () => void remove() : undefined}
            />
          )}

          <SampleDataAbout view={view}>
            {view.state === 'not_installed' && (
              <Box sx={{ mt: 2 }}>
                {!view.embeddingsAvailable && (
                  <Typography variant="body2" color="text.secondary" sx={{ mb: 2 }}>
                    No OpenAI key is set up (OPENAI_API_KEY). The ontology and the verified questions are left out until there is one; you can add them later.
                  </Typography>
                )}
                {blockerNotice ||
                  (canInstall && (
                    <Button variant="contained" startIcon={<DownloadOutlinedIcon />} onClick={install} disabled={starting} sx={{ minHeight: 44 }}>
                      {starting ? 'Starting…' : 'Install sample data'}
                    </Button>
                  ))}
              </Box>
            )}
          </SampleDataAbout>

          {!canInstall && !canRemove && (
            <Typography variant="body2" color="text.secondary">
              You can view this page, but not install or remove the sample. Ask an administrator who can.
            </Typography>
          )}
        </Stack>
      )}
      {feedback}
    </SettingsPage>
  );
}
