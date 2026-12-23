import { Alert } from '@mui/material';
import { NEW_MODEL_BACK, NEW_MODEL_TITLE, NewSemanticModelWizard } from '../components/semantic-models/wizard/NewSemanticModelWizard';
import { usePermissions } from '../hooks/usePermissions';
import { PageContainer, PageHeader } from '../ui';

export default function NewSemanticModelPage() {
  const canGenerate = usePermissions().hasPermission('semantic_models:generate');
  return (
    <PageContainer width="wide">
      {canGenerate ? (
        <NewSemanticModelWizard />
      ) : (
        <>
          <PageHeader title={NEW_MODEL_TITLE} back={NEW_MODEL_BACK} />
          <Alert severity="error">You do not have permission to generate semantic models. Please contact your administrator.</Alert>
        </>
      )}
    </PageContainer>
  );
}
