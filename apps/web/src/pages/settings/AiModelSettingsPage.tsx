import { Navigate } from 'react-router-dom';
import { DefaultModelSettings } from '../../components/settings/DefaultModelSettings';
import { AI_MODEL_SETTINGS_PATH, USER_SETTINGS_HUB_PATH } from '../../config/userSettingsSections';
import { useLlmModels } from '../../hooks/useLlmModels';
import { CardSkeleton, ErrorBanner } from '../../ui';
import { UserSettingsFrame } from './UserSettingsFrame';

/** `/settings/ai-model`: the model the person's new questions start with. */
export default function AiModelSettingsPage() {
  const { models, isLoading, error, refresh } = useLlmModels();
  // With one model there is nothing to choose, and the hub has no card for it
  if (!isLoading && !error && models.length < 2) return <Navigate to={USER_SETTINGS_HUB_PATH} replace />;

  return (
    <UserSettingsFrame path={AI_MODEL_SETTINGS_PATH}>
      {({ settings, isSaving, updateDefaultModel, succeed, fail }) => (
        <>
          <ErrorBanner error={error} onRetry={() => void refresh()} />
          {isLoading && <CardSkeleton rows={3} />}
          {models.length > 1 && (
            <DefaultModelSettings
              models={models}
              savedId={settings.defaultModelId ?? null}
              disabled={isSaving}
              onChange={async (id) => {
                try {
                  await updateDefaultModel(id);
                  succeed('Default model updated');
                } catch (err) {
                  fail(err, 'Your default model could not be saved');
                  // It may have been taken away since the page was opened
                  void refresh();
                }
              }}
            />
          )}
        </>
      )}
    </UserSettingsFrame>
  );
}
