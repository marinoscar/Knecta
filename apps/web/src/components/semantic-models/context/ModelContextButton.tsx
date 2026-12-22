/**
 * The Context button of the model header (SMS.3, mock 04): opens the model's
 * generation context in read mode; Edit saves it with `If-Match` (needs
 * `semantic_models:write`).
 */
import { useState } from 'react';
import type { GenerationContext } from '../../../services/semanticModelSuggestions';
import { ContextButton } from './ContextButton';
import { GenerationContextDialog } from './GenerationContextDialog';

export interface ModelContextButtonProps {
  modelId: string;
  modelName: string;
  modelVersion: number;
  canWrite: boolean;
  onSaved: (ctx: GenerationContext) => void;
  onReload: () => void;
}

export function ModelContextButton({ modelId, modelName, modelVersion, canWrite, onSaved, onReload }: ModelContextButtonProps) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <ContextButton onClick={() => setOpen(true)} />
      <GenerationContextDialog
        open={open}
        modelId={modelId}
        modelName={modelName}
        purpose="model"
        modelVersion={modelVersion}
        canEdit={canWrite}
        onClose={() => setOpen(false)}
        onSaved={onSaved}
        onReload={() => {
          setOpen(false);
          onReload();
        }}
      />
    </>
  );
}
