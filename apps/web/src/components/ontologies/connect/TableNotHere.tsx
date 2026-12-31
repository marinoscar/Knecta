/**
 * The ways out when the table is not there (OSL.3): the three choices of a
 * concept without a table, and the line at the bottom of the chooser. Someone
 * who may not edit the semantic model is told whom to ask, and gets no link.
 */
import { Box, Button, Link, Typography } from '@mui/material';
import type { ReactNode } from 'react';
import { Link as RouterLink } from 'react-router-dom';

import type { OntologyDataLink } from '../../../types';
import { addDatasetForConceptLink } from '../../semantic-models/regeneration/regenerationLinks';
import { NO_TABLE, countOf } from './connectText';

type TableWay = { to: string; name: string } | { ask: string };

/** Where a missing table is added; null without a semantic model. */
function tableWay(link: OntologyDataLink, ontologyId: string, concept: string): TableWay | null {
  const model = link.semanticModel;
  if (!model) return null;
  if (model.hidden) return { ask: 'Ask a person who can edit the semantic model of this ontology.' };
  if (!model.canEdit) return { ask: `Ask a person who can edit the semantic model ${model.name}.` };
  return { to: addDatasetForConceptLink(model.id, ontologyId, concept), name: model.name };
}

function Choice({ title, text, action }: { title: string; text: string; action?: ReactNode }) {
  return (
    <Box component="li" sx={{ display: 'flex', flexDirection: { xs: 'column', sm: 'row' }, alignItems: { sm: 'center' }, gap: 1.5, py: 2, borderTop: 1, borderColor: 'divider', '&:first-of-type': { borderTop: 0 } }}>
      <Box sx={{ flex: { sm: 1 }, minWidth: 0 }}>
        <Typography component="h3" variant="subtitle1" sx={{ fontWeight: 600 }}>
          {title}
        </Typography>
        <Typography variant="body2" color="text.secondary" sx={{ overflowWrap: 'anywhere' }}>
          {text}
        </Typography>
      </Box>
      {action}
    </Box>
  );
}

const BUTTON = { minHeight: 44, width: { xs: '100%', sm: 'auto' }, flexShrink: 0 };

export interface NoTableChoicesProps {
  link: OntologyDataLink;
  ontologyId: string;
  concept: string;
  /** The person set the suggestion aside, so a table may well look like the concept. */
  setAside: boolean;
  disabled: boolean;
  onChoose: () => void;
}

export function NoTableChoices({ link, ontologyId, concept, setAside, disabled, onChoose }: NoTableChoicesProps) {
  const way = tableWay(link, ontologyId, concept);
  const count = link.tables.filter((t) => t.inGraph).length;
  return (
    <Box sx={{ mt: 1.5 }}>
      <Typography>{setAside ? NO_TABLE.setAside : NO_TABLE.lead}</Typography>
      <Box component="ul" sx={{ listStyle: 'none', m: 0, mt: 1, p: 0 }}>
        <Choice
          title={NO_TABLE.knowTitle}
          text={count === 1 ? 'Look at the one table of the model.' : `Look through the ${countOf(count, 'table')} of the model.`}
          action={
            <Button data-focus="table" variant="contained" disabled={disabled} aria-haspopup="dialog" onClick={onChoose} sx={BUTTON}>
              Choose a table
            </Button>
          }
        />
        {way && (
          <Choice
            title={NO_TABLE.missingTitle}
            text={'to' in way ? `Add it to the semantic model ${way.name}, rebuild this ontology, then come back. Your choices here are kept.` : way.ask}
            action={
              'to' in way ? (
                <Button component={RouterLink} to={way.to} variant="outlined" sx={BUTTON}>
                  {NO_TABLE.openModel}
                </Button>
              ) : undefined
            }
          />
        )}
        <Choice title={NO_TABLE.noDataTitle} text={NO_TABLE.noDataBody} />
      </Box>
    </Box>
  );
}

/** The same way out, at the bottom of the chooser. */
export function TableNotHereNote({ link, ontologyId, concept }: { link: OntologyDataLink; ontologyId: string; concept: string }) {
  const way = tableWay(link, ontologyId, concept);
  if (!way) return null;
  return (
    <Typography variant="body2" color="text.secondary" sx={{ overflowWrap: 'anywhere' }}>
      {NO_TABLE.notHere}{' '}
      {'to' in way ? (
        <Link component={RouterLink} to={way.to} sx={{ display: 'inline-flex', alignItems: 'center', minHeight: 44 }}>
          {NO_TABLE.addIt}
        </Link>
      ) : (
        way.ask
      )}
    </Typography>
  );
}
