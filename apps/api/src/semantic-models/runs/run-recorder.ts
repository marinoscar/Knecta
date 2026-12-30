import type { Prisma } from '@prisma/client';
import { JobRecorder, type JobState, type RecorderHooks } from '../../common/jobs/job-recorder';
import type { RunProgress, StepEnd } from '../agent/run-progress';
import { RELATIONSHIP_CHECKED } from '../agent/relationships/relationship-progress';
import type { RunUsageTotals } from '../utils/run-usage';
import { NO_EXTRAS, RUN_NODES, RUN_STEPS, type RunExtras, type RunStep, type RunStepKey } from './run-steps';

export interface RunState extends JobState, RunExtras {
  steps: RunStep[];
  errorDetails?: unknown;
  /** Columns written with the end of the run only. */
  ending?: Prisma.SemanticModelRunUpdateManyMutationInput;
}

type RunEvent = { type: string } & Record<string, unknown>;

/**
 * The one writer of a run's progress (#821): its steps and counts come from
 * the graph and its nodes, its failed tables and checked relationships from
 * their events. The same events go on to whoever follows the run.
 */
export class RunRecorder extends JobRecorder<RunState> implements RunProgress {
  constructor(
    job: { id: string; token: string; since: Date },
    steps: RunStep[],
    hooks: RecorderHooks<RunState>,
    private readonly tell: (event: object) => void,
  ) {
    super(job, { status: 'running', steps, ...NO_EXTRAS }, hooks);
  }

  async nodeStarted(node: string): Promise<void> {
    const at = RUN_NODES[node];
    if (!at) return;
    this.state.currentStep = node;
    this.tell({ type: 'step_start', step: node, label: at.label });
    await this.leaveEarlier(at.step);
    // The next node of a step that runs already: only the question whether to go on
    if (this.state.steps.find(({ key }) => key === at.step)?.state === 'waiting') await this.stepStarted(at.step);
    else {
      this.update((steps) => steps);
      await this.prove();
    }
  }

  async nodeEnded(node: string, end: StepEnd | null): Promise<void> {
    const step = RUN_NODES[node]?.step;
    if (step && end) {
      if (end.state === 'skipped') await this.skip(step, end.code);
      else {
        const read = this.state.steps.find(({ key }) => key === step)?.done;
        await this.stepEnded(step, end.state, end.state === 'failed' ? end.code : undefined);
        // A file that could not be read stays uncounted: "3 of 4 sources read"
        if (step === 'read_context') this.update((steps) => steps.map((s) => (s.key === step ? { ...s, done: read ?? s.done } : s)));
      }
    }
    this.tell({ type: 'step_end', step: node });
  }

  counted(step: RunStepKey, done: number, total: number): void {
    this.advance(step, done, total);
  }

  /** The events of the nodes. Those that show a percentage get the one of the steps, so that there is only one. */
  readonly event = (event: object): void => {
    const { type, ...rest } = event as RunEvent;
    // The tokens are counted once, call by call (`spent`)
    if (this.state.status !== 'running' || type === 'token_update') return;
    if (type === 'table_error') this.keep({ failedTables: [...this.state.failedTables, String(rest.tableName)] });
    if (type === RELATIONSHIP_CHECKED && rest.relationship) {
      this.keep({ relationships: [...this.state.relationships, rest.relationship as RunExtras['relationships'][number]] });
    }
    const percent = type === 'progress' || type === 'table_profiled' ? { percentComplete: RUN_STEPS.percent('running', this.state.steps) } : {};
    this.tell({ type, ...rest, ...percent });
  };

  /** After each model call. */
  spent({ promptTokens, completionTokens, totalTokens }: RunUsageTotals): void {
    if (this.state.status !== 'running') return;
    const tokensUsed = { prompt: promptTokens, completion: completionTokens, total: totalTokens };
    this.keep({ tokensUsed });
    this.tell({ type: 'token_update', tokensUsed });
  }

  /** The graph went past a step without a word about its end, as when it has nothing between two connections. */
  private async leaveEarlier(next: RunStepKey): Promise<void> {
    const { steps } = this.state;
    for (const { key, state } of steps.slice(0, Math.max(0, steps.findIndex((step) => step.key === next)))) {
      if (state === 'waiting') await this.skip(key, 'nothing_to_do');
      else if (state === 'running') await this.stepEnded(key, 'done');
    }
  }

  private keep(change: Partial<RunExtras>): void {
    Object.assign(this.state, change);
    this.update((steps) => steps);
  }
}
