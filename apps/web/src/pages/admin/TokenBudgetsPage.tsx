import { TokenBudgetsForm } from '../../components/admin/TokenBudgetsForm';
import { SystemSettingsFrame } from './SystemSettingsFrame';

/** `/admin/settings/token-budgets`: the default daily token cap, the warning level and how long usage is kept (#995). */
export default function TokenBudgetsPage() {
  return (
    <SystemSettingsFrame path="/admin/settings/token-budgets" width="default">
      {({ settings, disabled, save }) => <TokenBudgetsForm settings={settings.aiUsage} onSave={(value) => save('aiUsage', value)} disabled={disabled} />}
    </SystemSettingsFrame>
  );
}
