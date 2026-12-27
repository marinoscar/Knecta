/**
 * The preview of restoring one element (#1175; docs/specs/CHANGE-HISTORY.md,
 * "Preview of a restore"), and its confirmation. For either layer.
 */
import { Box, Typography } from '@mui/material';
import { useState } from 'react';

import { previewElementRestore, restoreElement, type ElementRestorePreview, type ElementRestored, type HistoryKind, type HistorySubject } from '../../services/changeHistory';
import { DiffView } from './DiffView';
import { RestoreFrame, RestoreHeading, WhatElse, type RestoreFrom } from './RestoreFrame';
import { hasOwnName, otherChangeText, restoredThing } from './restoreText';
import { useRestoreFlow } from './useRestoreFlow';
import { kindNoun, num } from './versionSentence';

export interface ElementToRestore {
  lineageId: string;
  kind: HistoryKind;
  key: string;
  /** The version it comes back from. */
  version: number;
  from?: RestoreFrom;
  /** The current version, as the page knows it. */
  seen?: number;
}

export interface RestoreElementDialogProps {
  open: boolean;
  subject: HistorySubject;
  element: ElementToRestore;
  onClose: () => void;
  onRestored: (result: ElementRestored, preview: ElementRestorePreview) => void;
}

const LISTED = 10;

/** What changes besides the element: the fields of a dataset that comes back, or concepts that name a restored one. */
function OtherChanges({ preview, lineageId }: { preview: ElementRestorePreview; lineageId: string }) {
  const others = preview.changes.filter((c) => c.lineageId !== lineageId);
  const shown = others.slice(0, LISTED);
  const total = preview.changesTotal - (preview.changes.length - others.length);
  if (total <= 0) return null;
  return (
    <Box component="section">
      <RestoreHeading>Changes with it ({num(total)})</RestoreHeading>
      <Box component="ul" sx={{ m: 0, pl: 2.5, typography: 'body2', overflowWrap: 'anywhere' }}>
        {shown.map((c) => {
          const { kind, key, what } = otherChangeText(c);
          return (
            <li key={c.lineageId}>
              <Box component="span" sx={{ textTransform: 'capitalize' }}>{kind}</Box> <strong>{key}</strong> {what}
            </li>
          );
        })}
        {total > shown.length && <li>{num(total - shown.length)} more</li>}
      </Box>
    </Box>
  );
}

/** Mount it with a new `key` for every restore. */
export function RestoreElementDialog({ open, subject, element, onClose, onRestored }: RestoreElementDialogProps) {
  const { lineageId, kind, key, version, from, seen } = element;
  const [reason, setReason] = useState('');
  const flow = useRestoreFlow({
    preview: (v?: number) => previewElementRestore(subject, version, lineageId, v),
    restore: (previewed) => restoreElement(subject, version, lineageId, previewed, reason),
    seen,
    onRestored,
  });
  const title = hasOwnName(kind) ? (
    <>
      Restore {kindNoun(kind)}{' '}
      <Box component="span" sx={subject.layer === 'model' ? { fontFamily: 'monospace' } : undefined}>
        {key}
      </Box>
    </>
  ) : (
    `Restore ${restoredThing(kind)}`
  );

  return (
    <RestoreFrame open={open} title={title} of={{ layer: subject.layer, kind, version }} from={from} flow={flow} reason={reason} onReason={setReason} onClose={onClose}>
      {(preview) => {
        const own = preview.changes.find((c) => c.lineageId === lineageId);
        return (
          <>
            {own && (
              <Box component="section">
                <RestoreHeading>{preview.canRestore ? 'What will change' : 'What would change'}</RestoreHeading>
                {own.change === 'added' && (
                  <Typography variant="body2" sx={{ mb: 1.5 }}>
                    The {kindNoun(kind)} is not there now. It comes back as it was in version {version}.
                  </Typography>
                )}
                {own.previousKey && own.previousKey !== own.key && (
                  <Typography variant="body2" sx={{ mb: 1.5, overflowWrap: 'anywhere' }}>
                    Its name goes from <strong>{own.previousKey}</strong> back to <strong>{own.key}</strong>.
                  </Typography>
                )}
                <DiffView
                  kind={kind}
                  before={own.before}
                  after={own.after}
                  fields={own.change === 'changed' && own.fields.length > 0 ? own.fields : undefined}
                  beforeTitle="now"
                  afterTitle={`as version ${preview.nextVersion}`}
                  layout="single"
                />
                {kind === 'dataset' && own.change === 'changed' && (
                  <Typography variant="body2" color="text.secondary" sx={{ mt: 1.5 }}>
                    Only the dataset itself changes. Its fields stay as they are now.
                  </Typography>
                )}
              </Box>
            )}
            <OtherChanges preview={preview} lineageId={lineageId} />
            {preview.canRestore && <WhatElse impact={preview.impact} of={{ layer: subject.layer, kind, version }} />}
          </>
        );
      }}
    </RestoreFrame>
  );
}
