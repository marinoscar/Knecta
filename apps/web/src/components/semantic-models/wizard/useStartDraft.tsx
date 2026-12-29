import { useCallback } from 'react';
import { hasErrorStatus } from '../../../services/errorCodes';
import { deleteModelDraft, draftLimitOf } from '../../../services/semanticModelDrafts';
import { RelativeTime, useConfirm } from '../../../ui';
import { openedDraft, startDraft, type DraftSession } from './draftSession';

/** Makes a draft. A person who has as many as Knecta keeps is asked to delete the oldest first; null when they do not. */
export function useStartDraft(): (body: Parameters<typeof startDraft>[0]) => Promise<DraftSession | null> {
  const confirm = useConfirm();
  return useCallback(
    async (body) => {
      for (;;) {
        try {
          return await startDraft(body);
        } catch (err) {
          const limit = draftLimitOf(err);
          if (!limit) throw err;
          const { oldest, maxDrafts } = limit;
          const ok = await confirm({
            title: `You have ${maxDrafts} drafts`,
            body: (
              <>
                Knecta keeps at most {maxDrafts} for a person. The oldest is {oldest.name ? `“${oldest.name}”` : 'one without a name'}, changed <RelativeTime value={oldest.updatedAt} interactive={false} />. Delete it to go on? This cannot be undone.
              </>
            ),
            confirmLabel: 'Delete the oldest draft',
            destructive: true,
          });
          if (!ok) return null;
          await deleteModelDraft(oldest.id).catch((e: unknown) => {
            if (!hasErrorStatus(e, 404)) throw e;
          });
          openedDraft(oldest.id)?.close();
        }
      }
    },
    [confirm],
  );
}
