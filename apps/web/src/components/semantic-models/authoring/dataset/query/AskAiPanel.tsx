/**
 * "Ask AI" of the query step (#672, mock 02): a short conversation that
 * writes or changes the query. A side panel from `md` up, a sheet from the
 * bottom below it.
 *
 * The conversation is props of this component: the query step holds it in
 * memory and it is gone when the dialog closes. A draft goes into the
 * editor, with Undo; nothing is stored.
 */
import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { Alert, Box, Chip, CircularProgress, Drawer, IconButton, InputAdornment, Link, TextField, Typography } from '@mui/material';
import { alpha, type Theme } from '@mui/material/styles';
import { AutoAwesome as AiIcon, Close as CloseIcon, Send as SendIcon } from '@mui/icons-material';
import { MAX_QUERY_REQUEST } from '../../../../../services/semanticModelDatasetQueries';
import { ReadsChips } from './QueryParts';

export interface AiTurn {
  id: number;
  role: 'user' | 'assistant';
  text: string;
  /** Tables the draft reads. */
  reads?: string[];
  /** Why no query came, or what was refused. */
  problems?: string[];
  /** The draft of this turn is the text the editor got. */
  inEditor?: boolean;
  /** The editor's text before this draft: what Undo puts back. */
  before?: string;
}

export interface AskAiPanelProps {
  turns: AiTurn[];
  loading: boolean;
  error: string | null;
  /** The editor holds a query: a request changes it. */
  hasQuery: boolean;
  onAsk: (request: string) => void;
  onUndo: (turn: AiTurn) => void;
  onClose: () => void;
  /** Below `md`: a sheet from the bottom. */
  sheet: boolean;
}

export function AskAiPanel({ turns, loading, error, hasQuery, onAsk, onUndo, onClose, sheet }: AskAiPanelProps) {
  const titleId = useId();
  const [request, setRequest] = useState('');
  const endRef = useRef<HTMLDivElement | null>(null);
  const ready = request.trim() !== '' && !loading;
  const send = () => {
    if (!ready) return;
    onAsk(request.trim());
    setRequest('');
  };
  useEffect(() => {
    endRef.current?.scrollIntoView?.({ block: 'nearest' });
  }, [turns.length, loading]);

  const body = (
    <Box component="section" aria-labelledby={titleId} sx={{ display: 'flex', flexDirection: 'column', minHeight: 0, height: '100%', minWidth: 0 }}>
      <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, pl: 2, pr: 0.5, minHeight: 52, borderBottom: 1, borderColor: 'divider' }}>
        <AiIcon color="secondary" fontSize="small" aria-hidden />
        <Typography id={titleId} component="h3" variant="subtitle1" color="secondary" sx={{ fontWeight: 600, flex: '1 1 0' }}>
          Ask AI
        </Typography>
        <IconButton aria-label="Close Ask AI" onClick={onClose} sx={{ width: 44, height: 44 }}>
          <CloseIcon />
        </IconButton>
      </Box>
      <Box role="log" aria-label="Conversation with the AI" sx={{ flex: '1 1 0', minHeight: 120, overflowY: 'auto', p: 2, display: 'flex', flexDirection: 'column', gap: 1.5 }}>
        {turns.length === 0 && !loading && (
          <Typography variant="body2" color="text.secondary">
            {hasQuery ? 'Say what to change in the query, in your own words.' : 'Say what the dataset should hold, in your own words. For example: customers with their details in one dataset.'}
          </Typography>
        )}
        {turns.map((t) => (
          <Bubble key={t.id} own={t.role === 'user'}>
            <Typography variant="body2" sx={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>
              {t.text}
            </Typography>
            {t.problems && t.problems.length > 0 && (
              <Box component="ul" sx={{ m: 0, mt: 0.75, pl: 2.5 }}>
                {t.problems.map((p, i) => (
                  <Typography component="li" variant="body2" key={i} sx={{ overflowWrap: 'anywhere' }}>
                    {p}
                  </Typography>
                ))}
              </Box>
            )}
            {t.reads && t.reads.length > 0 && (
              <Box sx={{ mt: 1 }}>
                <ReadsChips tables={t.reads} />
              </Box>
            )}
            {t.inEditor && (
              <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, mt: 0.75 }}>
                <Chip size="small" color="secondary" variant="outlined" label="In the editor" />
                <Link component="button" type="button" underline="always" onClick={() => onUndo(t)} sx={{ minHeight: 44, px: 1, typography: 'body2' }}>
                  Undo
                </Link>
              </Box>
            )}
          </Bubble>
        ))}
        {loading && (
          <Box role="status" sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
            <CircularProgress size={16} color="secondary" />
            <Typography variant="body2" color="text.secondary">
              The AI is writing the query...
            </Typography>
          </Box>
        )}
        {error && (
          <Alert severity="error" role="alert">
            {error}
          </Alert>
        )}
        <div ref={endRef} />
      </Box>
      <Box sx={{ p: 2, pt: 1.5, borderTop: 1, borderColor: 'divider', display: 'flex', flexDirection: 'column', gap: 1 }}>
        <TextField
          label="Ask for a query or a change"
          placeholder={hasQuery ? 'Only customers with an order' : 'Customers with their details'}
          value={request}
          onChange={(e) => setRequest(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey) {
              e.preventDefault();
              send();
            }
          }}
          multiline
          maxRows={4}
          fullWidth
          InputLabelProps={{ shrink: true }}
          inputProps={{ maxLength: MAX_QUERY_REQUEST }}
          InputProps={{
            endAdornment: (
              <InputAdornment position="end">
                <IconButton aria-label="Send to the AI" color="secondary" onClick={send} disabled={!ready} edge="end" sx={{ width: 44, height: 44 }}>
                  <SendIcon />
                </IconButton>
              </InputAdornment>
            ),
          }}
        />
        <Typography variant="caption" color="text.secondary">
          AI sees table and column names of the connection, never the data. It can only write a SELECT, and nothing is stored until you save.
        </Typography>
      </Box>
    </Box>
  );

  if (sheet)
    return (
      <Drawer anchor="bottom" open onClose={onClose} sx={{ zIndex: (theme) => theme.zIndex.modal + 1 }} PaperProps={{ sx: { height: '80dvh', borderTopLeftRadius: 12, borderTopRightRadius: 12 } }} ModalProps={{ keepMounted: false }}>
        {body}
      </Drawer>
    );
  return <Box sx={{ width: 360, flexShrink: 0, borderLeft: 1, borderColor: 'divider', display: 'flex', flexDirection: 'column', minHeight: 0 }}>{body}</Box>;
}

function Bubble({ own, children }: { own: boolean; children: ReactNode }) {
  return (
    <Box
      sx={{
        // Holds the hidden "You:" / "AI:" label: without it the label is placed against the dialog and makes it scroll
        position: 'relative',
        alignSelf: own ? 'flex-end' : 'flex-start',
        maxWidth: '92%',
        minWidth: 0,
        px: 1.5,
        py: 1,
        borderRadius: 1.5,
        border: 1,
        ...(own
          ? { borderColor: 'divider', bgcolor: 'action.hover' }
          : { borderColor: 'secondary.main', bgcolor: (t: Theme) => alpha(t.palette.secondary.main, 0.08) }),
      }}
    >
      <Typography component="span" sx={{ position: 'absolute', width: '1px', height: '1px', overflow: 'hidden', clip: 'rect(0 0 0 0)', whiteSpace: 'nowrap' }}>
        {own ? 'You: ' : 'AI: '}
      </Typography>
      {children}
    </Box>
  );
}
