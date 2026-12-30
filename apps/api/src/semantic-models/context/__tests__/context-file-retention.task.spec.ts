import { Logger } from '@nestjs/common';
import { ContextFileRetentionTask } from '../context-file-retention.task';

describe('ContextFileRetentionTask', () => {
  afterEach(() => jest.restoreAllMocks());

  it('removes the evidence without an owner, also when the files could not be deleted, and logs a count only (#1430)', async () => {
    const log = jest.spyOn(Logger.prototype, 'log').mockImplementation();
    const error = jest.spyOn(Logger.prototype, 'error').mockImplementation();
    const files = { purgeExpired: jest.fn().mockRejectedValue(new Error('texto privado')) };
    const evidence = { removeOwnerless: jest.fn().mockResolvedValue(3) };

    await new ContextFileRetentionTask(files as any, evidence as any).handleCron();

    expect(evidence.removeOwnerless).toHaveBeenCalledTimes(1);
    expect(log).toHaveBeenCalledWith('Deleted 3 rows of evidence without a model or a run');
    expect(JSON.stringify(error.mock.calls)).not.toContain('privado');
  });

  it('a failure of the evidence does not reach the scheduler', async () => {
    const error = jest.spyOn(Logger.prototype, 'error').mockImplementation();
    const evidence = { removeOwnerless: jest.fn().mockRejectedValue(new Error('boom')) };

    await new ContextFileRetentionTask({ purgeExpired: jest.fn() } as any, evidence as any).handleCron();

    expect(error).toHaveBeenCalledTimes(1);
  });
});
