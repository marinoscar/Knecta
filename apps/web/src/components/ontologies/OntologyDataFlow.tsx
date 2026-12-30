/**
 * "How it fits together" on the ontology page (#1509): the four parts with one
 * of the person's concepts as the example, and where to change what. It reads
 * nothing before the page is drawn and nothing while it is hidden. The example
 * is picked in code and never holds a data value.
 */
import { useEffect, useState, type ReactNode } from 'react';
import { Box, Button, Typography } from '@mui/material';
import { getOntologyDataLink, getStarterQuestions } from '../../services/api';
import { getConcept, listConcepts, type ConceptDetail, type ConceptListRow } from '../../services/businessOntology';
import type { Ontology, OntologyDataLink } from '../../types';
import type { BusinessCounts } from '../../hooks/useBusinessCounts';
import { usePermissions } from '../../hooks/usePermissions';
import { DataFlow, FlowLink, type FlowKey, type FlowStep } from '../shell/DataFlow';
import { useDataFlowOpen } from '../shell/flowPrefs';
import { identifiedBy } from './business/conceptDetailModel';
import { CONNECT_DATA } from './connect/connectText';

export const HIDE_FLOW = 'Hide this';
export const SHOW_FLOW = 'Show how it fits together';
export const NOT_CONNECTED = 'Not connected yet';
export const NO_ACCESS_TO_IT = 'You have no access to it';

/** How many of the best candidates are read to find one with a key. */
const CANDIDATES = 4;

interface Example {
  concept: ConceptDetail;
  name: string;
}

const hasData = (c: ConceptListRow) => c.status === 'mapped' || c.status === 'partial';

/** A concept with data, with a key, with the most relationships; ties by name. */
export async function pickExample(ontologyId: string): Promise<Example | null> {
  const page = await listConcepts(ontologyId, { type: 'entity', sort: 'degree', pageSize: 100 });
  const candidates = page.items
    .filter(hasData)
    .sort((a, b) => b.linkCount - a.linkCount || a.name.localeCompare(b.name));
  let first: ConceptDetail | null = null;
  for (const row of candidates.slice(0, CANDIDATES)) {
    const detail = await getConcept(ontologyId, row.name);
    first ??= detail;
    if (identifiedBy(detail).length > 0) {
      first = detail;
      break;
    }
  }
  return first ? { concept: first, name: first.displayName || first.name } : null;
}

/** `{Contract} is held by {Supplier}` as the card reads it: "Is held by Supplier." */
function relationSentence(concept: ConceptDetail): string | null {
  const verbalization = concept.links?.find((l) => l.verbalizes[0])?.verbalizes[0];
  if (!verbalization) return null;
  const rest = verbalization
    .replace(/^\s*\{[^}]+\}\s*/, '')
    .replace(/\{([^}:]+)(?::[^}]+)?\}/g, '$1')
    .trim();
  return rest ? `${rest.charAt(0).toUpperCase()}${rest.slice(1)}.` : null;
}

const count = (n: number, word: string) => `${n.toLocaleString('en-US')} ${n === 1 ? word : `${word}s`}`;

const Name = ({ children }: { children: ReactNode }) => (
  <Typography variant="body2" sx={{ fontWeight: 600, m: 0 }}>
    {children}
  </Typography>
);
const Note = ({ children }: { children: ReactNode }) => (
  <Typography variant="caption" color="text.secondary" component="p" sx={{ m: 0 }}>
    {children}
  </Typography>
);
const Mono = ({ children }: { children: ReactNode }) => (
  <Box component="span" sx={{ fontFamily: 'monospace' }}>
    {children}
  </Box>
);

export interface OntologyDataFlowProps {
  ontology: Ontology;
  counts: BusinessCounts | null;
  canWrite: boolean;
  /** May connect concepts to data (writes the ontology and reads semantic models). */
  canConnect: boolean;
  /** Changes when the concepts or the data may have changed: everything is read again. */
  reloadKey: string;
  /** An ontology without a semantic model: opens the dialog that connects one. */
  onConnectData: () => void;
  /** Opens a concept to edit it, or the glossary without one. */
  onEditDefinition: (concept: string | null) => void;
}

export function OntologyDataFlow(props: OntologyDataFlowProps) {
  const [open, setOpen] = useDataFlowOpen();
  if (!open) {
    return (
      <Box sx={{ flex: 'none', mb: 1 }}>
        <Button onClick={() => setOpen(true)} sx={{ minHeight: { xs: 44, sm: 32 } }}>
          {SHOW_FLOW}
        </Button>
      </Box>
    );
  }
  return <Flow {...props} onHide={() => setOpen(false)} />;
}

function Flow({ ontology, counts, canWrite, canConnect, reloadKey, onConnectData, onEditDefinition, onHide }: OntologyDataFlowProps & { onHide: () => void }) {
  const { hasPermission } = usePermissions();
  const { id } = ontology;
  const noModel = ontology.semanticModelId === null;
  const hidden = !!ontology.semanticModel && 'hidden' in ontology.semanticModel;
  const ready = ontology.status === 'ready';
  const agentOn = ontology.dataAgentEnabled !== false;
  const canAskStarters = hasPermission('data_agent:read') && agentOn && ready;

  const [link, setLink] = useState<OntologyDataLink | null>(null);
  const [example, setExample] = useState<Example | null>(null);
  const [starter, setStarter] = useState<string | null>(null);

  useEffect(() => {
    let current = true;
    // What was read before stays until the new answer is in, so the cards do not jump.
    // A part that cannot be read leaves its card without an example.
    const read = <T,>(request: Promise<T>, put: (value: T) => void) =>
      void request.then((value) => current && put(value)).catch(() => undefined);
    if (!noModel) read(getOntologyDataLink(id), setLink);
    if (ready) read(pickExample(id), setExample);
    if (canAskStarters) read(getStarterQuestions(id), (s) => setStarter(s?.questions?.[0]?.text ?? null));
    return () => {
      current = false;
    };
  }, [id, noModel, ready, canAskStarters, reloadKey]);

  const model = link?.semanticModel && !link.semanticModel.hidden ? link.semanticModel : null;
  const sources = link?.sources ?? [];
  const connections = new Set(sources.map((s) => s.connectionName ?? s.key)).size;
  const tables = link?.tables ?? [];
  const exampleTable = tables.find((t) => example?.concept.sources?.some((s) => s.known && s.dataset === t.name));
  const exampleConnection = sources.find((s) => s.key === exampleTable?.sourceKey)?.connectionName;

  const missing = (): FlowStep => ({
    detail: noModel ? (
      <>
        <Note>{NOT_CONNECTED}</Note>
        {canConnect && ready && (
          <Button variant="outlined" size="small" onClick={onConnectData} sx={{ mt: 1, minHeight: { xs: 44, sm: 32 } }}>
            {CONNECT_DATA}
          </Button>
        )}
      </>
    ) : (
      <Note>{NO_ACCESS_TO_IT}</Note>
    ),
  });

  const described = example?.concept.document?.description;
  const definition = typeof described === 'string' ? described.trim() : '';
  const relation = example ? relationSentence(example.concept) : null;
  const question = starter ?? (example ? `What is a ${example.name}?` : null);

  const steps: Record<FlowKey, FlowStep> = {
    connection:
      noModel || hidden
        ? missing()
        : {
            example: exampleTable && exampleConnection && (
              <>
                <Name>{exampleConnection}</Name>
                <Note>
                  Holds the table <Mono>{exampleTable.name}</Mono>
                </Note>
              </>
            ),
            count: connections > 0 ? count(connections, 'connection') : undefined,
          },
    semanticModel:
      noModel || hidden
        ? missing()
        : {
            example: exampleTable && (
              <>
                <Name>
                  <Mono>{exampleTable.name}</Mono>
                </Name>
                <Note>
                  {count(exampleTable.fieldCount, 'field')}
                  {model ? ` in ${model.name}` : ''}
                </Note>
              </>
            ),
            count: link
              ? `${count(tables.length, 'table')}${connections > 0 ? ` from ${count(connections, 'connection')}` : ''}`
              : undefined,
          },
    ontology: {
      example: example && (
        <>
          <Name>{example.name}</Name>
          {(definition || relation) && (
            <Box sx={{ display: '-webkit-box', WebkitBoxOrient: 'vertical', WebkitLineClamp: 5, overflow: 'hidden' }}>
              <Note>
                {definition && `“${definition}” `}
                {relation}
              </Note>
            </Box>
          )}
        </>
      ),
      count: counts ? `${count(counts.total, 'concept')}, ${counts.withData.toLocaleString('en-US')} with data` : undefined,
    },
    dataAgent: {
      example: agentOn && question && (
        <>
          <Name>“{question}”</Name>
          {example && (
            <Note>
              Finds {example.name}
              {exampleTable && (
                <>
                  , reads <Mono>{exampleTable.name}</Mono>
                </>
              )}
            </Note>
          )}
        </>
      ),
      count: agentOn ? 'On for this ontology' : 'Off for this ontology',
    },
  };

  const changes: { what: string; action: string; to?: string; onClick?: () => void }[] = [
    {
      what: 'A definition, a new concept, or how two concepts relate',
      action: 'Edit this ontology',
      ...(canWrite && ready && { onClick: () => onEditDefinition(example?.concept.name ?? null) }),
    },
    {
      what: 'A table, a field, a join or a metric is missing or wrong',
      action: 'Open the semantic model',
      ...(model?.canEdit && hasPermission('semantic_models:read') && { to: `/semantic-models/${model.id}` }),
    },
    {
      what: 'Which table holds a concept',
      action: 'Connect concepts to data',
      ...(canConnect && ready && !hidden && (noModel ? { onClick: onConnectData } : { to: `/ontologies/${id}/connect` })),
    },
    {
      what: 'What the Data Agent answered, or how',
      action: 'Ask a question',
      ...(hasPermission('data_agent:write') && agentOn && ready && { to: '/agent' }),
    },
  ];

  return (
    <Box component="section" aria-labelledby="data-flow-title" data-testid="ontology-data-flow" sx={{ flex: 'none', mb: 3 }}>
      <Box sx={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 1, mb: 1.5 }}>
        <Typography id="data-flow-title" variant="subtitle1" component="h2" sx={{ fontWeight: 600, overflowWrap: 'anywhere' }}>
          {example ? `How it fits together, with ${example.name} as the example` : 'How it fits together'}
        </Typography>
        <Button size="small" onClick={onHide} sx={{ minHeight: { xs: 44, sm: 32 } }}>
          {HIDE_FLOW}
        </Button>
      </Box>

      <DataFlow size="full" current="ontology" steps={steps} />

      <Typography variant="subtitle1" component="h3" sx={{ fontWeight: 600, mt: 3, mb: 0.5 }}>
        What do you want to change?
      </Typography>
      <Box component="ul" sx={{ listStyle: 'none', m: 0, p: 0 }}>
        {changes.map((c) => (
          <Box
            component="li"
            key={c.action}
            sx={{ display: 'flex', flexDirection: { xs: 'column', sm: 'row' }, alignItems: { sm: 'center' }, columnGap: 2, py: 0.75, borderBottom: 1, borderColor: 'divider' }}
          >
            <Typography variant="body2" sx={{ flex: 1 }}>
              {c.what}
            </Typography>
            <Box sx={{ flexShrink: 0, minWidth: { sm: 220 }, typography: 'body2', ...(!c.to && !c.onClick && { color: 'text.secondary' }) }}>
              <FlowLink to={c.to} onClick={c.onClick}>
                {c.action}
              </FlowLink>
            </Box>
          </Box>
        ))}
      </Box>
    </Box>
  );
}
