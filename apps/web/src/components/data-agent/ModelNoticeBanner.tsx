import { Alert, Box } from '@mui/material';
import type { ModelNotice } from '../../types';
import { CHAT_COLUMN_MAX_WIDTH, CHAT_COLUMN_PX } from './layout';

/** Above the question box: the model in use was taken away, and which one answers now (#1394). */
export function ModelNoticeBanner({ notice }: { notice: ModelNotice | null }) {
  return (
    // The live region is there before its text, so that a screen reader says it.
    <Box role="status" sx={{ px: CHAT_COLUMN_PX }}>
      {notice && (
        // As wide as the question box.
        <Alert severity="info" role="presentation" data-testid="model-notice" sx={{ maxWidth: CHAT_COLUMN_MAX_WIDTH, mx: 'auto', overflowWrap: 'anywhere' }}>
          {notice.from} is no longer available to you. New questions use {notice.to}.
        </Alert>
      )}
    </Box>
  );
}
