import { useId, useState } from 'react';
import { Accordion, AccordionDetails, AccordionSummary, Box, Typography } from '@mui/material';
import { ExpandMore as ExpandMoreIcon, ManageSearchOutlined as ExplorationIcon } from '@mui/icons-material';
import { SqlBlock } from './EvidenceReceipt';
import { copyTextOf, describeQueryResult, queryDatasetsNote } from './executedQueries';
import { EXPLORATION_NOTE } from './investigation';
import type { ExplorationGroup } from './researchView';

/**
 * "Exploration (n)" (#860): the statements a Deep research sub-question ran to
 * look at the data before it answered, with what each looked at, its row count
 * and its SQL to copy. Closed by default and never part of the evidence.
 * Renders nothing without any.
 */
export function ExplorationList({ groups }: { groups: readonly ExplorationGroup[] }) {
  const [open, setOpen] = useState(false);
  const summaryId = useId();
  const detailsId = useId();
  const total = groups.reduce((sum, g) => sum + g.entries.length, 0);
  if (total === 0) return null;
  return (
    <Accordion
      expanded={open}
      onChange={(_, next) => setOpen(next)}
      disableGutters
      elevation={0}
      TransitionProps={{ unmountOnExit: true }}
      data-testid="exploration-list"
      // A click inside must not select the message in the list around it.
      onClick={(e) => e.stopPropagation()}
      sx={{ mt: 1.5, border: 1, borderColor: 'divider', borderRadius: 1, bgcolor: 'transparent', '&::before': { display: 'none' } }}
    >
      <AccordionSummary
        id={summaryId}
        aria-controls={detailsId}
        expandIcon={<ExpandMoreIcon />}
        sx={{ minHeight: 44, '& .MuiAccordionSummary-content': { my: 1, alignItems: 'center', gap: 1 } }}
      >
        <ExplorationIcon fontSize="small" color="action" aria-hidden />
        <Typography variant="subtitle2" component="span">
          Exploration ({total})
        </Typography>
      </AccordionSummary>
      <AccordionDetails id={detailsId} sx={{ pt: 0 }}>
        <Typography variant="body2" color="text.secondary">
          {EXPLORATION_NOTE}. The agent ran these to look at the data first.
        </Typography>
        <Box
          role="region"
          aria-label="Exploration queries"
          tabIndex={0}
          data-testid="exploration-scroll"
          sx={{
            maxHeight: 480,
            overflowY: 'auto',
            mt: 1,
            '&:focus-visible': { outline: 2, outlineColor: 'primary.main', outlineStyle: 'solid' },
          }}
        >
          {groups.map((g) => (
            <Box key={g.key} sx={{ '& + &': { mt: 2 } }}>
              {g.subQuestionText && (
                <Typography variant="body2" color="text.secondary" sx={{ overflowWrap: 'anywhere' }}>
                  {g.subQuestionText}
                </Typography>
              )}
              <Box component="ol" sx={{ listStyle: 'none', m: 0, p: 0 }}>
                {g.entries.map((q, i) => (
                  <Box component="li" key={q.key} data-testid="exploration-entry" sx={{ py: 1, minWidth: 0 }}>
                    <Typography variant="body2" sx={{ fontWeight: 500, overflowWrap: 'anywhere' }}>
                      {i + 1}. {q.label}
                    </Typography>
                    <SqlBlock
                      sql={copyTextOf(q)}
                      caption={describeQueryResult(q) || 'SQL'}
                      note={queryDatasetsNote(q.queryDatasets)}
                      name={q.label}
                    />
                    {q.error && (
                      <Typography variant="caption" color="error" sx={{ display: 'block', mt: 0.5, overflowWrap: 'anywhere' }}>
                        {q.error}
                      </Typography>
                    )}
                  </Box>
                ))}
              </Box>
            </Box>
          ))}
        </Box>
      </AccordionDetails>
    </Accordion>
  );
}
