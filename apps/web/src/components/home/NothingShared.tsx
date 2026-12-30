import HubIcon from '@mui/icons-material/HubOutlined';

import { EmptyState } from '../../ui';

/** For a person who reaches no ontology and may not create one: what to do next (`docs/specs/ACCESS-CONTROL.md` §10). */
export function NothingShared() {
  return (
    <EmptyState
      Icon={HubIcon}
      title="Nothing has been shared with you yet"
      body="Ask a colleague who builds ontologies, or your Knecta administrator, to share one with you."
    />
  );
}
