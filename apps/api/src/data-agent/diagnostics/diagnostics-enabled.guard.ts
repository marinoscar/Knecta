import { CanActivate, Injectable } from '@nestjs/common';
import { DiagnosticsExportService } from './diagnostics-export.service';

/**
 * 404 while `dataAgent.diagnostics.enabled` is off (DIAG.4, #518). A guard, so
 * it answers before the query and the ids are validated: with the switch off
 * the administrator routes behave like routes that do not exist. Place
 * `@UseGuards(DiagnosticsEnabledGuard)` above `@Auth(...)` so that it runs
 * after authentication and the permission check (401 and 403 come first).
 */
@Injectable()
export class DiagnosticsEnabledGuard implements CanActivate {
  constructor(private readonly exportService: DiagnosticsExportService) {}

  async canActivate(): Promise<boolean> {
    await this.exportService.assertEnabled();
    return true;
  }
}
