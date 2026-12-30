import { CanActivate, Injectable } from '@nestjs/common';
import { DiagnosticsExportService } from './diagnostics-export.service';

/**
 * 404 while `dataAgent.diagnostics.enabled` is off (DIAG.4, #518). A guard, so
 * it answers before the query and the ids are validated: with the switch off
 * the administrator routes behave like routes that do not exist. Name it in
 * `@Auth({ guards: [DiagnosticsEnabledGuard] })`, so that it runs after
 * authentication and the permission check (401 and 403 come first) and before
 * the access check of the ontology.
 */
@Injectable()
export class DiagnosticsEnabledGuard implements CanActivate {
  constructor(private readonly exportService: DiagnosticsExportService) {}

  async canActivate(): Promise<boolean> {
    await this.exportService.assertEnabled();
    return true;
  }
}
