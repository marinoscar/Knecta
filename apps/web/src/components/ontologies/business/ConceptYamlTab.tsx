/**
 * The YAML tab of the concept drawer. BO.10 leaves it a placeholder: BO.11
 * (#213) builds the YAML view (scopes "This concept", "Whole ontology",
 * "Its mapping"), the editor with live checks, and the downloads here.
 *
 * Its props are the contract BO.11 builds on: the ontology, the concept
 * detail (document and `version` for If-Match), whether the user may edit,
 * whether "Edit YAML" asked for the editor, and a callback after a save.
 */
import { DataObjectOutlined as YamlIcon } from '@mui/icons-material';
import type { ConceptDetail } from '../../../services/businessOntology';
import { EmptyState } from '../../../ui';

export interface ConceptYamlTabProps {
  ontologyId: string;
  detail: ConceptDetail;
  canWrite: boolean;
  /** True when the header's "Edit YAML" opened the tab (BO.11 starts the editor). */
  editRequested?: boolean;
  /** After a save: the drawer reloads the concept and the graph (BO.11). */
  onSaved?: () => void;
}

export function ConceptYamlTab(_props: ConceptYamlTabProps) {
  return (
    <EmptyState
      Icon={YamlIcon}
      title="The YAML view is on its way"
      body="Reading, editing and downloading this concept as YAML arrive in the next release. The other tabs show everything it holds."
    />
  );
}
