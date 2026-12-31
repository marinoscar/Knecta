/**
 * What an import takes from the ontologies of the model (OSL.9, #1512), said
 * in both import dialogs before the button. Nothing is changed in an ontology.
 */
import { useState } from 'react';
import { Alert, Box, Button, Link, Typography } from '@mui/material';
import { Link as RouterLink } from 'react-router-dom';
import { MAX_IMPACT_CONCEPTS, type ImpactConcept, type ImportImpact } from '../../../services/semanticModelInterchange';

/** How many concepts show before "Show n more concepts". */
export const FIRST_CONCEPTS = 5;

const n = (value: number) => value.toLocaleString('en-US');
const concepts = (count: number) => `${n(count)} concept${count === 1 ? '' : 's'}`;

/** Concepts that lose their data: those listed, and those that cannot be seen. */
export function affectedConcepts(impact: ImportImpact | undefined): number {
  return impact ? impact.concepts.length + impact.hidden.concepts : 0;
}

/** "2 concepts", or "200 or more concepts": the list stops there and no total comes with it. */
function affectedText(impact: ImportImpact): string {
  const total = affectedConcepts(impact);
  return impact.concepts.length >= MAX_IMPACT_CONCEPTS ? `${n(total)} or more concepts` : concepts(total);
}

/** The label of the button that imports, or null when no concept loses its data. */
export function affectLabel(impact: ImportImpact | undefined): string | null {
  return impact && affectedConcepts(impact) > 0 ? `Import and affect ${affectedText(impact)}` : null;
}

function Name({ children }: { children: string }) {
  return (
    <Box component="span" sx={{ fontFamily: 'monospace' }}>
      {children}
    </Box>
  );
}

function Sentence({ concept }: { concept: ImpactConcept }) {
  const { reason, table, renamedTo = '', displayName } = concept;
  switch (reason) {
    case 'table_removed':
      return (
        <>
          Its table <Name>{table}</Name> is removed. Questions about {displayName} can no longer be answered.
        </>
      );
    case 'table_renamed':
      return (
        <>
          Its table <Name>{table}</Name> is renamed. Connect {displayName} to <Name>{renamedTo}</Name> after you rebuild the ontology.
        </>
      );
    case 'field_removed':
      return (
        <>
          A field it uses in the table <Name>{table}</Name> is removed. Questions that need it can no longer be answered.
        </>
      );
    case 'field_renamed':
      return (
        <>
          A field it uses in the table <Name>{table}</Name> is renamed. Connect {displayName} to the field <Name>{renamedTo}</Name> after you rebuild the ontology.
        </>
      );
  }
}

/** "in the ontology Supplier management", said only when every concept of the box is known. */
function where(impact: ImportImpact): string {
  if (impact.concepts.length === 0) return ' in ontologies you cannot see';
  if (impact.hidden.concepts > 0 || impact.concepts.length >= MAX_IMPACT_CONCEPTS) return '';
  const names = new Map(impact.concepts.map((c) => [c.ontologyId, c.ontologyName]));
  return names.size === 1 ? ` in the ontology ${[...names.values()][0]}` : ` in ${n(names.size)} ontologies`;
}

export interface ImportImpactNoticeProps {
  impact: ImportImpact | undefined;
  /** A link to a concept leaves the dialog. */
  onNavigate?: () => void;
}

export function ImportImpactNotice({ impact, onNavigate }: ImportImpactNoticeProps) {
  const [all, setAll] = useState(false);
  const total = affectedConcepts(impact);
  if (!impact || total === 0) return null;
  const shown = all ? impact.concepts : impact.concepts.slice(0, FIRST_CONCEPTS);
  const more = impact.concepts.length - shown.length;
  const several = new Set(impact.concepts.map((c) => c.ontologyId)).size > 1;
  return (
    <Box component="section" aria-label="Concepts that lose their data">
      <Alert severity="warning" variant="outlined">
        <Box component="span" sx={{ fontWeight: 700 }}>
          {`${affectedText(impact)} ${total === 1 ? 'loses its' : 'lose their'} data`}
        </Box>
        {`${where(impact)}. ${total === 1 ? 'Its definition stays.' : 'Their definitions stay.'}`}
      </Alert>
      <Box component="ul" sx={{ listStyle: 'none', m: 0, p: 0 }}>
        {shown.map((c) => (
          <Box
            component="li"
            key={`${c.ontologyId} ${c.name}`}
            sx={{ display: 'grid', gridTemplateColumns: { xs: 'minmax(0, 1fr)', sm: '200px minmax(0, 1fr)' }, columnGap: 1.5, py: 0.5, borderBottom: 1, borderColor: 'divider' }}
          >
            <Box sx={{ minWidth: 0 }}>
              <Link
                component={RouterLink}
                to={`/ontologies/${c.ontologyId}?concept=${encodeURIComponent(c.name)}`}
                onClick={onNavigate}
                variant="body2"
                sx={{ display: 'inline-flex', alignItems: 'center', minHeight: 44, fontWeight: 600, overflowWrap: 'anywhere' }}
              >
                {c.displayName}
              </Link>
              {several && (
                <Typography variant="caption" color="text.secondary" component="p" sx={{ overflowWrap: 'anywhere' }}>
                  {c.ontologyName}
                </Typography>
              )}
            </Box>
            <Typography variant="body2" color="text.secondary" sx={{ alignSelf: 'center', overflowWrap: 'anywhere' }}>
              <Sentence concept={c} />
            </Typography>
          </Box>
        ))}
      </Box>
      {more > 0 && (
        <Button onClick={() => setAll(true)} sx={{ minHeight: 44 }}>
          {`Show ${n(more)} more concept${more === 1 ? '' : 's'}`}
        </Button>
      )}
      {impact.hidden.concepts > 0 && impact.concepts.length > 0 && (
        <Typography variant="body2" sx={{ mt: 1 }}>{`and ${concepts(impact.hidden.concepts)} in ontologies you cannot see`}</Typography>
      )}
      <Typography variant="body2" color="text.secondary" sx={{ mt: 1 }}>
        You can restore the current version from History.
      </Typography>
    </Box>
  );
}
