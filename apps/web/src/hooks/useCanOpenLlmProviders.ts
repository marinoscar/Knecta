import { cardVisibility, settingsCard } from '../components/settings/registry';
import { ADMIN_SECTIONS } from '../config/adminSections';
import { usePermissions } from './usePermissions';

const CARD = settingsCard(ADMIN_SECTIONS, '/admin/settings/llm-providers');

/** Whether the person can open Administration > LLM providers. Every role has `llm_providers:read`; the page also needs the admin role. */
export function useCanOpenLlmProviders(): boolean {
  const { hasPermission, isAdmin } = usePermissions();
  return cardVisibility(hasPermission, isAdmin)(CARD);
}
