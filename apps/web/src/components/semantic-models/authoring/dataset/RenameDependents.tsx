/**
 * What a rename changes elsewhere in the model, shown before it is written
 * (#623). A dataset and a stored field are renamed the same way: a dry run of
 * the replace names the dependents, and the person confirms.
 */
import { Box, Typography } from '@mui/material';
import type { ModelElement } from '../../../../services/semanticModelElements';
import { replaceElement, type ElementDependent, type Fragment } from '../../../../services/semanticModelAuthoring';
import type { Confirm } from '../../../../ui';
import { nameOf } from './datasetDraft';
import { kindWord } from '../../../shell/flowText';

const CHANGE_TEXT: Record<ElementDependent['change'], string> = {
  rewritten: 'is rewritten for the new name',
  check_reset: 'has to be checked again',
  none: 'does not change',
};

function Dependents({ noun, items }: { noun: string; items: ElementDependent[] }) {
  return (
    <>
      <Typography variant="body2" sx={{ mb: 1 }}>
        The model uses this {kindWord(noun)} in {items.length.toLocaleString('en-US')} other {items.length === 1 ? 'place' : 'places'}:
      </Typography>
      <Box component="ul" sx={{ m: 0, pl: 2.5, maxHeight: 280, overflowY: 'auto' }}>
        {items.map((d) => (
          <Typography component="li" variant="body2" key={`${d.kind}:${d.key}`} sx={{ overflowWrap: 'anywhere' }}>
            {kindWord(d.kind)}{' '}
            <Box component="span" sx={{ fontFamily: 'monospace' }}>
              {d.key}
            </Box>{' '}
            {d.needsEdit ? 'has to be edited by hand afterwards' : CHANGE_TEXT[d.change]}
          </Typography>
        ))}
      </Box>
    </>
  );
}

/** The `beforeSave` of a stored dataset or field: true when the name stays, nothing depends on it, or the person agrees. */
export async function confirmRename(confirm: Confirm, modelId: string, element: ModelElement, fragment: Fragment, modelVersion: number): Promise<boolean> {
  const name = nameOf(fragment);
  if (name === element.name) return true;
  const { dependents } = await replaceElement(modelId, element.id, { fragment, dryRun: true }, modelVersion);
  if (dependents.length === 0) return true;
  return confirm({ title: `Rename ${element.name} to ${name}?`, body: <Dependents noun={element.kind} items={dependents} />, confirmLabel: 'Rename' });
}
