import { useEffect, useState } from 'react';
import { Box, Button, Skeleton } from '@mui/material';
import { getStarterQuestions } from '../../services/api';
import type { StarterQuestion } from '../../types';

interface StarterQuestionsProps {
  ontologyId: string;
  /** Name of the ontology, for the accessible name of the list. */
  ontologyName: string;
  /** How many questions to show (the API returns at most six). */
  max?: number;
  /** Starts a new chat on the ontology and sends the question in Standard mode. */
  onAsk: (question: string) => void;
  disabled?: boolean;
}

/**
 * Questions this ontology can answer (DA4.22), built in code by the API:
 * verified query questions first, then templates over the model's metrics.
 * Suggestions are optional help: while loading it shows two skeleton rows,
 * and when there are none (switched off, unavailable or failed) it renders nothing.
 */
export function StarterQuestions({ ontologyId, ontologyName, max = 3, onAsk, disabled = false }: StarterQuestionsProps) {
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

  if (items === null) {
    return (
      <Box sx={{ display: 'flex', flexDirection: 'column', gap: 1 }} aria-hidden="true" data-testid="starter-questions-loading">
        <Skeleton variant="rounded" height={44} />
        <Skeleton variant="rounded" height={44} width="80%" />
      </Box>
    );
  }

  const shown = items.filter((q) => typeof q?.text === 'string' && q.text.trim().length > 0).slice(0, max);
  if (shown.length === 0) return null;

  return (
    <Box
      component="ul"
      aria-label={`Suggested questions for ${ontologyName}`}
      data-testid="starter-questions"
      sx={{ listStyle: 'none', m: 0, p: 0, display: 'flex', flexDirection: 'column', gap: 1 }}
    >
      {shown.map((q, i) => (
        <Box component="li" key={`${q.source}-${i}`}>
          <Button
            fullWidth
            variant="outlined"
            color="inherit"
            disabled={disabled}
            data-source={q.source}
            onClick={() => onAsk(q.text)}
            sx={{
              minHeight: 44,
              justifyContent: 'flex-start',
              textAlign: 'left',
              textTransform: 'none',
              borderRadius: 2,
              borderColor: 'divider',
              px: 1.5,
              '&:hover': { borderColor: 'primary.main', bgcolor: 'action.hover' },
            }}
          >
            {q.text}
          </Button>
        </Box>
      ))}
    </Box>
  );
}
