// The words of a usage rebuild (QU.8, #1059; docs/specs/QUESTION-USAGE.md, "Rebuild").
import type { UsageRebuild } from '../../types/answers';
import { isJobLive } from '../../types/jobProgress';
import { CATCHES_UP } from '../../ui';
import { dateTimeText } from './format';

const number = (n: number) => n.toLocaleString();

export const REBUILD_TEXT = {
  body: 'Reads the stored answers of one ontology again and adds the usage records that are missing, for example those from before recording was on. It asks no AI model.',
  skipped: 'Skipped answers already have an up-to-date record, are older than usage is kept, or could not be saved.',
  leave: 'You can leave this page: the work goes on.',
  off: 'Question usage or Answers was turned off, or this ontology was deleted. Reload the page to see what is on.',
  connectionLost: `This does not stop the rebuild. ${CATCHES_UP}`,
};

const ERROR_TEXT: Record<string, string> = {
  interrupted: 'Knecta restarted while it was running. Rebuild again to go on.',
  rebuild_failed: 'No record could be saved. Try again later.',
};
const FAILED = 'Something went wrong. Rebuild again to go on.';

export interface RebuildCardText {
  title: string;
  status: string;
  tone: 'error' | 'warning' | null;
}

export function rebuildCardText({ progress }: UsageRebuild): RebuildCardText {
  const { status, errorCode, counts, finishedAt } = progress;
  if (isJobLive(progress)) return { title: 'Reading the stored answers', status: progress.canCancel ? 'In progress' : 'Cancelling', tone: null };
  const on = finishedAt ? ` on ${dateTimeText(finishedAt)}` : '';
  // Also when question usage was switched off while it ran.
  if (status === 'cancelled') return { title: 'The rebuild was stopped', status: `Stopped${on}. The records it wrote stay.`, tone: 'warning' };
  if (status !== 'completed') return { title: 'The rebuild did not finish', status: `${(errorCode && ERROR_TEXT[errorCode]) || FAILED}${counts.recordsWritten > 0 ? ' The records it wrote stay.' : ''}`, tone: 'error' };
  if (counts.answersRead === 0) return { title: 'Nothing to rebuild', status: `Finished${on}. This ontology has no stored answer.`, tone: null };
  return { title: counts.recordsWritten > 0 ? 'Usage is rebuilt' : 'No record was added', status: `Finished${on}`, tone: null };
}

/** "800 of 1,240 answers read", "512 records written", "288 skipped", each as its figure and its words. */
export function rebuildCounts({ progress }: UsageRebuild): Array<[figure: string, words: string]> {
  const { answersRead, recordsWritten, skipped } = progress.counts;
  const total = progress.steps[0]?.total;
  const answers = (n: number) => (n === 1 ? 'answer' : 'answers');
  return [
    [number(answersRead), isJobLive(progress) && typeof total === 'number' ? `of ${number(total)} ${answers(total)} read` : `${answers(answersRead)} read`],
    [number(recordsWritten), `${recordsWritten === 1 ? 'record' : 'records'} written`],
    [number(skipped), 'skipped'],
  ];
}
