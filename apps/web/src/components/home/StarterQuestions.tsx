import { useEffect, useId, useState } from 'react';
import { Box, Button, Stack, Typography } from '@mui/material';
import { CheckCircleOutline as CheckIcon } from '@mui/icons-material';
import { getStarterQuestions } from '../../services/api';
import type { StarterQuestion } from '../../types';
import { useBreakpoint } from '../../ui';

/** Home shows at most this many (the API returns up to six). */
export const MAX_HOME_STARTER_QUESTIONS = 4;

interface StarterQuestionsProps {
  ontologyId: string;
  ontologyName: string;
  /** Puts the question in the composer. It never sends: the person still presses Ask. */
  onChoose: (question: string) => void;
  disabled?: boolean;
}

/**
 * Questions the selected ontology answers well (DA4.22, moved to home by HOME.10):
 * active verified queries' questions first, then templates over the model's metrics,
 * all built in code by `GET /api/data-agent/ontologies/:id/starter-questions`.
 * Optional help: while loading, when there are none (suggestions switched off), or
 * when the request fails (404, 409 for an ontology switched off) nothing is rendered.
 */
export function StarterQuestions({ ontologyId, ontologyName, onChoose, disabled = false }: StarterQuestionsProps) {
  const headingId = useId();
  // Two columns from `sm` up, one on a phone
  const { isPhone } = useBreakpoint();
  const [items, setItems] = useState<StarterQuestion[] | null>(null);

  useEffect(() => {
    let cancelled = false;
    setItems(null);
    getStarterQuestions(ontologyId)
      .then((res) => {
        if (!cancelled) setItems(Array.isArray(res?.questions) ? res.questions : []);
      })
      .catch(() => {
        if (!cancelled) setItems([]);
      });
    return () => {
      cancelled = true;
    };
  }, [ontologyId]);

  const shown = (items ?? [])
    .filter((q) => typeof q?.text === 'string' && q.text.trim().length > 0)
    .slice(0, MAX_HOME_STARTER_QUESTIONS);
  if (shown.length === 0) return null;

  return (
    <Stack component="section" spacing={1} aria-labelledby={headingId} data-testid="home-starter-questions">
      <Typography id={headingId} variant="subtitle2" component="h2" color="text.secondary">
        Questions {ontologyName} answers well
      </Typography>
      <Box
        component="ul"
        sx={{
          listStyle: 'none',
          m: 0,
          p: 0,
          display: 'grid',
          gridTemplateColumns: isPhone ? '1fr' : '1fr 1fr',
          gap: 1,
        }}
      >
        {shown.map((q, i) => {
          const verified = q.source === 'verified_query';
          return (
            <Box component="li" key={`${q.source}-${i}`} sx={{ minWidth: 0 }}>
              <Button
                fullWidth
                variant="outlined"
                color="inherit"
                disabled={disabled}
                data-source={q.source}
                onClick={() => onChoose(q.text)}
                sx={{
                  minHeight: 44,
                  height: '100%',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  gap: 1,
                  textAlign: 'left',
                  textTransform: 'none',
                  borderRadius: 2,
                  borderColor: 'divider',
                  px: 1.5,
                  '&:hover': { borderColor: 'primary.main', bgcolor: 'action.hover' },
                }}
              >
                <Box component="span" sx={{ minWidth: 0, overflowWrap: 'anywhere' }}>
                  {q.text}
                </Box>
                {verified && (
                  <Box
                    component="span"
                    sx={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: 0.5,
                      flex: 'none',
                      typography: 'caption',
                      color: 'success.main',
                    }}
                  >
                    <CheckIcon sx={{ fontSize: 16 }} aria-hidden />
                    Verified
                  </Box>
                )}
              </Button>
            </Box>
          );
        })}
      </Box>
    </Stack>
  );
}
