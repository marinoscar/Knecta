import { Injectable, Logger } from '@nestjs/common';
import { SystemSettingsService } from '../settings/system-settings/system-settings.service';

/** How long the switch is kept in process, and so how long another API process may lag. */
export const API_DOCS_CACHE_MS = 5_000;

/**
 * The one source of truth for "is the API reference on" (#808): the system
 * setting `apiDocs.enabled`. Read by the gate in front of /api/docs and
 * /api/openapi.json, and by `GET /api/api-docs/status`.
 *
 * A change made in this process clears the cache at once. A setting that
 * cannot be read means off, and that answer is not cached.
 */
@Injectable()
export class ApiDocsService {
  private readonly logger = new Logger(ApiDocsService.name);
  private cached: { enabled: boolean; at: number } | null = null;
  /** Raised by a change, so a read that began before it is not cached. */
  private generation = 0;

  constructor(private readonly systemSettings: SystemSettingsService) {
    this.systemSettings.onChange(() => this.invalidate());
  }

  async isEnabled(): Promise<boolean> {
    const at = Date.now();
    if (this.cached && at - this.cached.at < API_DOCS_CACHE_MS) return this.cached.enabled;

    const generation = this.generation;
    try {
      const enabled = await this.systemSettings.getApiDocsSetting();
      if (generation === this.generation) this.cached = { enabled, at };
      return enabled;
    } catch {
      this.logger.warn('Could not read the apiDocs setting; the API reference is off');
      return false;
    }
  }

  /** Forget the cached setting. */
  invalidate(): void {
    this.generation += 1;
    this.cached = null;
  }
}
