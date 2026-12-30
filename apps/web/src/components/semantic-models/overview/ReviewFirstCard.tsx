/**
 * "Review first" on the Overview tab (#1350): the five elements whose review
 * matters most, in the order of the API, each with one line of where it comes
 * from and why it is here. A row opens its element; "Start the review" opens
 * the list the first one is in, for who may decide.
 */
import { useEffect, useMemo, useState } from 'react';
import { Box, Button, Card, CardContent, Link, Typography } from '@mui/material';
import { Link as RouterLink } from 'react-router-dom';
import { listElements, type ElementPage, type ModelElement } from '../../../services/semanticModelElements';
import { elementLink, elementTab } from '../../../services/semanticModelInterchange';
import { ErrorBanner, ListSkeleton } from '../../../ui';
import { joinText } from '../review/relationshipEvidence';
import { reviewLine } from '../review/reviewReasons';
import { useContextPartNames } from '../review/useContextPartNames';

const SHOWN = 5;

/** The Datasets tab reads a dataset and a field from the address, the other tabs an element. */
function linkOf(modelId: string, el: ModelElement): string {
  if (el.kind === 'dataset') return `/semantic-models/${modelId}/datasets?dataset=${encodeURIComponent(el.key)}`;
  if (el.kind === 'field' && el.dataset) return `/semantic-models/${modelId}/datasets?dataset=${encodeURIComponent(el.dataset)}&field=${encodeURIComponent(el.key)}`;
  return elementLink(modelId, el);
}

const titleOf = (el: ModelElement) => (el.kind === 'relationship' ? joinText(el) : el.kind === 'field' ? el.key : el.name);

export function ReviewFirstCard({ modelId, modelVersion, canWrite }: { modelId: string; modelVersion: number; canWrite: boolean }) {
  const [page, setPage] = useState<ElementPage | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let live = true;
    setError(null);
    listElements(modelId, { status: 'needs_review', sort: 'review', pageSize: SHOWN })
      .then((answer) => live && setPage(answer))
      .catch((err) => live && setError(err instanceof Error ? err.message : 'What to review first could not be loaded'));
    return () => {
      live = false;
    };
  }, [modelId, modelVersion, attempt]);

  const items = useMemo(() => (page?.items ?? []).slice(0, SHOWN), [page]);
  const names = useContextPartNames(modelId, useMemo(() => items.flatMap((i) => i.provenance ?? []), [items]));
  const first = items[0];

  return (
    <Card variant="outlined" component="section" aria-labelledby="review-first-heading">
      <CardContent>
        <Typography id="review-first-heading" variant="h6" component="h2" sx={{ mb: 1 }}>
          Review first
        </Typography>
        {error ? (
          <ErrorBanner error={error} onRetry={() => setAttempt((a) => a + 1)} />
        ) : !page || (first && names === undefined) ? (
          <ListSkeleton rows={3} />
        ) : !first ? (
          <Typography variant="body2" color="text.secondary">
            Nothing is waiting for a review.
          </Typography>
        ) : (
          <>
            <Box component="ul" aria-label="Review first" sx={{ listStyle: 'none', m: 0, p: 0 }}>
              {items.map((el) => {
                const line = reviewLine(el, names ?? null);
                return (
                  <Box component="li" key={el.id} sx={{ py: 1, borderTop: 1, borderColor: 'divider', '&:first-of-type': { borderTop: 0 } }}>
                    <Link
                      component={RouterLink}
                      to={linkOf(modelId, el)}
                      underline="hover"
                      variant="body2"
                      sx={{
                        display: 'flex',
                        alignItems: 'center',
                        minHeight: { xs: 44, md: 24 },
                        fontWeight: 600,
                        overflowWrap: 'anywhere',
                        ...(el.kind === 'metric' ? {} : { fontFamily: 'monospace' }),
                      }}
                    >
                      {titleOf(el)}
                    </Link>
                    {line && (
                      <Typography variant="body2" color="text.secondary" sx={{ overflowWrap: 'anywhere' }}>
                        {line}
                      </Typography>
                    )}
                  </Box>
                );
              })}
            </Box>
            {canWrite && (
              <Button component={RouterLink} to={`/semantic-models/${modelId}/${elementTab(first.kind)}`} variant="outlined" sx={{ mt: 1.5, minHeight: 44, width: { xs: '100%', sm: 'auto' } }}>
                Start the review
              </Button>
            )}
          </>
        )}
      </CardContent>
    </Card>
  );
}
