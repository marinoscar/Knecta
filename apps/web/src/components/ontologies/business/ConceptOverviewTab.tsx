/**
 * The Overview tab of the concept drawer (BO.10): meaning first. The
 * description (clamped, expandable, scrolling), the facts grid, the first
 * attributes and rules, and the KPIs the semantic model measures on it.
 */
import type { ReactNode } from 'react';
import { Box, Chip, Link, Paper, Typography } from '@mui/material';
import type { ConceptDetail } from '../../../services/businessOntology';
import { AttributesTable } from './ConceptAttributesTab';
import { ConceptDescription } from './ConceptDescription';
import { Code, ConceptLink, MappingStatusLabel, SectionHeading } from './ConceptDrawerParts';
import { UnconnectedNotice } from './ConceptRelationshipsTab';
import { RuleList } from './ConceptRulesTab';
import {
  OVERVIEW_ATTRIBUTES,
  OVERVIEW_RULES,
  attributeLabel,
  conceptDescription,
  conceptIri,
  conceptRules,
  identifiedBy,
  isUnconnected,
  type ConceptTab,
  type ValueTypeInfo,
} from './conceptDetailModel';

function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <Box sx={{ minWidth: 0 }}>
      <Typography variant="caption" color="text.secondary" component="dt">
        {label}
      </Typography>
      <Typography variant="body2" component="dd" sx={{ m: 0, overflowWrap: 'anywhere' }}>
        {children}
      </Typography>
    </Box>
  );
}

export interface ConceptOverviewTabProps {
  detail: ConceptDetail;
  valueTypes: Record<string, ValueTypeInfo>;
  /** KPI names of the semantic model attached to this concept. */
  kpis?: string[];
  onOpenConcept?: (name: string) => void;
  onTabChange: (tab: ConceptTab) => void;
  onAddRelationship?: () => void;
  onFindSimilar?: () => void;
}

export function ConceptOverviewTab({ detail, valueTypes, kpis = [], onOpenConcept, onTabChange, onAddRelationship, onFindSimilar }: ConceptOverviewTabProps) {
  const description = conceptDescription(detail);
  const iri = conceptIri(detail);
  const members = [...detail.attributes, ...detail.flags];
  const byName = new Map(members.map((r) => [r.name, r]));
  const ids = identifiedBy(detail).map((n) => (byName.get(n) ? attributeLabel(byName.get(n)!, valueTypes) : n));
  const rules = conceptRules(detail);
  const dash = <Box component="span" sx={{ color: 'text.secondary' }}>—</Box>;

  return (
    <Box>
      <SectionHeading>Description</SectionHeading>
      {description ? (
        <ConceptDescription text={description} />
      ) : (
        <Typography variant="body2" color="text.secondary">
          No description yet.
        </Typography>
      )}

      <Paper variant="outlined" component="dl" aria-label="Facts" sx={{ p: 2, mt: 2, mb: 0, display: 'grid', gridTemplateColumns: { xs: '1fr 1fr', sm: 'repeat(3, minmax(0, 1fr))' }, gap: 2 }}>
        <Fact label="Name">
          <Code>{detail.name}</Code>
        </Fact>
        <Fact label="A kind of">
          {detail.kindOf.length > 0
            ? detail.kindOf.map((name, i) => (
                <span key={name}>
                  {i > 0 ? ', ' : ''}
                  <ConceptLink name={name} onOpen={onOpenConcept} />
                </span>
              ))
            : dash}
        </Fact>
        <Fact label="Identified by">{ids.length > 0 ? ids.join(', ') : dash}</Fact>
        <Fact label="Domain">{detail.domain ?? dash}</Fact>
        <Fact label="Also called">{detail.synonyms.length > 0 ? detail.synonyms.join(', ') : dash}</Fact>
        {iri ? (
          <Fact label="Same as">
            <Code>{iri}</Code>
          </Fact>
        ) : (
          <Fact label="Data">
            <MappingStatusLabel status={detail.status} calculated={detail.calculated} />
          </Fact>
        )}
      </Paper>

      {isUnconnected(detail) && (
        <>
          <SectionHeading>Relationships to other concepts · 0</SectionHeading>
          <UnconnectedNotice detail={detail} onAddRelationship={onAddRelationship} onFindSimilar={onFindSimilar} />
        </>
      )}

      {members.length > 0 && (
        <>
          <SectionHeading>
            Attributes · {Math.min(OVERVIEW_ATTRIBUTES, members.length)} of {members.length}
          </SectionHeading>
          <AttributesTable detail={detail} valueTypes={valueTypes} limit={OVERVIEW_ATTRIBUTES} />
          {members.length > OVERVIEW_ATTRIBUTES && (
            <Link component="button" type="button" onClick={() => onTabChange('attributes')} sx={{ mt: 1, typography: 'body2' }}>
              View all {members.length} attributes →
            </Link>
          )}
        </>
      )}

      {rules.length > 0 && (
        <>
          <SectionHeading>
            Rules · {Math.min(OVERVIEW_RULES, rules.length)} of {rules.length}
          </SectionHeading>
          <RuleList rules={rules.slice(0, OVERVIEW_RULES)} tag="Must hold" label="First rules" />
          {rules.length > OVERVIEW_RULES && (
            <Link component="button" type="button" onClick={() => onTabChange('rules')} sx={{ mt: 1, typography: 'body2' }}>
              View all {rules.length} rules →
            </Link>
          )}
        </>
      )}

      {kpis.length > 0 && (
        <>
          <SectionHeading>KPIs · {kpis.length} · from the semantic model</SectionHeading>
          <Box component="ul" aria-label="KPIs" sx={{ m: 0, p: 0, listStyle: 'none', display: 'flex', flexWrap: 'wrap', gap: 1 }}>
            {kpis.map((k) => (
              <li key={k}>
                <Chip label={k} variant="outlined" color="secondary" sx={{ maxWidth: '100%' }} />
              </li>
            ))}
          </Box>
        </>
      )}
    </Box>
  );
}
