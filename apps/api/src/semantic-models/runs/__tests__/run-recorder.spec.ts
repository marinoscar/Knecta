/** The one writer of a run's progress (#821), fed by the graph and its nodes. */
import { RunRecorder, type RunState } from '../run-recorder';
import { newRunSteps, RUN_NODES, runProgressView, storedProgress } from '../run-steps';

function recorder(tables = 3, severalConnections = false) {
  const stored: any[] = [];
  const events: any[] = [];
  const hold = jest.fn(async (snapshot?: RunState) => {
    if (snapshot) stored.push(storedProgress(snapshot));
    return true as const;
  });
  const steps = newRunSteps(tables, severalConnections);
  const run = new RunRecorder({ id: 'r', token: 't', since: new Date() }, steps, { hold } as any, (e) => events.push(e));
  const view = () => runProgressView({ status: 'executing', progress: stored.at(-1) } as any);
  return { run, stored, events, view };
}

const PROFILED = [1, 2, 3];
const checked = { fromDataset: 'orders', toDataset: 'customers', outcome: 'passed' };

describe('RunRecorder', () => {
  it('stores the step and the words of each node, and tells its start and end', async () => {
    const { run, events, view } = recorder();
    for (const node of ['discover_relationships', 'generate_relationships']) {
      await run.nodeStarted(node);
      await run.save();
      expect(view()).toMatchObject({ currentStep: node, currentStepLabel: RUN_NODES[node].label, stepIndex: 3 });
      await run.nodeEnded(node, null);
    }
    expect(events).toEqual([
      { type: 'step_start', step: 'discover_relationships', label: 'Analyzing Relationships' },
      { type: 'step_end', step: 'discover_relationships' },
      { type: 'step_start', step: 'generate_relationships', label: 'Generating Relationships' },
      { type: 'step_end', step: 'generate_relationships' },
    ]);
    run.close();
  });

  it('counts the tables, keeps the failed ones and gives events the percentage of the steps', async () => {
    const { run, events, view } = recorder();
    await run.nodeStarted('profile_tables');
    for (const done of PROFILED) {
      if (done === 2) run.event({ type: 'table_error', tableName: 'public.b', error: 'x' });
      run.counted('profile_tables', done, 3);
      run.event({ type: 'table_profiled', tableName: `public.${done}`, profiledTables: done, totalTables: 3 });
    }
    await run.save();
    expect(view()).toMatchObject({ profiledTables: 3, completedTables: 0, totalTables: 3, failedTables: ['public.b'] });
    const percents = events.filter((e) => e.type === 'table_profiled').map((e) => e.percentComplete);
    expect(percents).toEqual([...percents].sort((a, b) => a - b));
    expect(percents.at(-1)).toBe(view().percent);
    run.close();
  });

  it('keeps the checked relationships through later writes, and none while there are none', async () => {
    const { run, stored } = recorder(2, true);
    await run.nodeStarted('describe_datasets');
    run.event({ type: 'text', content: 'x' });
    expect(stored.at(-1)).not.toHaveProperty('relationships');
    await run.nodeStarted('cross_source_relationships');
    run.event({ type: 'relationship_checked', relationship: checked });
    await run.nodeEnded('cross_source_relationships', { state: 'done' });
    await run.nodeStarted('suggest_domains');
    expect(stored.at(-1).relationships).toEqual([checked]);
    run.close();
  });
});
