/**
 * The "Activity" section under the card of a generation run (#822): what the
 * run does table by table, and the text of the AI model. The stream feeds it
 * while it is connected; it never decides how far the run is or how it ends,
 * and without it the section is just not there.
 */
import { useEffect, useId, useRef, useState } from 'react';
import { Box, Button, CircularProgress, Paper, Typography } from '@mui/material';
import {
  CheckCircle as DoneIcon,
  Error as ErrorIcon,
  ExpandLess as CollapseIcon,
  ExpandMore as ExpandIcon,
  RemoveCircleOutline as UnknownIcon,
} from '@mui/icons-material';
import Markdown from 'react-markdown';
import { Prism as SyntaxHighlighter } from 'react-syntax-highlighter';
import { oneDark } from 'react-syntax-highlighter/dist/esm/styles/prism';
import { api } from '../../services/api';
import { errorFromResponse, fetchWithSession, readBody } from '../../services/http';
import { RunTableName } from './queryEntries';
import { addActivity, isEndEvent, type ActivitySection, type StreamEvent, type TableLine } from './runs/activityLog';
import { formatTime, useDisplayTimeZone } from '../../ui';

export interface AgentLogProps {
  /** One run for the life of the component: give it `key={runId}`. */
  runId: string;
  /** Connect to the stream: the run works, and the person may follow it. */
  live: boolean;
  /** The stream ended or broke: read the run now. */
  onStreamEnded?: () => void;
}

const PHASE_TEXT: Record<Exclude<TableLine['phase'], 'failed'>, string> = { discovering: 'Discovering...', generating: 'Generating...', completed: 'Complete' };

/** Work whose end the stream did not tell is neither turning nor done. */
function StateIcon({ working, open }: { working: boolean; open: boolean }) {
  if (!working) return <DoneIcon color="success" fontSize="small" />;
  return open ? <CircularProgress size={16} /> : <UnknownIcon color="disabled" fontSize="small" />;
}

export function AgentLog({ runId, live, onStreamEnded }: AgentLogProps) {
  const [sections, setSections] = useState<ActivitySection[]>([]);
  const timeZone = useDisplayTimeZone();
  const [streaming, setStreaming] = useState(false);
  const [open, setOpen] = useState(false);
  const listId = useId();
  const listRef = useRef<HTMLDivElement>(null);
  const ended = useRef(onStreamEnded);
  ended.current = onStreamEnded;

  useEffect(() => {
    if (!live) return undefined;
    const abort = new AbortController();

    const follow = async () => {
      let reader: ReadableStreamDefaultReader<Uint8Array> | null = null;
      try {
        // React StrictMode mounts twice: the first mount is gone before it asks
        await new Promise((resolve) => setTimeout(resolve, 100));
        if (abort.signal.aborted) return;
        const response = await fetchWithSession(api, `/semantic-models/runs/${runId}/stream`, { method: 'POST', signal: abort.signal });
        if (!response.ok || !response.body) throw await errorFromResponse(response);
        const body = response.body.getReader();
        reader = body;
        abort.signal.addEventListener('abort', () => void body.cancel().catch(() => undefined));
        setStreaming(true);

        const decoder = new TextDecoder();
        let buffer = '';
        for (let over = false; !over; ) {
          const { done, value } = await readBody(() => body.read());
          if (done || abort.signal.aborted) break;
          buffer += decoder.decode(value, { stream: true });
          const parts = buffer.split('\n\n');
          buffer = parts.pop() ?? '';
          for (const part of parts) {
            const line = part.trim();
            if (!line.startsWith('data: ')) continue;
            let event: StreamEvent;
            try {
              event = JSON.parse(line.slice(6)) as StreamEvent;
            } catch {
              // One line that cannot be read is no reason to lose the others
              continue;
            }
            over = over || isEndEvent(event);
            setSections((s) => addActivity(s, event, new Date().toISOString()));
          }
        }
      } catch {
        // The run works without its log: the polls follow it
      }
      // Left on purpose: not a drop
      if (abort.signal.aborted) return;
      void reader?.cancel().catch(() => undefined);
      setStreaming(false);
      ended.current?.();
    };
    void follow();
    return () => {
      abort.abort();
      setStreaming(false);
    };
  }, [runId, live]);

  // The newest line in view, within the section only: the page stays where the person has it
  useEffect(() => {
    const list = listRef.current;
    if (open && list) list.scrollTop = list.scrollHeight;
  }, [open, sections]);

  if (sections.length === 0) return null;
  return (
    <Box component="section" aria-label="Activity" sx={{ mb: 2 }}>
      <Button onClick={() => setOpen((v) => !v)} aria-expanded={open} aria-controls={open ? listId : undefined} endIcon={open ? <CollapseIcon /> : <ExpandIcon />} sx={{ minHeight: 44 }}>
        Activity
      </Button>
      {open && (
        <Paper id={listId} ref={listRef} variant="outlined" sx={{ mt: 1, p: 2, maxHeight: '60vh', overflow: 'auto' }}>
          {sections.map((section, i) => (
            <Box key={`${section.step}-${i}`} sx={{ mb: 2 }}>
              {section.label && (
                <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, mb: 0.5 }}>
                  <StateIcon working={section.isActive} open={streaming} />
                  <Typography variant="subtitle2" fontWeight="bold">
                    {section.label}
                  </Typography>
                  <Typography variant="caption" color="text.secondary" sx={{ ml: 'auto' }}>
                    {formatTime(section.startTime, { timeZone, seconds: true })}
                  </Typography>
                </Box>
              )}
              <Box sx={{ pl: { xs: 0, sm: 3.5 } }}>
                {section.entries.map((entry, j) =>
                  entry.type === 'text' ? (
                    <Typography key={j} component="div" variant="body2" color="text.secondary" sx={{ mb: 1, overflowWrap: 'anywhere' }}>
                      <Markdown
                        components={{
                          code({ className, children, ...props }) {
                            const match = /language-(\w+)/.exec(className || '');
                            return match ? (
                              <SyntaxHighlighter style={oneDark} language={match[1]} PreTag="div">
                                {String(children).replace(/\n$/, '')}
                              </SyntaxHighlighter>
                            ) : (
                              <Box component="code" sx={{ bgcolor: 'action.hover', px: 0.5, borderRadius: 0.5 }} {...props}>
                                {children}
                              </Box>
                            );
                          },
                        }}
                      >
                        {entry.content}
                      </Markdown>
                    </Typography>
                  ) : (
                    <Box key={j} sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', columnGap: 1, py: 0.5 }}>
                      {entry.phase === 'failed' ? <ErrorIcon color="error" fontSize="small" /> : <StateIcon working={entry.phase !== 'completed'} open={streaming} />}
                      <Typography variant="body2" fontFamily="monospace" sx={{ flex: 1, minWidth: 0, overflowWrap: 'anywhere' }}>
                        <RunTableName name={entry.tableName} />
                      </Typography>
                      <Typography variant="caption" color="text.secondary">
                        {entry.phase === 'failed' ? `Failed: ${entry.error || 'Unknown error'}` : PHASE_TEXT[entry.phase]}
                      </Typography>
                    </Box>
                  ),
                )}
              </Box>
            </Box>
          ))}
        </Paper>
      )}
    </Box>
  );
}
