import type { RunProgress } from '../../../services/semanticModelRunProgress';
import { stepTitle } from './runText';

/** The activity of a run as its stream tells it (#822): one section per step, with a line per table and the text of the AI model. Pure. */
export type StreamEvent =
  | { type: 'step_start'; step: string; label: string }
  | { type: 'step_end'; step: string }
  | { type: 'progress'; tableName: string; phase: 'discover' | 'generate' }
  | { type: 'table_complete'; tableName: string }
  | { type: 'table_error'; tableName: string; error: string }
  | { type: 'text'; content: string }
  /** The progress of the run, on attaching and at every change; the card polls it. */
  | { type: 'run_progress'; progress: Partial<RunProgress> | null }
  /** The run ended: nothing follows. */
  | { type: 'run_complete' | 'run_error' | 'run_cancelled' }
  /** Counts and tokens, which the card reads from the run. */
  | { type: 'run_start' | 'table_profiled' | 'relationship_checked' | 'token_update' };

export interface TableLine {
  type: 'table';
  tableName: string;
  phase: 'discovering' | 'generating' | 'completed' | 'failed';
  error?: string;
}

export type ActivityEntry = { type: 'text'; content: string } | TableLine;

export interface ActivitySection {
  /** Null for the step that had begun when the stream opened: only `run_progress` names it. */
  step: string | null;
  label: string | null;
  startTime: string;
  entries: ActivityEntry[];
  isActive: boolean;
}

export const isEndEvent = (event: StreamEvent): boolean => event.type === 'run_complete' || event.type === 'run_error' || event.type === 'run_cancelled';

const entryOf = (event: StreamEvent): ActivityEntry | null => {
  switch (event.type) {
    case 'text':
      return { type: 'text', content: event.content };
    case 'progress':
      return { type: 'table', tableName: event.tableName, phase: event.phase === 'discover' ? 'discovering' : 'generating' };
    case 'table_complete':
      return { type: 'table', tableName: event.tableName, phase: 'completed' };
    case 'table_error':
      return { type: 'table', tableName: event.tableName, phase: 'failed', error: event.error };
    default:
      return null;
  }
};

/** The API names a step "Describing Datasets"; in text a person reads, a dataset is a table (design system §10.2). */
const readLabel = (label: string) => label.replace('Datasets', 'Tables');

/** The sections after `event`; the same array when it adds nothing. */
export function addActivity(sections: ActivitySection[], event: StreamEvent, time: string): ActivitySection[] {
  if (event.type === 'run_progress') {
    const steps = event.progress?.steps ?? [];
    const running = steps.find((s) => s.state === 'running');
    // From here on the stream tells every step itself
    return sections.length > 0 || !running ? sections : [{ step: null, label: stepTitle(running.key, steps), startTime: time, entries: [], isActive: true }];
  }
  if (event.type === 'step_start') {
    const told = sections.filter((s) => s.step !== null || s.entries.length > 0);
    return [...told.map((s) => ({ ...s, isActive: false })), { step: event.step, label: readLabel(event.label), startTime: time, entries: [], isActive: true }];
  }
  if (event.type === 'step_end') return sections.map((s) => (s.step === event.step ? { ...s, isActive: false } : s));
  const entry = entryOf(event);
  if (!entry) return sections;
  const last = sections[sections.length - 1] ?? { step: null, label: null, startTime: time, entries: [], isActive: true };
  const at = entry.type === 'table' ? last.entries.findIndex((e) => e.type === 'table' && e.tableName === entry.tableName) : -1;
  const entries = at < 0 ? [...last.entries, entry] : last.entries.map((e, i) => (i === at ? entry : e));
  return [...sections.slice(0, -1), { ...last, entries }];
}
