/**
 * The preview of taking a whole semantic model, or a whole business layer,
 * back to an earlier version (#1175; docs/specs/CHANGE-HISTORY.md, "Restore of
 * the whole model"), and its confirmation.
 */
import { Box, Button, Link, Table, TableBody, TableCell, TableHead, TableRow, Typography } from '@mui/material';
import { useState } from 'react';
import { Link as RouterLink } from 'react-router-dom';

import { BUSINESS_KINDS, MODEL_KINDS, previewWholeRestore, restoreWhole, type HistoryKind, type HistoryLayer, type HistorySubject, type HistoryVersion, type WholeRestorePreview, type WholeRestored } from '../../services/changeHistory';
import { RelativeTime, useBreakpoint } from '../../ui';
import type { HistoryPaths } from './historyPaths';
import { capitalised } from './elementText';
import { RestoreFrame, RestoreHeading, WhatElse, type RestoreFrom } from './RestoreFrame';
import { useRestoreFlow } from './useRestoreFlow';
import { WhatChanged } from './VersionParts';
import { SUBJECT_NOUN, actorName, elementsText, kindNoun, num } from './versionSentence';

export interface VersionToRestore {
  version: number;
  from?: RestoreFrom;
  /** The current version, as the page knows it. */
  seen?: number;
}

export interface RestoreModelDialogProps {
  open: boolean;
  subject: HistorySubject;
  target: VersionToRestore;
  paths: HistoryPaths;
  onClose: () => void;
  onRestored: (result: WholeRestored) => void;
}

const FIRST = 5;

function Undone({ undone, total, will, layer, paths }: { undone: readonly HistoryVersion[]; total: number; will: 'will' | 'would'; layer: HistoryLayer; paths: HistoryPaths }) {
  const { isPhone } = useBreakpoint();
  const [all, setAll] = useState(false);
  const shown = all ? undone : undone.slice(0, FIRST);
  const older = total - undone.length;
  const link = (v: HistoryVersion) => (
    <Link component={RouterLink} to={paths.version(v.version)} target="_blank" rel="noopener" aria-label={`Version ${v.version}, opens in a new tab`} sx={{ fontWeight: 700, display: 'inline-flex', alignItems: 'center', minHeight: { xs: 44, sm: 24 } }}>
      v{v.version}
    </Link>
  );
  return (
    <Box component="section">
      <RestoreHeading>
        Changes that {will} be undone: {num(total)} {total === 1 ? 'version' : 'versions'}
      </RestoreHeading>
      {isPhone ? (
        <Box component="ul" aria-label="Changes that will be undone" sx={{ listStyle: 'none', m: 0, p: 0 }}>
          {shown.map((v) => (
            <Box component="li" key={v.version} sx={{ py: 1, borderTop: 1, borderColor: 'divider', '&:first-of-type': { borderTop: 0 } }}>
              {link(v)}
              <WhatChanged version={v} layer={layer} />
              <Typography variant="body2" color="text.secondary" component="div">
                {actorName(v)} · <RelativeTime value={v.createdAt} /> · {elementsText(v)}
              </Typography>
            </Box>
          ))}
        </Box>
      ) : (
        <Table size="small" aria-label="Changes that will be undone">
          <TableHead>
            <TableRow>
              {['Version', 'What changed', 'Who', 'When', 'Elements'].map((h) => (
                <TableCell key={h}>{h}</TableCell>
              ))}
            </TableRow>
          </TableHead>
          <TableBody>
            {shown.map((v) => (
              <TableRow key={v.version}>
                <TableCell>{link(v)}</TableCell>
                <TableCell>
                  <WhatChanged version={v} layer={layer} />
                </TableCell>
                <TableCell>{actorName(v)}</TableCell>
                <TableCell>
                  <RelativeTime value={v.createdAt} />
                </TableCell>
                <TableCell>{elementsText(v)}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}
      {undone.length > FIRST && (
        <Button size="small" onClick={() => setAll((v) => !v)} aria-expanded={all} sx={{ mt: 0.5, minHeight: 44 }}>
          {all ? 'Show fewer versions' : `Show ${num(undone.length - FIRST)} more ${undone.length - FIRST === 1 ? 'version' : 'versions'}`}
        </Button>
      )}
      {older > 0 && (
        <Typography variant="body2" color="text.secondary" sx={{ mt: 0.5 }}>
          And {num(older)} older {older === 1 ? 'version' : 'versions'}, listed in the history.
        </Typography>
      )}
    </Box>
  );
}

function Counts({ counts, layer }: { counts: WholeRestorePreview['counts']; layer: HistoryLayer }) {
  const kinds = ((layer === 'model' ? MODEL_KINDS : BUSINESS_KINDS) as readonly HistoryKind[]).filter((k) => {
    const c = counts[k];
    return c && c.removed + c.changedBack + c.addedBack > 0;
  });
  if (kinds.length === 0) return null;
  const cell = { px: { xs: 1, sm: 2 } };
  return (
    <Box component="section">
      <RestoreHeading>What the {SUBJECT_NOUN[layer]} gains and loses</RestoreHeading>
      <Table size="small" aria-label={`What the ${SUBJECT_NOUN[layer]} gains and loses`}>
        <TableHead>
          <TableRow>
            <TableCell sx={cell}>Kind</TableCell>
            {['Removed', 'Changed back', 'Added back'].map((h) => (
              <TableCell key={h} align="right" sx={cell}>
                {h}
              </TableCell>
            ))}
          </TableRow>
        </TableHead>
        <TableBody>
          {kinds.map((k) => (
            <TableRow key={k}>
              <TableCell component="th" scope="row" sx={cell}>
                {capitalised(kindNoun(k, 2))}
              </TableCell>
              {[counts[k]!.removed, counts[k]!.changedBack, counts[k]!.addedBack].map((n, i) => (
                <TableCell key={i} align="right" sx={cell}>
                  {num(n)}
                </TableCell>
              ))}
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </Box>
  );
}

/** Mount it with a new `key` for every restore. */
export function RestoreModelDialog({ open, subject, target, paths, onClose, onRestored }: RestoreModelDialogProps) {
  const { layer } = subject;
  const { version, from, seen } = target;
  const [reason, setReason] = useState('');
  const flow = useRestoreFlow({
    preview: (v?: number) => previewWholeRestore(subject, version, v),
    restore: (previewed) => restoreWhole(subject, version, previewed, reason),
    seen,
    onRestored,
  });
  const noun = SUBJECT_NOUN[layer];
  /** The first change after the older version: the one whose elements are most often wanted back. */
  const firstUndone = ({ undone }: WholeRestorePreview) => undone[undone.length - 1]?.version;

  return (
    <RestoreFrame
      open={open}
      title={`Restore the whole ${noun} to version ${version}`}
      of={{ layer, kind: null, version }}
      from={from}
      flow={flow}
      reason={reason}
      onReason={setReason}
      onClose={onClose}
      color="warning"
      other={(preview, sx) => {
        const first = firstUndone(preview);
        return (
          first !== undefined && (
            <Button variant="outlined" component={RouterLink} to={paths.version(first)} onClick={onClose} disabled={flow.saving} sx={sx}>
              Open version {first}
            </Button>
          )
        );
      }}
    >
      {(preview) => (
        <>
          {preview.undoneTotal > 0 && <Undone undone={preview.undone} total={preview.undoneTotal} will={preview.canRestore ? 'will' : 'would'} layer={layer} paths={paths} />}
          <Counts counts={preview.counts} layer={layer} />
          {layer === 'model' && preview.canRestore && (
            <Typography variant="body2" color="text.secondary">
              The name and description of the model, its connections and its generation context stay as they are now.
            </Typography>
          )}
          {preview.canRestore && <WhatElse impact={preview.impact} of={{ layer, kind: null, version }} />}
          {firstUndone(preview) !== undefined && (
            <Typography variant="body2">
              To keep some of these changes, restore single elements instead: open version {firstUndone(preview)} and choose what to bring back.
            </Typography>
          )}
        </>
      )}
    </RestoreFrame>
  );
}
