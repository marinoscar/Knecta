// `/ontologies/:id/answers/:messageId` (ANS.6, #977): one answer, opened from
// the Review tab by someone who manages the ontology (`ontologies:write` and
// level `edit` on it), with no link into Administration. The API opens only answers with feedback or a
// review to them.
import LockOutlinedIcon from '@mui/icons-material/LockOutlined';
import { useParams } from 'react-router-dom';

import { ItemNotFound } from '../components/access/ItemNotFound';
import { useReadAccess } from '../components/access/useReadAccess';
import { AnswerDetail } from '../components/answers/AnswerDetail';
import { ontologyAnswerPath } from '../components/answers/paths';
import { usePermissions } from '../hooks/usePermissions';
import { CardSkeleton, EmptyState, PageContainer } from '../ui';

export default function OntologyAnswerPage() {
  const { id = '', messageId = '' } = useParams<{ id: string; messageId: string }>();
  const { hasPermission } = usePermissions();
  const { canEdit, read } = useReadAccess('ontology', id, hasPermission('ontologies:write'));
  if (read === 'missing') return <ItemNotFound list="ontologies" />;

  return (
    <PageContainer width="wide">
      {read === 'reading' ? (
        <CardSkeleton />
      ) : canEdit || read === 'failed' ? (
        <AnswerDetail
          key={`${id}/${messageId}`}
          ontologyId={id}
          messageId={messageId}
          back={{ to: `/ontologies/${encodeURIComponent(id)}?section=review`, label: 'Review' }}
          pathOf={(other) => ontologyAnswerPath(id, other)}
        />
      ) : (
        <EmptyState Icon={LockOutlinedIcon} title="You cannot open this answer" body="You need permission to manage this ontology." />
      )}
    </PageContainer>
  );
}
