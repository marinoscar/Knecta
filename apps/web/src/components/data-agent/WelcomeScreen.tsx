import { useState, useEffect } from 'react';
import {
  Box,
  Typography,
  Card,
  CardActionArea,
  CardContent,
  Grid,
  useTheme,
  Skeleton,
  Button,
  alpha,
} from '@mui/material';
import {
  SmartToy as SmartToyIcon,
  AccountTree as AccountTreeIcon,
} from '@mui/icons-material';
import { Link } from 'react-router-dom';
import { getOntologies } from '../../services/api';
import { Ontology } from '../../types';
import { StarterQuestions } from './StarterQuestions';

/** Starter questions are fetched for the first cards only, so a long list does not fan out requests. */
const MAX_CARDS_WITH_QUESTIONS = 12;

interface WelcomeScreenProps {
  /**
   * Starts a chat on the ontology. With `initialQuestion` (a starter question),
   * the new chat sends it as its first question through the normal send path.
   */
  onOntologySelect: (ontologyId: string, ontologyName: string, initialQuestion?: string) => void | Promise<void>;
}

export function WelcomeScreen({ onOntologySelect }: WelcomeScreenProps) {
  const theme = useTheme();
  const [ontologies, setOntologies] = useState<Ontology[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [starting, setStarting] = useState(false);

  const start = async (ontologyId: string, ontologyName: string, initialQuestion?: string) => {
    if (starting) return;
    setStarting(true);
    try {
      await onOntologySelect(ontologyId, ontologyName, initialQuestion);
    } finally {
      setStarting(false);
    }
  };

  useEffect(() => {
    const fetchOntologies = async () => {
      setIsLoading(true);
      setError(null);
      try {
        // Only ontologies available in the Data Agent (switched-off ones take no new chats).
        const response = await getOntologies({ status: 'ready', dataAgentEnabled: true, pageSize: 100 });
        setOntologies(response.items.filter((o) => o.dataAgentEnabled !== false));
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Failed to load ontologies');
      } finally {
        setIsLoading(false);
      }
    };

    fetchOntologies();
  }, []);

  return (
    <Box
      sx={{
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        // Fills the page's content column and scrolls on its own; the inner box
        // centres with auto margins, so a long ontology list is never clipped at the top.
        flex: 1,
        minHeight: 0,
        overflowY: 'auto',
        p: { xs: 2, sm: 4 },
        bgcolor: theme.palette.mode === 'dark' ? 'background.default' : 'grey.50',
      }}
    >
      <Box
        sx={{
          textAlign: 'center',
          maxWidth: 900,
          mx: 'auto',
          my: 'auto',
          width: '100%',
        }}
      >
        <SmartToyIcon
          sx={{
            fontSize: 80,
            color: 'primary.main',
            mb: 2,
          }}
        />
        <Typography variant="h4" gutterBottom fontWeight="medium">
          Data Agent
        </Typography>
        <Typography variant="body1" color="text.secondary" sx={{ mb: 4 }}>
          Pick a question to start, or choose an ontology and ask your own
        </Typography>

        {isLoading ? (
          <Grid container spacing={2} sx={{ mt: 2 }} justifyContent="center">
            {[1, 2, 3, 4].map((i) => (
              <Grid item xs={12} sm={6} key={i}>
                <Skeleton
                  variant="rectangular"
                  height={140}
                  sx={{
                    borderRadius: 1,
                    bgcolor: theme.palette.mode === 'dark' ? alpha(theme.palette.common.white, 0.05) : 'grey.200',
                  }}
                />
              </Grid>
            ))}
          </Grid>
        ) : error ? (
          <Box
            sx={{
              mt: 4,
              p: 3,
              borderRadius: 2,
              border: 1,
              borderColor: 'error.main',
              bgcolor: alpha(theme.palette.error.main, 0.1),
            }}
          >
            <Typography color="error">{error}</Typography>
          </Box>
        ) : ontologies.length === 0 ? (
          <Box
            sx={{
              mt: 4,
              p: 6,
              borderRadius: 2,
              border: 1,
              borderColor: theme.palette.mode === 'dark' ? alpha(theme.palette.common.white, 0.12) : 'grey.300',
              bgcolor: theme.palette.mode === 'dark' ? alpha(theme.palette.common.white, 0.02) : 'background.paper',
            }}
          >
            <AccountTreeIcon
              sx={{
                fontSize: 64,
                color: theme.palette.mode === 'dark' ? alpha(theme.palette.common.white, 0.3) : 'grey.400',
                mb: 2,
              }}
            />
            <Typography variant="h6" gutterBottom color="text.primary">
              No ontologies available
            </Typography>
            <Typography variant="body2" color="text.secondary" sx={{ mb: 3 }}>
              Create an ontology from a semantic model to start chatting with your data
            </Typography>
            <Button
              variant="contained"
              component={Link}
              to="/ontologies"
              sx={{
                textTransform: 'none',
                px: 3,
                py: 1,
              }}
            >
              Go to Ontologies
            </Button>
          </Box>
        ) : (
          <Grid container spacing={2} sx={{ mt: 2 }} justifyContent="center">
            {ontologies.map((ontology, index) => {
              const counts = `${ontology.nodeCount} nodes · ${ontology.relationshipCount} links`;
              const secondary = ontology.semanticModel?.name ? `${ontology.semanticModel.name} · ${counts}` : counts;
              return (
                <Grid item xs={12} sm={ontologies.length === 1 ? 10 : 6} md={ontologies.length === 1 ? 8 : 4} key={ontology.id}>
                  <Card
                    data-testid={`ontology-card-${ontology.id}`}
                    sx={{
                      height: '100%',
                      display: 'flex',
                      flexDirection: 'column',
                      textAlign: 'left',
                      border: 1,
                      borderColor: theme.palette.mode === 'dark' ? alpha(theme.palette.common.white, 0.12) : 'grey.300',
                      bgcolor: theme.palette.mode === 'dark' ? alpha(theme.palette.common.white, 0.02) : 'background.paper',
                      transition: 'border-color 0.2s ease-in-out, box-shadow 0.2s ease-in-out',
                      '&:hover': {
                        borderColor: 'primary.main',
                        boxShadow: theme.palette.mode === 'dark'
                          ? `0 8px 24px ${alpha(theme.palette.primary.main, 0.2)}`
                          : 4,
                      },
                    }}
                  >
                    <CardActionArea
                      onClick={() => start(ontology.id, ontology.name)}
                      disabled={starting}
                      aria-label={`Start a chat on ${ontology.name}`}
                    >
                      <CardContent sx={{ p: 2.5, pb: 1.5 }}>
                        <Typography
                          variant="h6"
                          fontWeight="medium"
                          sx={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}
                        >
                          {ontology.name}
                        </Typography>
                        {ontology.description && (
                          <Typography
                            variant="body2"
                            color="text.secondary"
                            sx={{
                              mt: 0.5,
                              display: '-webkit-box',
                              WebkitLineClamp: 2,
                              WebkitBoxOrient: 'vertical',
                              overflow: 'hidden',
                            }}
                          >
                            {ontology.description}
                          </Typography>
                        )}
                        <Typography
                          variant="caption"
                          color="text.secondary"
                          data-testid="ontology-card-counts"
                          sx={{ display: 'block', mt: 1 }}
                        >
                          {secondary}
                        </Typography>
                      </CardContent>
                    </CardActionArea>
                    {index < MAX_CARDS_WITH_QUESTIONS && (
                      <Box sx={{ px: 2.5, pb: 2.5, pt: 0.5 }}>
                        <StarterQuestions
                          ontologyId={ontology.id}
                          ontologyName={ontology.name}
                          max={ontologies.length === 1 ? 6 : 3}
                          disabled={starting}
                          onAsk={(question) => start(ontology.id, ontology.name, question)}
                        />
                      </Box>
                    )}
                  </Card>
                </Grid>
              );
            })}
          </Grid>
        )}
      </Box>
    </Box>
  );
}
