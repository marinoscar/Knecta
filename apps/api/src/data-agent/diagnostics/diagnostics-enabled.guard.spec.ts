import { NotFoundException } from '@nestjs/common';
import { DiagnosticsEnabledGuard } from './diagnostics-enabled.guard';

/** DIAG.4 (#518): 404 while `dataAgent.diagnostics.enabled` is off. */
describe('DiagnosticsEnabledGuard', () => {
  it('lets the request pass while diagnostics are on', async () => {
    const exportService = { assertEnabled: jest.fn().mockResolvedValue(undefined) };
    await expect(new DiagnosticsEnabledGuard(exportService as any).canActivate()).resolves.toBe(true);
    expect(exportService.assertEnabled).toHaveBeenCalledTimes(1);
  });

  it('answers 404 while they are off', async () => {
    const exportService = { assertEnabled: jest.fn().mockRejectedValue(new NotFoundException('Not found')) };
    await expect(new DiagnosticsEnabledGuard(exportService as any).canActivate()).rejects.toBeInstanceOf(NotFoundException);
  });
});
