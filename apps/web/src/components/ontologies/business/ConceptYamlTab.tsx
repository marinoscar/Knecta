/**
 * The YAML tab of the concept drawer (BO.11): the concept as YAML, read-only
 * by default, with a scope switch ("This concept", "Whole ontology", "Its
 * mapping") and Copy. With `ontologies:write`, "Edit YAML" turns "This
 * concept" into the checked editor (`YamlDocumentEditor`); Save sends
 * `PUT /concepts/:name` with the concept version as If-Match.
 *
 * The whole ontology is read-only here: whole-document changes go through
 * import (the page's "Import business model").
 *
 * On a phone (below `sm`, BO.15) the tab is read-only for everyone: the
 * YAML, Copy and the drawer's Download stay, and "Edit on a larger screen" replaces Edit.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { dump } from 'js-yaml';
import { Box, Button, ToggleButton, ToggleButtonGroup, Tooltip, Typography } from '@mui/material';
import { ContentCopy as CopyIcon, EditOutlined as EditIcon } from '@mui/icons-material';
import {
  exportBusiness,
  getConcept,
  replaceConcept,
  validateBusiness,
  type BusinessProblem,
  type ConceptDetail,
  type ConceptMappingResponse,
  type ConceptWriteResult,
} from '../../../services/businessOntology';
import { CardSkeleton, ErrorBanner, YamlCodeEditor, useBreakpoint } from '../../../ui';
import { EditOnLargerScreen } from './ConceptDrawerParts';
import { YamlDocumentEditor } from './YamlDocumentEditor';

export type YamlScope = 'concept' | 'ontology' | 'mapping';

export interface ConceptYamlTabProps {
  ontologyId: string;
  detail: ConceptDetail;
  canWrite: boolean;
  /** True while the editor is open ("Edit YAML" in the header, or the tab's Edit). */
  editRequested?: boolean;
  /** Open (true) or close (false) the editor. */
  onEditRequestChange?: (editing: boolean) => void;
  /** The concept mapping, for the "Its mapping" scope (null while loading or none). */
  mapping?: ConceptMappingResponse | null;
  /** After a save: the message for the toast and the write result (rename, references rewritten). */
  onSaved?: (message: string, result: ConceptWriteResult) => void;
  /** Unsaved edits in the editor (the drawer asks before leaving them). */
  onDirtyChange?: (dirty: boolean) => void;
}

/** Touch targets of at least 44 px on a phone. */
const phoneTarget = { minHeight: { xs: 44, sm: 'auto' } } as const;
const phoneToggle = { minHeight: { xs: 44, sm: 'auto' }, px: { xs: 0.75, sm: '7px' }, textTransform: { xs: 'none', sm: 'uppercase' }, lineHeight: { xs: 1.2, sm: 1.75 } } as const;

const DUMP = { noRefs: true, lineWidth: -1 } as const;

/** A concept or mapping document as YAML text. */
export function toYaml(document: unknown): string {
  return dump(document, DUMP);
}

/** The toast after a concept save. */
export function savedMessage(result: ConceptWriteResult): string {
  const name = result.concept.displayName ?? result.concept.name;
  if (!result.renamedFrom) return `Saved ${name}.`;
  const others = result.rewritten?.length ?? 0;
  const touched = others === 0 ? 'no other concept referred to it' : `${others} other concept${others === 1 ? '' : 's'} updated`;
  return `Renamed ${result.renamedFrom} to ${result.concept.name}: ${touched}.`;
}

export function ConceptYamlTab({ ontologyId, detail, canWrite, editRequested, onEditRequestChange, mapping, onSaved, onDirtyChange }: ConceptYamlTabProps) {
  const { isPhone } = useBreakpoint();
  const editing = canWrite && !!editRequested && !isPhone;
  const [scope, setScope] = useState<YamlScope>('concept');
  const [ontologyText, setOntologyText] = useState<string | null>(null);
  const [ontologyError, setOntologyError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  // The version Save sends as If-Match: the detail's, or a fresher one after a 409.
  const version = useRef(detail.version);
  useEffect(() => {
    version.current = detail.version;
  }, [detail.version]);

  useEffect(() => {
    if (editing) setScope('concept');
  }, [editing]);

  // The whole ontology, fetched the first time it is asked for.
  useEffect(() => {
    if (scope !== 'ontology' || ontologyText !== null) return undefined;
    let cancelled = false;
    setOntologyError(null);
    exportBusiness(ontologyId, 'ontology', 'yaml')
      .then((file) => !cancelled && setOntologyText(file.text))
      .catch((err: unknown) => !cancelled && setOntologyError(err instanceof Error ? err.message : 'Failed to load the ontology'));
    return () => {
      cancelled = true;
    };
  }, [scope, ontologyText, ontologyId]);

  const conceptText = useMemo(() => toYaml(detail.document), [detail.document]);
  const mappingText = useMemo(() => (mapping?.mapping ? toYaml(mapping.mapping) : null), [mapping]);
  const shownText = scope === 'concept' ? conceptText : scope === 'mapping' ? mappingText : ontologyText;

  const handleCopy = async () => {
    if (shownText === null) return;
    try {
      await navigator.clipboard.writeText(shownText);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      setCopied(false);
    }
  };

  const validate = useCallback((doc: Record<string, unknown>) => validateBusiness(ontologyId, { concept: doc, originalName: detail.name }), [ontologyId, detail.name]);
  const isOwnProblem = useCallback(
    (p: BusinessProblem, doc: Record<string, unknown> | null) =>
      p.document === 'ontology' && p.concept !== undefined && (p.concept === detail.name || (typeof doc?.name === 'string' && p.concept === doc.name)),
    [detail.name],
  );
  const save = useCallback(
    async (doc: Record<string, unknown>) => {
      const result = await replaceConcept(ontologyId, detail.name, doc, version.current);
      const message = savedMessage(result);
      onEditRequestChange?.(false);
      onSaved?.(message, result);
      return message;
    },
    [ontologyId, detail.name, onSaved, onEditRequestChange],
  );
  const reload = useCallback(async () => {
    const fresh = await getConcept(ontologyId, detail.name);
    version.current = fresh.version;
    return toYaml(fresh.document);
  }, [ontologyId, detail.name]);

  if (editing) {
    return (
      <YamlDocumentEditor
        initialText={conceptText}
        title="Editing YAML"
        footnote="Saving changes the business model only. The data mapping is not touched."
        validate={validate}
        save={save}
        isOwnProblem={isOwnProblem}
        reload={reload}
        onCancel={() => onEditRequestChange?.(false)}
        onSaved={() => undefined}
        onDirtyChange={onDirtyChange}
        aria-label={`YAML of ${detail.name}`}
      />
    );
  }

  return (
    <Box>
      <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, mb: 1.5, flexWrap: 'wrap' }}>
        <ToggleButtonGroup
          size="small"
          exclusive
          value={scope}
          onChange={(_e, value: YamlScope | null) => value && setScope(value)}
          aria-label="What the YAML shows"
          fullWidth={isPhone}
          sx={{ flexWrap: { xs: 'nowrap', sm: 'wrap' }, width: { xs: '100%', sm: 'auto' } }}
        >
          <ToggleButton value="concept" sx={phoneToggle}>This concept</ToggleButton>
          <ToggleButton value="ontology" sx={phoneToggle}>Whole ontology</ToggleButton>
          <ToggleButton value="mapping" sx={phoneToggle}>Its mapping</ToggleButton>
        </ToggleButtonGroup>
        <Box sx={{ flex: 1 }} />
        {canWrite && isPhone && <EditOnLargerScreen />}
        {canWrite && !isPhone && scope === 'concept' && (
          <Button size="small" variant="outlined" startIcon={<EditIcon />} onClick={() => onEditRequestChange?.(true)}>
            Edit
          </Button>
        )}
        <Tooltip title={copied ? 'Copied' : 'Copy to the clipboard'}>
          <span>
            <Button size="small" variant="outlined" startIcon={<CopyIcon />} onClick={() => void handleCopy()} disabled={shownText === null} sx={phoneTarget}>
              {copied ? 'Copied' : 'Copy'}
            </Button>
          </span>
        </Tooltip>

      </Box>

      {scope === 'ontology' && (
        <Typography variant="body2" color="text.secondary" sx={{ mb: 1 }}>
          The whole ontology is read-only here. To change many concepts at once, import a document from the page&apos;s Import business model.
        </Typography>
      )}
      {scope === 'ontology' && ontologyError && <ErrorBanner error={ontologyError} onRetry={() => setOntologyText(null)} />}
      {scope === 'ontology' && !ontologyError && ontologyText === null && <CardSkeleton rows={4} />}
      {scope === 'mapping' && !mappingText && (
        <Typography variant="body2" color="text.secondary">
          {mapping === undefined || mapping === null ? 'Loading the mapping...' : 'This concept has no mapping yet: nothing says where its records come from.'}
        </Typography>
      )}
      {shownText !== null && <YamlCodeEditor value={shownText} maxHeight="64vh" aria-label="YAML" data-testid={`yaml-view-${scope}`} />}
    </Box>
  );
}
