import { Injectable, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { resolveSemanticModelSettings } from '../../common/schemas/settings.schema';
import { SystemSettingsService } from '../../settings/system-settings/system-settings.service';
import { askBeforeTagging, stopTagging } from '../drivers/session-tag';

/** A change in another API process is seen after this long; one in this process at once. */
const KEPT_MS = 30_000;

/**
 * Tells the drivers whether the query history of the system is switched on
 * (#1349): only then is a session marked, so that a read leaves it out. The
 * setting is kept in memory, not read for each session. A session that was
 * open before the switch stays unmarked; the login of the connection is left
 * out of its history all the same.
 */
@Injectable()
export class SessionTagSwitch implements OnModuleInit, OnModuleDestroy {
  private kept: { until: number; isOn: Promise<boolean> } | null = null;

  constructor(private readonly systemSettings: SystemSettingsService) {}

  onModuleInit(): void {
    this.systemSettings.onChange(() => (this.kept = null));
    askBeforeTagging(this.isOn);
  }

  onModuleDestroy(): void {
    stopTagging(this.isOn);
  }

  private readonly isOn = (): Promise<boolean> => {
    if (!this.kept || this.kept.until <= Date.now()) {
      // One that fails counts as off, and is not asked again for each session
      const isOn = this.read().catch(() => false);
      this.kept = { until: Date.now() + KEPT_MS, isOn };
    }
    return this.kept.isOn;
  };

  private async read(): Promise<boolean> {
    return resolveSemanticModelSettings((await this.systemSettings.getSettings())?.semanticModel).evidence.queryHistory.enabled;
  }
}
