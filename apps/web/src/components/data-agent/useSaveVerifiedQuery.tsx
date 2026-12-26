// "Save as verified query" of one answer: the dialog, the request and the
// confirmation. One path for the chat (DA2.15) and the answer page (ANS.6, #977).
import { useState, type ReactNode } from 'react';
import { Alert, Snackbar } from '@mui/material';
import { createVerifiedQuery } from '../../services/api';
import type { VerifiedQuery } from '../../types';
import { VerifiedQueryDialog } from '../ontologies/VerifiedQueryDialog';

export interface SaveVerifiedQueryTarget {
  messageId: string;
  question: string;
  sql: string;
}

export interface UseSaveVerifiedQueryOptions {
  /** Undefined while no chat is open: there is nothing to save then. */
  ontologyId: string | undefined;
  /** The model of the ontology: gives the connections their names. */
  semanticModelId?: string | null;
  /** What to look at before saving, from the pair as it is edited. */
  warningsFor?: (pair: { question: string; sql: string }) => string[];
  onSaved?: (saved: VerifiedQuery) => void;
}

export function useSaveVerifiedQuery({ ontologyId, semanticModelId, warningsFor, onSaved }: UseSaveVerifiedQueryOptions): {
  /** Opens the dialog, prefilled with the answer's question and SQL. */
  open: (target: SaveVerifiedQueryTarget) => void;
  /** The dialog and the confirmation; render once. */
  element: ReactNode;
} {
  const [target, setTarget] = useState<SaveVerifiedQueryTarget | null>(null);
  const [notice, setNotice] = useState(false);

  const element = (
    <>
      {ontologyId && (
        <VerifiedQueryDialog
          open={target !== null}
          title="Save as verified query"
          submitLabel="Save as verified"
          initial={{ question: target?.question ?? '', sql: target?.sql ?? '', notes: '' }}
          onClose={() => setTarget(null)}
          semanticModelId={semanticModelId}
          warningsFor={warningsFor}
          onSubmit={async (values) => {
            const saved = await createVerifiedQuery(ontologyId, {
              question: values.question,
              sql: values.sql,
              notes: values.notes || null,
              sourceMessageId: target?.messageId ?? null,
              ...(values.sourceKey ? { sourceKey: values.sourceKey } : {}),
            });
            setTarget(null);
            setNotice(true);
            onSaved?.(saved);
          }}
        />
      )}
      <Snackbar open={notice} autoHideDuration={4000} onClose={() => setNotice(false)}>
        <Alert severity="success" variant="filled" onClose={() => setNotice(false)} sx={{ width: '100%' }}>
          Saved as a verified query for this ontology
        </Alert>
      </Snackbar>
    </>
  );

  return { open: setTarget, element };
}
