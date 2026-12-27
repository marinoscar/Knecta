/**
 * One recorded version (#1174; docs/specs/CHANGE-HISTORY.md, "One version"):
 * who changed what and when, and every element before and after. For either
 * layer: the page passes the addresses. Restoring comes in through `actions`
 * and `renderElementAction` (`useRestore`).
 */
import BookmarkAddIcon from '@mui/icons-material/BookmarkAddOutlined';
import BookmarkRemoveIcon from '@mui/icons-material/BookmarkRemoveOutlined';
import CompareArrowsIcon from '@mui/icons-material/CompareArrows';
import EditIcon from '@mui/icons-material/EditOutlined';
import { Alert, Box, Snackbar, Typography } from '@mui/material';
import { useCallback, useState, type ReactNode } from 'react';

import { getHistoryVersion, unpinHistoryVersion, type HistoryElement, type HistorySubject, type HistoryVersionDetail } from '../../services/changeHistory';
import { CardSkeleton, DateTime, EmptyState, PageHeader, formatUtc, useConfirm, type PageAction } from '../../ui';
import { ElementChanges } from './ElementChanges';
import { HistoryProblem } from './HistoryProblem';
import type { HistoryPaths } from './historyPaths';
import { PinVersionDialog } from './PinVersionDialog';
import type { ElementPlace, SetElementPlace } from './useElementPlace';
import { useHistoryRead } from './useHistoryRead';
import { VersionChips } from './VersionChips';
import { WhatChanged } from './VersionParts';
import { SUBJECT_NOUN, actorName, elementsText } from './versionSentence';

export interface VersionViewProps {
  subject: HistorySubject;
  /** The name of the model or ontology, once it is known. */
  subjectName?: string;
  version: number;
  paths: HistoryPaths;
  place: ElementPlace;
  onPlace: SetElementPlace;
  /** Write permission on the subject: pin and unpin. */
  canWrite: boolean;
  /** More header actions of this version. */
  actions?: (version: HistoryVersionDetail) => PageAction[];
  /** More actions of the open element. */
  renderElementAction?: (element: HistoryElement, version: HistoryVersionDetail) => ReactNode;
  /** Another one reads the version again. */
  reloadKey?: number;
}

function Subtitle({ data, name }: { data: HistoryVersionDetail; name?: string }) {
  const by = data.actor || data.action !== 'baseline' ? `${actorName(data)} · ` : '';
  return (
    <>
      {name && `${name} · `}
      {by}
      <DateTime value={data.createdAt} /> ({formatUtc(data.createdAt)})
    </>
  );
}

/** Why the list is empty, or how it was made. */
function VersionNotice({ data, noun }: { data: HistoryVersionDetail; noun: string }) {
  if (data.detailOmitted) {
    return (
      <Alert severity="info" sx={{ mb: 2 }}>
        This version changed more elements than Knecta lists one by one. The list below comes from comparing the stored copies. The history of a single element does not show this version.
      </Alert>
    );
  }
  if (data.total > 0) return null;
  if (data.action === 'baseline') {
    return <EmptyState title="Nothing to compare with" body={`This is the ${noun} as it was when Knecta began to record its changes.`} />;
  }
  return <EmptyState title="No element changed in this version" />;
}

export function VersionView({ subject, subjectName, version, paths, place, onPlace, canWrite, actions, renderElementAction, reloadKey }: VersionViewProps) {
  const { layer, id } = subject;
  const { page } = place;
  const read = useCallback(() => getHistoryVersion({ layer, id }, version, { page }), [layer, id, version, page]);
  const { data, loading, error, reload, patch } = useHistoryRead(`${layer} ${id} ${version}`, read, reloadKey);
  const [pinning, setPinning] = useState(false);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{ text: string; severity: 'success' | 'error' } | null>(null);
  const confirm = useConfirm();

  const back = { to: paths.list, label: 'History' };
  const noun = SUBJECT_NOUN[layer];

  const unpin = async () => {
    const sure = await confirm({
      title: `Unpin version ${version}?`,
      body: 'Its name is removed. The version stays until it is old enough to be deleted like any other.',
      confirmLabel: 'Unpin',
    });
    if (!sure) return;
    setBusy(true);
    try {
      await unpinHistoryVersion(subject, version);
      patch((v) => ({ ...v, pin: null }));
      setNotice({ text: `Version ${version} is not pinned any more`, severity: 'success' });
    } catch (err) {
      setNotice({ text: err instanceof Error && err.message ? err.message : 'The version was not unpinned', severity: 'error' });
    } finally {
      setBusy(false);
    }
  };

  const own: PageAction[] = data
    ? [
        { key: 'compare', label: 'Compare with current', Icon: CompareArrowsIcon, to: paths.compare(version), hidden: data.current },
        ...(data.pin
          ? [
              { key: 'rename', label: 'Rename the pin', Icon: EditIcon, onClick: () => setPinning(true), hidden: !canWrite, disabled: busy },
              { key: 'unpin', label: 'Unpin', Icon: BookmarkRemoveIcon, onClick: () => void unpin(), hidden: !canWrite, disabled: busy },
            ]
          : [{ key: 'pin', label: 'Pin this version', Icon: BookmarkAddIcon, onClick: () => setPinning(true), hidden: !canWrite, disabled: busy }]),
        ...(actions?.(data) ?? []),
      ]
    : [];

  return (
    <>
      <PageHeader title={`Version ${version}`} back={back} subtitle={data ? <Subtitle data={data} name={subjectName} /> : subjectName} actions={own}>
        {data && (
          <Box sx={{ display: 'flex', flexDirection: 'column', gap: 1 }}>
            <WhatChanged version={data} layer={layer} />
            <Box sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 1 }}>
              <VersionChips version={data} />
              {data.total > 0 && (
                <Typography variant="body2" color="text.secondary">
                  {elementsText(data)}
                </Typography>
              )}
            </Box>
            {data.pin && (
              <Typography variant="body2" color="text.secondary" component="div">
                Pinned by {data.pin.by ? data.pin.by.displayName || 'Unnamed person' : 'Deleted user'}, <DateTime value={data.pin.at} />
              </Typography>
            )}
          </Box>
        )}
      </PageHeader>

      {error !== null && <HistoryProblem error={error} listPath={paths.list} onRetry={reload} />}
      {!data && loading && <CardSkeleton rows={6} />}
      {data && (
        <>
          <VersionNotice data={data} noun={noun} />
          <ElementChanges
            layer={layer}
            data={data}
            loading={loading}
            place={place}
            onPlace={onPlace}
            title="Changed in this version"
            beforeTitle={data.previousVersion === null ? 'before' : `version ${data.previousVersion}`}
            afterTitle={`version ${version}`}
            paths={paths}
            renderElementAction={renderElementAction && ((element) => renderElementAction(element, data))}
          />
          <PinVersionDialog
            open={pinning}
            subject={subject}
            version={version}
            current={data.pin?.name}
            onClose={() => setPinning(false)}
            onPinned={(pin) => {
              setPinning(false);
              patch((v) => ({ ...v, pin }));
              setNotice({ text: `Version ${version} is pinned`, severity: 'success' });
            }}
          />
        </>
      )}
      <Snackbar open={notice !== null} autoHideDuration={6000} onClose={(_e, reason) => reason !== 'clickaway' && setNotice(null)} anchorOrigin={{ vertical: 'bottom', horizontal: 'center' }}>
        {notice ? (
          <Alert severity={notice.severity} onClose={() => setNotice(null)} variant="filled">
            {notice.text}
          </Alert>
        ) : undefined}
      </Snackbar>
    </>
  );
}
