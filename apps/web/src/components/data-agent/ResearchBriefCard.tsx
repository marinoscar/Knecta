import { useId, type ReactNode } from 'react';
import { Box, Paper, Stack, Typography } from '@mui/material';
import { TravelExploreOutlined as BriefIcon } from '@mui/icons-material';
import { StatusChip } from '../../ui';
import { CONCEPT_STATUS_CHIP, NO_DATA_YET_HELP, type BriefView } from './researchView';

interface ResearchBriefCardProps {
  brief: BriefView;
  /** Inside the report the card has no border of its own. */
  embedded?: boolean;
  /** While the run streams the findings list names the sub-questions, so the card leaves them out. */
  hideSubQuestions?: boolean;
}

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <Box
      sx={{
        display: 'grid',
        gridTemplateColumns: { xs: '1fr', sm: '140px 1fr' },
        columnGap: 2,
        rowGap: 0.25,
        py: 0.75,
        alignItems: 'start',
      }}
    >
      <Typography variant="body2" color="text.secondary" component="dt">
        {label}
      </Typography>
      <Box component="dd" sx={{ m: 0, minWidth: 0 }}>
        {children}
      </Box>
    </Box>
  );
}

/**
 * The research brief (DA4.16, #349): how the question was read, the business
 * concepts with how much data each has mapped, the sub-questions, and the
 * concepts with no data yet. Shown when `research_brief` arrives and in the
 * report.
 */
export function ResearchBriefCard({ brief, embedded = false, hideSubQuestions = false }: ResearchBriefCardProps) {
  const titleId = useId();
  const content = (
    <>
      {!embedded && (
        <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, mb: 0.5 }}>
          <BriefIcon fontSize="small" color="primary" aria-hidden />
          <Typography id={titleId} variant="subtitle1" component="h3" sx={{ fontWeight: 600 }}>
            Research brief
          </Typography>
        </Box>
      )}
      <Box component="dl" sx={{ m: 0 }}>
        <Row label="Goal">
          <Typography variant="body2" sx={{ overflowWrap: 'anywhere' }}>
            {brief.interpretation}
          </Typography>
        </Row>
        {brief.concepts.length > 0 && (
          <Row label="Concepts">
            <Stack direction="row" useFlexGap flexWrap="wrap" gap={1} component="ul" sx={{ listStyle: 'none', m: 0, p: 0 }}>
              {brief.concepts.map((c) => {
                const chip = CONCEPT_STATUS_CHIP[c.status] ?? CONCEPT_STATUS_CHIP.none;
                return (
                  <Box
                    component="li"
                    key={c.name}
                    data-testid="brief-concept"
                    sx={{ display: 'inline-flex', alignItems: 'center', gap: 0.75, minWidth: 0 }}
                  >
                    <Typography variant="body2" component="span" sx={{ overflowWrap: 'anywhere' }}>
                      {c.displayName}
                    </Typography>
                    <StatusChip status={chip.status} label={chip.label} />
                  </Box>
                );
              })}
            </Stack>
          </Row>
        )}
        {brief.timeScope && (
          <Row label="Period">
            <Typography variant="body2">{brief.timeScope}</Typography>
          </Row>
        )}
        {brief.population && (
          <Row label="Population">
            <Typography variant="body2">{brief.population}</Typography>
          </Row>
        )}
        {!hideSubQuestions && brief.subQuestions.length > 0 && (
          <Row label="Sub-questions">
            <Box component="ol" sx={{ m: 0, pl: 2.5 }}>
              {brief.subQuestions.map((s, i) => (
                <Typography key={i} component="li" variant="body2" sx={{ mb: 0.25, overflowWrap: 'anywhere' }}>
                  {s.text}
                </Typography>
              ))}
            </Box>
          </Row>
        )}
        {brief.noData.length > 0 && (
          <Row label="No data yet">
            <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 1 }} data-testid="brief-no-data">
              {brief.noData.map((name) => (
                <StatusChip key={name} status="pending" label={`${name}: No data yet`} />
              ))}
            </Box>
            <Typography variant="caption" color="text.secondary" component="p" data-testid="brief-no-data-help" sx={{ mt: 0.5 }}>
              {NO_DATA_YET_HELP}
            </Typography>
          </Row>
        )}
      </Box>
    </>
  );

  if (embedded) return <Box data-testid="research-brief">{content}</Box>;
  return (
    <Paper
      variant="outlined"
      component="section"
      aria-labelledby={titleId}
      data-testid="research-brief"
      sx={{ mb: 2, px: { xs: 1.5, sm: 2.5 }, py: { xs: 1.5, sm: 2 }, borderRadius: 2 }}
    >
      {content}
    </Paper>
  );
}
