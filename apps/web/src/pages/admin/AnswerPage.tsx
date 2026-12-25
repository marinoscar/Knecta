// `/admin/settings/answers/:ontologyId/:messageId` (ANS.6, #977): one answer,
// opened from Administration > Answers. Guarded by the Answers card
// (`data_agent:diagnostics`), like the list.
import { useLocation, useParams } from 'react-router-dom';

import { AnswerDetail } from '../../components/answers/AnswerDetail';
import { ANSWERS_PATH, answerPath, type AnswerLinkState } from '../../components/answers/paths';
import { PageContainer } from '../../ui';

export default function AnswerPage() {
  const { ontologyId = '', messageId = '' } = useParams<{ ontologyId: string; messageId: string }>();
  const { state } = useLocation();
  // Without the list's address (a pasted link), the list opens on this ontology
  const listSearch = (state as Partial<AnswerLinkState> | null)?.listSearch || new URLSearchParams({ ontology: ontologyId }).toString();
  const linkState: AnswerLinkState = { listSearch };

  return (
    <PageContainer width="wide">
      {/* Also on a phone: the bar's arrow leads to the hub, this link to the list as it was */}
      <AnswerDetail
        key={`${ontologyId}/${messageId}`}
        ontologyId={ontologyId}
        messageId={messageId}
        back={{ to: `${ANSWERS_PATH}?${listSearch}`, label: 'Answers' }}
        pathOf={(id) => answerPath(ontologyId, id)}
        linkState={linkState}
      />
    </PageContainer>
  );
}
