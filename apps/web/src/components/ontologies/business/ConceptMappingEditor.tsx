/**
 * "Edit mapping" of the Data tab (BO.11): the checked YAML editor on the
 * concept mapping. Save sends `PUT /concepts/:name/mapping` with the concept
 * version as If-Match. Unknown datasets or fields are warnings and do not
 * block; a mapping with neither list removes it.
 */
import { useCallback, useRef } from 'react';
import {
  getConceptMapping,
  putConceptMapping,
  validateBusiness,
  type BusinessProblem,
  type ConceptDetail,
  type ConceptMappingResponse,
} from '../../../services/businessOntology';
import { YamlDocumentEditor } from './YamlDocumentEditor';
import { toYaml } from './ConceptYamlTab';

export interface ConceptMappingEditorProps {
  ontologyId: string;
  detail: ConceptDetail;
  mapping: ConceptMappingResponse | null;
  onCancel: () => void;
  onSaved: (message: string) => void;
  onDirtyChange?: (dirty: boolean) => void;
}

/** The text to start from: the mapping, or an empty one to fill in. */
export function mappingText(name: string, mapping: ConceptMappingResponse | null): string {
  return toYaml(mapping?.mapping ?? { concept: name, object_mappings: [] });
}

export function ConceptMappingEditor({ ontologyId, detail, mapping, onCancel, onSaved, onDirtyChange }: ConceptMappingEditorProps) {
  const name = detail.name;
  const version = useRef(mapping?.version ?? detail.version);

  const validate = useCallback(
    (doc: Record<string, unknown>) => validateBusiness(ontologyId, { conceptMapping: { ...doc, concept: typeof doc.concept === 'string' ? doc.concept : name } }),
    [ontologyId, name],
  );
  const isOwnProblem = useCallback((p: BusinessProblem) => p.document === 'mapping' && p.concept === name, [name]);
  const save = useCallback(
    async (doc: Record<string, unknown>) => {
      const result = await putConceptMapping(ontologyId, name, doc, version.current);
      const warnings = result.warnings.filter((w) => w.concept === name).length;
      const message = result.mapping
        ? `Saved the mapping of ${name}${warnings > 0 ? ` (${warnings} warning${warnings === 1 ? '' : 's'})` : ''}.`
        : `Removed the mapping of ${name}.`;
      onSaved(message);
      return message;
    },
    [ontologyId, name, onSaved],
  );
  const reload = useCallback(async () => {
    const fresh = await getConceptMapping(ontologyId, name);
    version.current = fresh.version;
    return mappingText(name, fresh);
  }, [ontologyId, name]);

  return (
    <YamlDocumentEditor
      initialText={mappingText(name, mapping)}
      title="Editing the mapping"
      footnote="Saving changes the data mapping only. The business model is not touched."
      validate={validate}
      save={save}
      isOwnProblem={isOwnProblem}
      reload={reload}
      onCancel={onCancel}
      onSaved={() => undefined}
      onDirtyChange={onDirtyChange}
      aria-label={`Mapping YAML of ${name}`}
    />
  );
}
