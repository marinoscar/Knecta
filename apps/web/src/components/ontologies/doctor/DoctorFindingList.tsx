import { Box, Button, Typography } from '@mui/material';
import type { DoctorFinding, DoctorFindingGroup } from '../../../services/ontologyDoctor';
import { DoctorFindingCard } from './DoctorFindingCard';
import type { DoctorTreatmentHandlers } from './DoctorTreatmentButton';
import { domainText, num } from './findingText';

export interface ConceptGroup {
  /** null: the whole ontology. */
  concept: string | null;
  domain: string | null;
  findings: DoctorFinding[];
}

/**
 * The loaded findings under their business concept. A finding of several
 * concepts is shown once, under its first. Groups keep the order of their
 * worst finding (the API orders by severity), so a further page only adds to
 * them; "Whole ontology" is last.
 */
export function groupByConcept(findings: DoctorFinding[], groups: DoctorFindingGroup[]): ConceptGroup[] {
  const domains = new Map(groups.map((g) => [g.concept, g.domain]));
  const byConcept = new Map<string | null, ConceptGroup>();
  for (const f of findings) {
    const concept = f.concepts[0] ?? null;
    const group = byConcept.get(concept) ?? { concept, domain: domains.get(concept) ?? null, findings: [] };
    group.findings.push(f);
    byConcept.set(concept, group);
  }
  const all = [...byConcept.values()];
  return [...all.filter((g) => g.concept !== null), ...all.filter((g) => g.concept === null)];
}

export interface DoctorFindingListProps extends DoctorTreatmentHandlers {
  findings: DoctorFinding[];
  /** Findings read so far, when some of them are listed elsewhere (the acknowledged ones). */
  loaded?: number;
  groups: DoctorFindingGroup[];
  total: number;
  loadingMore: boolean;
  onShowMore: () => void;
}

export function DoctorFindingList({ findings, loaded = findings.length, groups, total, loadingMore, onShowMore, ...handlers }: DoctorFindingListProps) {
  return (
    <Box sx={{ display: 'flex', flexDirection: 'column', gap: 2.5 }}>
      {groupByConcept(findings, groups).map((g) => (
        <Box component="section" key={g.concept ?? ''} aria-label={g.concept ?? 'Whole ontology'}>
          <Box sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'baseline', columnGap: 1, mb: 1 }}>
            <Typography variant="subtitle1" component="h3" sx={{ fontWeight: 600, overflowWrap: 'anywhere' }}>
              {g.concept ?? 'Whole ontology'}
            </Typography>
            <Typography variant="body2" color="text.secondary">
              {g.concept === null ? 'Not tied to one concept' : g.domain ? domainText(g.domain) : 'No domain'}
            </Typography>
          </Box>
          <Box sx={{ display: 'flex', flexDirection: 'column', gap: 1.5 }}>
            {g.findings.map((f) => (
              <DoctorFindingCard key={f.id} finding={f} groupConcept={g.concept} {...handlers} />
            ))}
          </Box>
        </Box>
      ))}
      {loaded < total && (
        <Box sx={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 1 }}>
          <Typography variant="body2" color="text.secondary">
            {num(loaded)} of {num(total)} findings{loaded > findings.length ? ', acknowledged ones included' : ''}
          </Typography>
          <Button variant="outlined" onClick={onShowMore} disabled={loadingMore} sx={{ minHeight: 44 }}>
            {loadingMore ? 'Loading…' : 'Show more'}
          </Button>
        </Box>
      )}
    </Box>
  );
}
