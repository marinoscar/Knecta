import { Box, Typography } from '@mui/material';
import { visuallyHidden } from '@mui/utils';
import type { DataChatMessage } from '../../types';

/**
 * The model that wrote an answer (#1394): its display name, or for an older answer the name at the
 * provider in its diagnostics, or null.
 */
export function answerModelName(metadata: DataChatMessage['metadata']): string | null {
  const name = metadata?.answerModel?.name;
  if (name) return name;
  const context = metadata?.diagnostics?.context as { modelsByPhase?: Record<string, { model?: unknown } | undefined> } | null | undefined;
  const older = context?.modelsByPhase?.default?.model;
  return typeof older === 'string' && older ? older : null;
}

/** The model's name among the facts of an answer; nothing when it is not known. */
export function AnswerModelName({ metadata }: { metadata: DataChatMessage['metadata'] }) {
  const name = answerModelName(metadata);
  if (!name) return null;
  return (
    // Relative: the hidden words are absolute, and would stretch the page outside the thread that scrolls
    <Typography variant="caption" color="text.secondary" component="span" data-testid="answer-model" sx={{ position: 'relative', minWidth: 0, overflowWrap: 'anywhere' }}>
      <Box component="span" sx={visuallyHidden}>
        Answered with{' '}
      </Box>
      {name}
    </Typography>
  );
}
