/**
 * The Relationships tab of the concept drawer (BO.10): its own relationships,
 * then the inherited ones ("from <parent>"), each as its sentences with the
 * other concepts as links that recentre the graph, the multiplicity in words
 * and a Calculated tag. A concept with none says what that means.
 */
import { Box, Button, Paper, Typography } from '@mui/material';
import type { ConceptDetail, ConceptRelationshipView } from '../../../services/businessOntology';
import { multiplicityText, verbPhrase } from './businessGraphModel';
import { conceptLabel, inheritedLinks, isUnconnected, mentionedBy } from './conceptDetailModel';
import { ConceptLink, MappingStatusLabel, RelationshipSentence, SectionHeading, Tag } from './ConceptDrawerParts';

export interface RelationshipsProps {
  detail: ConceptDetail;
  onOpenConcept?: (name: string) => void;
  /** "Add a relationship in YAML" (shown with `ontologies:write`). */
  onAddRelationship?: () => void;
  /** "See concepts with a similar attribute". */
  onFindSimilar?: () => void;
}

/** "Not connected to any other concept", what it means, and what to do about it. */
export function UnconnectedNotice({ detail, onAddRelationship, onFindSimilar }: Omit<RelationshipsProps, 'onOpenConcept'>) {
  const hasAttributes = detail.attributes.length + detail.flags.length > 0;
  return (
    <Paper
      variant="outlined"
      role="note"
      aria-label="Not connected to any other concept"
      sx={{ p: 2, borderStyle: 'dashed', bgcolor: 'transparent' }}
    >
      <Typography variant="body2" color="text.secondary">
        <Box component="strong" sx={{ color: 'text.primary' }}>
          Not connected to any other concept.
        </Box>{' '}
        {hasAttributes ? 'It has attributes, but no relationship links it to another concept. ' : 'No relationship links it to another concept. '}
        People can still find and read it, but the Data Agent cannot combine it with other concepts until a relationship is declared.
      </Typography>
      <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 1, mt: 1.5 }}>
        {onAddRelationship && (
          <Button variant="outlined" size="small" onClick={onAddRelationship} sx={{ minHeight: { xs: 44, sm: 'auto' } }}>
            Add a relationship in YAML
          </Button>
        )}
        <Button variant="outlined" size="small" onClick={onFindSimilar} disabled={!onFindSimilar || !hasAttributes} sx={{ minHeight: { xs: 44, sm: 'auto' } }}>
          See concepts with a similar attribute
        </Button>
      </Box>
    </Paper>
  );
}

function RelationshipCard({
  rel,
  detail,
  owner,
  onOpenConcept,
}: {
  rel: ConceptRelationshipView;
  detail: ConceptDetail;
  owner: string;
  onOpenConcept?: (name: string) => void;
}) {
  const self = detail.name;
  const display = (name: string) => (name === self ? conceptLabel(detail) : name);
  const names = [owner, ...rel.concepts].map(display);
  const many = multiplicityText(rel.multiplicity, names, rel.verbalizes[0] ? verbPhrase(rel.verbalizes[0]) : rel.name);
  return (
    <Paper component="li" variant="outlined" data-relationship={rel.key} sx={{ p: 1.5, listStyle: 'none', minWidth: 0 }}>
      <Box sx={{ display: 'flex', alignItems: 'flex-start', gap: 1 }}>
        <Box sx={{ flex: 1, minWidth: 0 }}>
          {(rel.verbalizes.length > 0 ? rel.verbalizes : [`{${owner}} ${rel.name} ${rel.concepts.map((c) => `{${c}}`).join(' ')}`]).map((pattern) => (
            <Typography key={pattern} variant="body2" sx={{ overflowWrap: 'anywhere' }}>
              <RelationshipSentence pattern={pattern} self={self} displayName={display} onOpenConcept={onOpenConcept} />
            </Typography>
          ))}
          {many && (
            <Typography variant="caption" color="text.secondary" component="p" sx={{ mt: 0.5 }}>
              {many}
            </Typography>
          )}
        </Box>
        <Box sx={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-end', gap: 0.5, flex: 'none' }}>
          {rel.calculated ? <Tag label="Calculated" color="secondary" /> : <MappingStatusLabel status={rel.status} />}
          {owner !== self && <Tag label={`from ${owner}`} />}
        </Box>
      </Box>
    </Paper>
  );
}

function RelationshipList({ items, detail, onOpenConcept, label }: { items: Array<ConceptRelationshipView & { owner?: string }>; detail: ConceptDetail; onOpenConcept?: (name: string) => void; label: string }) {
  return (
    <Box component="ul" aria-label={label} sx={{ m: 0, p: 0, display: 'flex', flexDirection: 'column', gap: 1 }}>
      {items.map((rel) => (
        <RelationshipCard key={rel.key} rel={rel} detail={detail} owner={rel.owner ?? detail.name} onOpenConcept={onOpenConcept} />
      ))}
    </Box>
  );
}

export function ConceptRelationshipsTab({ detail, onOpenConcept, onAddRelationship, onFindSimilar }: RelationshipsProps) {
  const inherited = inheritedLinks(detail);
  const mentions = mentionedBy(detail);
  if (isUnconnected(detail)) {
    return <UnconnectedNotice detail={detail} onAddRelationship={onAddRelationship} onFindSimilar={onFindSimilar} />;
  }
  return (
    <Box>
      {detail.links.length > 0 && (
        <>
          <SectionHeading>Its own · {detail.links.length}</SectionHeading>
          <RelationshipList items={detail.links} detail={detail} onOpenConcept={onOpenConcept} label="Its own relationships" />
        </>
      )}
      {inherited.length > 0 && (
        <>
          <SectionHeading>Inherited · {inherited.length}</SectionHeading>
          <RelationshipList items={inherited} detail={detail} onOpenConcept={onOpenConcept} label="Inherited relationships" />
        </>
      )}
      {mentions.length > 0 && (
        <>
          <SectionHeading>Other concepts that mention it · {mentions.length}</SectionHeading>
          <Typography variant="body2" sx={{ overflowWrap: 'anywhere' }}>
            {mentions.map((name, i) => (
              <span key={name}>
                {i > 0 ? ' · ' : ''}
                <ConceptLink name={name} onOpen={onOpenConcept} />
              </span>
            ))}
          </Typography>
        </>
      )}
    </Box>
  );
}
