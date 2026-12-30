import { resolveSemanticModelSettings } from '../../common/schemas/settings.schema';
import type { SystemSettingsService } from '../../settings/system-settings/system-settings.service';
import { MAX_CONTEXT_FILES } from './context-file-facts';

/** What a person can add to a context, told before a file is sent. */
export interface ContextLimits {
  maxPdfMb: number;
  maxPages: number;
  maxFiles: number;
}

/** From the settings; their defaults without them. */
export async function contextLimits(settings: Pick<SystemSettingsService, 'getSettings'> | undefined): Promise<ContextLimits> {
  const { maxPdfMb, maxPages } = resolveSemanticModelSettings((await settings?.getSettings())?.semanticModel).context.files;
  return { maxPdfMb, maxPages, maxFiles: MAX_CONTEXT_FILES };
}
