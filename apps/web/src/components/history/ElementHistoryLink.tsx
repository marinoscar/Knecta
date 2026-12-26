// "History of this metric" in a panel of the model page (#1174). It only
// reads, so everyone who sees the panel sees it.
import HistoryIcon from '@mui/icons-material/History';
import { Button } from '@mui/material';
import { Link as RouterLink } from 'react-router-dom';

import type { HistoryKind } from '../../services/changeHistory';
import { modelElementHistoryPath } from './historyPaths';
import { kindNoun } from './versionSentence';

export function ElementHistoryLink({ modelId, element, disabled }: { modelId: string; element: { id: string; kind: HistoryKind }; disabled?: boolean }) {
  return (
    <Button disabled={disabled} component={RouterLink} to={modelElementHistoryPath(modelId, element.id)} startIcon={<HistoryIcon aria-hidden />} sx={{ minHeight: 44, alignSelf: 'flex-start' }}>
      History of this {kindNoun(element.kind)}
    </Button>
  );
}
