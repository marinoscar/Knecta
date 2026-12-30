/** One passage of a model's context, read only (#1348). The text is shown as it is: never as Markdown or HTML. Full screen on a phone. */
import { useEffect, useState } from 'react';
import { Alert, Button, Dialog, DialogActions, DialogContent, DialogTitle, Typography } from '@mui/material';
import { ApiError } from '../../../services/api';
import { getContextSection, type ContextSection } from '../../../services/semanticModelSuggestions';
import { ErrorBanner, ListSkeleton, useBreakpoint } from '../../../ui';

type Read = { state: 'loading' } | { state: 'read'; section: ContextSection } | { state: 'gone' } | { state: 'failed'; message: string };

export function ContextSectionDialog({ modelId, sectionId, title, onClose }: { modelId: string; sectionId: string; title: string; onClose: () => void }) {
  const { isPhone } = useBreakpoint();
  const [attempt, setAttempt] = useState(0);
  const [read, setRead] = useState<Read>({ state: 'loading' });

  useEffect(() => {
    let live = true;
    setRead({ state: 'loading' });
    getContextSection(modelId, sectionId)
      .then((section) => live && setRead({ state: 'read', section }))
      .catch((err) => {
        if (!live) return;
        if (err instanceof ApiError && err.status === 404) setRead({ state: 'gone' });
        else setRead({ state: 'failed', message: err instanceof Error && err.message ? err.message : 'This text could not be loaded.' });
      });
    return () => {
      live = false;
    };
  }, [modelId, sectionId, attempt]);

  return (
    <Dialog open onClose={onClose} fullScreen={isPhone} fullWidth maxWidth="md" aria-labelledby="context-section-title">
      <DialogTitle id="context-section-title" sx={{ overflowWrap: 'anywhere' }}>
        {title}
      </DialogTitle>
      {/* Focusable, so the keyboard can scroll a long text */}
      <DialogContent dividers tabIndex={0}>
        {read.state === 'loading' && <ListSkeleton />}
        {read.state === 'gone' && <Alert severity="info">This text is no longer in the context. It was changed or removed after the model was generated.</Alert>}
        {read.state === 'failed' && <ErrorBanner error={read.message} onRetry={() => setAttempt((a) => a + 1)} />}
        {read.state === 'read' && (
          <>
            {read.section.heading && (
              <Typography variant="subtitle1" component="h3" sx={{ mb: 1, fontWeight: 600, overflowWrap: 'anywhere' }}>
                {read.section.heading}
              </Typography>
            )}
            <Typography variant="body2" component="div" sx={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>
              {read.section.text}
            </Typography>
          </>
        )}
      </DialogContent>
      <DialogActions>
        <Button onClick={onClose} sx={{ minHeight: 44 }}>
          Close
        </Button>
      </DialogActions>
    </Dialog>
  );
}
