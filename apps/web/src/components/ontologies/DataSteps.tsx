/**
 * The way from the business to an answer with data (#1507), on the Graph tab of
 * an ontology without a semantic model: four steps, and a button on the first
 * one that is not done.
 */
import { useId, type ReactNode } from 'react';
import { Box, Button, IconButton, Link, Paper, Typography } from '@mui/material';
import { CheckCircle as DoneIcon, Close as CloseIcon } from '@mui/icons-material';
import { visuallyHidden } from '@mui/utils';
import { Link as RouterLink } from 'react-router-dom';

import { DATA_GAPS_SECTION } from './data-gaps/dataGapPaths';
import { countOf } from './connect/connectText';

export const CHOOSE_MODEL = 'Choose a semantic model';

export interface DataStepsProps {
  concepts: number;
  /** Heading while there is no concept. */
  emptyTitle?: string;
  /** While there is no concept: what step 1 says, and the ways to add one. */
  describe?: { text: string; actions?: ReactNode };
  /** The person may connect a semantic model. */
  canConnect?: boolean;
  onChooseModel?: () => void;
  /** Named to a person who cannot connect one. */
  ownerName?: string | null;
  /** Given on a phone: the panel can be closed until the next visit. */
  onClose?: () => void;
}

interface Step {
  title: string;
  text: string;
  actions?: ReactNode;
}

export function DataSteps({ concepts, emptyTitle = 'No concepts yet', describe, canConnect, onChooseModel, ownerName, onClose }: DataStepsProps) {
  const titleId = useId();
  const described = concepts > 0;
  const who = ownerName ? ` Ask ${ownerName}, who owns this ontology.` : '';
  const steps: Step[] = [
    {
      title: 'Describe the business',
      text: described ? countOf(concepts, 'concept') : (describe?.text ?? 'Add the first concept of your business.'),
      actions: described ? undefined : describe?.actions,
    },
    {
      title: CHOOSE_MODEL,
      text:
        'One model for this ontology, and the choice is for good. The model itself can grow: you can add tables and connections to it later.' +
        (canConnect ? '' : ` Only a person who can edit this ontology and see semantic models can choose it.${who}`),
      actions:
        described && canConnect && onChooseModel ? (
          <Button variant="contained" onClick={onChooseModel} sx={{ minHeight: 44, width: { xs: '100%', sm: 'auto' } }}>
            {CHOOSE_MODEL}
          </Button>
        ) : undefined,
    },
    { title: 'Match each concept to a table', text: 'Knecta suggests the matches and a person confirms them. Your concepts and definitions stay as they are.' },
    { title: 'Ask about the numbers', text: 'The Data Agent answers from the data of the concepts you matched.' },
  ];
  const current = described ? 1 : 0;

  return (
    <Box data-testid="data-steps" sx={{ overflowWrap: 'anywhere' }}>
      <Paper component="section" variant="outlined" aria-labelledby={titleId} sx={{ px: { xs: 1.5, sm: 2.5 }, py: { xs: 1.5, sm: 2 } }}>
        <Box sx={{ display: 'flex', alignItems: 'flex-start', gap: 1 }}>
          <Box sx={{ flex: 1, minWidth: 0, pb: 1.5 }}>
            <Typography id={titleId} variant="h6" component="h2">
              {described ? 'Your concepts have meaning. They have no data yet.' : emptyTitle}
            </Typography>
            <Typography variant="body2" color="text.secondary" sx={{ maxWidth: 720 }}>
              You can ask what a concept means today. To ask for numbers, connect a semantic model: it describes the tables of your databases.
            </Typography>
          </Box>
          {onClose && (
            <IconButton aria-label="Close the steps" onClick={onClose} sx={{ width: 44, height: 44, mt: -0.5, mr: -0.5 }}>
              <CloseIcon />
            </IconButton>
          )}
        </Box>
        <Box component="ol" sx={{ listStyle: 'none', m: 0, p: 0 }}>
          {steps.map((step, index) => {
            const done = index === 0 && described;
            return (
              <Box
                component="li"
                key={step.title}
                aria-current={index === current ? 'step' : undefined}
                sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', columnGap: 1.5, rowGap: 1, py: 1.25, borderTop: 1, borderColor: 'divider' }}
              >
                <Box sx={{ width: 32, flex: 'none', display: 'flex', justifyContent: 'center', alignSelf: 'flex-start' }}>
                  {done ? (
                    <>
                      <DoneIcon color="success" sx={{ fontSize: 30 }} aria-hidden />
                      <Box component="span" sx={visuallyHidden}>
                        Done:
                      </Box>
                    </>
                  ) : (
                    <Box
                      aria-hidden
                      sx={{
                        width: 28,
                        height: 28,
                        borderRadius: '50%',
                        border: 2,
                        borderColor: index === current ? 'primary.main' : 'text.disabled',
                        color: index === current ? 'primary.main' : 'text.secondary',
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        typography: 'subtitle2',
                      }}
                    >
                      {index + 1}
                    </Box>
                  )}
                </Box>
                <Box sx={{ flex: '1 1 220px', minWidth: 0 }}>
                  <Typography variant="subtitle2" component="h3">
                    {step.title}
                  </Typography>
                  <Typography variant="body2" color="text.secondary" sx={{ maxWidth: 640 }}>
                    {step.text}
                  </Typography>
                </Box>
                {step.actions && (
                  <Box sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 1, flexBasis: { xs: '100%', md: index === 0 ? '100%' : 'auto' }, pl: { xs: 5.5, md: index === 0 ? 5.5 : 0 } }}>
                    {step.actions}
                  </Box>
                )}
              </Box>
            );
          })}
        </Box>
      </Paper>
      <Link component={RouterLink} to={`?section=${DATA_GAPS_SECTION}`} variant="body2" sx={{ display: 'inline-flex', alignItems: 'center', minHeight: 44 }}>
        See data gaps
      </Link>
    </Box>
  );
}
