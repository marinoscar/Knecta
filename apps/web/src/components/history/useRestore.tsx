/**
 * Restoring from any page of a history (#1175): it holds the open preview and
 * what the last restore did. The page places `dialog` anywhere and `notice`
 * above its content, and gives `reloadKey` to its view, which then reads
 * again. For either layer.
 */
import RestoreIcon from '@mui/icons-material/SettingsBackupRestore';
import { useCallback, useState, type ReactNode } from 'react';

import type { HistoryLayer, HistorySubject, HistoryVersionDetail, RestoreImpact } from '../../services/changeHistory';
import type { PageAction } from '../../ui';
import type { HistoryPaths } from './historyPaths';
import { RestoredNotice } from './RestoredNotice';
import { RestoreElementDialog, type ElementToRestore } from './RestoreElementDialog';
import { RestoreModelDialog, type VersionToRestore } from './RestoreModelDialog';
import { canUndo } from './restoreText';
import { SUBJECT_NOUN } from './versionSentence';

export interface RestoreOutcome {
  layer: HistoryLayer;
  subjectId: string;
  /** Null for a whole restore. */
  element: Pick<ElementToRestore, 'lineageId' | 'kind' | 'key'> | null;
  /** The new version. */
  version: number;
  /** Whether the version before can be restored. */
  undo: boolean;
  impact: RestoreImpact;
}

export interface RestoreOptions {
  subject: HistorySubject;
  paths: HistoryPaths;
  /** Write permission on the subject. Without it nothing can be opened. */
  canWrite: boolean;
  /** `ontologies:write`. */
  canWriteOntologies: boolean;
  /** After every restore, for what the page shows besides the history. */
  onRestored?: (version: number) => void;
}

export interface Restore {
  canRestore: boolean;
  openElement: (element: ElementToRestore) => void;
  openWhole: (target: VersionToRestore) => void;
  /** "Restore the whole model to version 46": of the version shown, or on the current one of the version before. */
  wholeAction: (version: HistoryVersionDetail) => PageAction;
  /** Changes with every restore. */
  reloadKey: number;
  notice: ReactNode;
  dialog: ReactNode;
}

type Opened = { element: ElementToRestore } | { whole: VersionToRestore };

export function useRestore({ subject, paths, canWrite, canWriteOntologies, onRestored }: RestoreOptions): Restore {
  const { layer, id } = subject;
  const [opened, setOpened] = useState<{ what: Opened; key: number; open: boolean } | null>(null);
  const [last, setLast] = useState<RestoreOutcome | null>(null);
  const [restores, setRestores] = useState(0);
  // Never the notice of another model or ontology
  const outcome = last?.subjectId === id ? last : null;

  const openWith = useCallback((what: Opened) => setOpened((o) => ({ what, key: (o?.key ?? 0) + 1, open: true })), []);
  const openElement = useCallback((element: ElementToRestore) => openWith({ element }), [openWith]);
  const openWhole = useCallback((whole: VersionToRestore) => openWith({ whole }), [openWith]);
  const close = () => setOpened((o) => o && { ...o, open: false });

  const done = (next: Omit<RestoreOutcome, 'layer' | 'subjectId'>) => {
    close();
    setLast({ ...next, layer, subjectId: id });
    setRestores((n) => n + 1);
    onRestored?.(next.version);
  };
  const undo = ({ element, version }: RestoreOutcome) =>
    element ? openElement({ ...element, version: version - 1, seen: version }) : openWhole({ version: version - 1, seen: version });

  const what = opened?.what;
  return {
    canRestore: canWrite,
    openElement,
    openWhole,
    wholeAction: (v) => {
      const target = v.current ? v.previousVersion : v.version;
      return {
        key: 'restore-whole',
        label: `Restore the whole ${SUBJECT_NOUN[layer]} to version ${target}`,
        Icon: RestoreIcon,
        hidden: !canWrite || target === null || !(v.current || v.restorableWhole),
        onClick: () => target !== null && openWhole({ version: target, ...(v.current ? { seen: v.version } : { from: v }) }),
      };
    },
    reloadKey: restores,
    notice: outcome && (
      <RestoredNotice key={outcome.version} outcome={outcome} paths={paths} canWriteOntologies={canWriteOntologies} onUndo={() => undo(outcome)} onClose={() => setLast(null)} />
    ),
    dialog:
      canWrite && opened && what ? (
        'element' in what ? (
          <RestoreElementDialog
            key={opened.key}
            open={opened.open}
            subject={subject}
            element={what.element}
            onClose={close}
            onRestored={(result, preview) => {
              const { lineageId, kind, key } = what.element;
              done({ element: { lineageId, kind, key: result.element?.key ?? key }, version: result.version, undo: canUndo(preview.changes, lineageId), impact: result.impact });
            }}
          />
        ) : (
          <RestoreModelDialog key={opened.key} open={opened.open} subject={subject} target={what.whole} paths={paths} onClose={close} onRestored={(result) => done({ element: null, version: result.version, undo: true, impact: result.impact })} />
        )
      ) : null,
  };
}
