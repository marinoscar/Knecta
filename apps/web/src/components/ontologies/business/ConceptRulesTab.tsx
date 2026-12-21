/**
 * The Rules tab of the concept drawer (BO.10): each `requires` entry of the
 * concept and of its relationships, the expression in monospace with a
 * "Must hold" tag, and the `derived_by` entries under "How it is
 * calculated". Rules are stored and shown, not yet checked against data.
 */
import { Alert, Box, Paper, Typography } from '@mui/material';
import { RuleOutlined as RulesIcon } from '@mui/icons-material';
import type { ConceptDetail } from '../../../services/businessOntology';
import { EmptyState } from '../../../ui';
import { conceptDerivations, conceptRules, type ConceptRule } from './conceptDetailModel';
import { Code, SectionHeading, Tag } from './ConceptDrawerParts';

export function RuleCard({ rule, tag }: { rule: ConceptRule; tag?: string }) {
  return (
    <Paper component="li" variant="outlined" sx={{ p: 1.5, listStyle: 'none', display: 'flex', alignItems: 'flex-start', gap: 1, minWidth: 0 }}>
      <Box sx={{ flex: 1, minWidth: 0 }}>
        {rule.relationship && (
          <Typography variant="caption" color="text.secondary" component="p">
            On <Code>{rule.relationship}</Code>
          </Typography>
        )}
        <Code block>{rule.expression}</Code>
      </Box>
      {tag && <Tag label={tag} />}
    </Paper>
  );
}

export function RuleList({ rules, tag, label }: { rules: ConceptRule[]; tag?: string; label: string }) {
  return (
    <Box component="ul" aria-label={label} sx={{ m: 0, p: 0, display: 'flex', flexDirection: 'column', gap: 1 }}>
      {rules.map((rule, i) => (
        <RuleCard key={`${rule.relationship ?? ''}:${i}`} rule={rule} tag={tag} />
      ))}
    </Box>
  );
}

export function ConceptRulesTab({ detail }: { detail: ConceptDetail }) {
  const rules = conceptRules(detail);
  const derivations = conceptDerivations(detail);
  return (
    <Box>
      <Alert severity="info" variant="outlined" sx={{ mb: 1 }}>
        Rules are stored and shown here. They are not yet checked against the data.
      </Alert>
      {rules.length === 0 && derivations.length === 0 && (
        <EmptyState Icon={RulesIcon} title="No rules" body="Nothing is declared that must hold for this concept or its relationships." />
      )}
      {rules.length > 0 && (
        <>
          <SectionHeading>Must hold · {rules.length}</SectionHeading>
          <RuleList rules={rules} tag="Must hold" label="Rules" />
        </>
      )}
      {derivations.length > 0 && (
        <>
          <SectionHeading>How it is calculated · {derivations.length}</SectionHeading>
          <RuleList rules={derivations} label="How it is calculated" />
        </>
      )}
    </Box>
  );
}
