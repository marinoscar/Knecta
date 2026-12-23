import { Box, Card, Link, Typography } from '@mui/material';
import type { ReactNode } from 'react';
import { Link as RouterLink } from 'react-router-dom';
import { ShowAllList } from './ShowAllList';
import type { Impact, ImpactItem, ImpactTone } from './findingImpact';

const ROW = { display: 'grid', gridTemplateColumns: { xs: 'minmax(0, 1fr)', sm: '12rem minmax(0, 1fr)' }, columnGap: 2, borderTop: 1, borderColor: 'divider', py: 1.5 };

const COLOR: Record<ImpactTone, string> = { error: 'error.main', warning: 'warning.main', neutral: 'text.secondary' };

function Item({ item, own }: { item: ImpactItem; own: boolean }) {
  return (
    <Box component="li" sx={{ minWidth: 0, maxWidth: '100%', flexBasis: own ? '100%' : 'auto' }}>
      {/* The whole line is the target on a phone. */}
      <Box sx={{ display: 'flex', alignItems: 'center', minHeight: { xs: 44, sm: 28 } }}>
        {item.to ? (
          <Link component={RouterLink} to={item.to} variant="body2" sx={{ display: 'flex', alignItems: 'center', minWidth: { xs: 44, sm: 0 }, minHeight: 'inherit', overflowWrap: 'anywhere' }}>
            {item.text}
          </Link>
        ) : (
          <Typography variant="body2" sx={{ overflowWrap: 'anywhere' }}>
            {item.text}
          </Typography>
        )}
      </Box>
      {item.explained.map((sentence, i) => (
        <Typography key={i} variant="body2" color="text.secondary" sx={{ mb: 0.5, overflowWrap: 'anywhere' }}>
          {sentence}
        </Typography>
      ))}
    </Box>
  );
}

export interface DoctorImpactProps extends Impact {
  /** Said when no element is listed. */
  nothing: string;
  /** The last row: what happens to answers until the finding is treated. */
  untilTreated?: ReactNode;
}

/** "What it affects, layer by layer": one row per kind of element, each element a link to its own screen. */
export function DoctorImpact({ rows, others, nothing, untilTreated }: DoctorImpactProps) {
  return (
    <Card variant="outlined" component="section" aria-labelledby="doctor-impact" sx={{ p: { xs: 2, sm: 2.5 } }}>
      <Typography id="doctor-impact" variant="h6" component="h3" sx={{ mb: 1.5 }}>
        What it affects, layer by layer
      </Typography>
      {rows.length === 0 && (
        <Typography variant="body2" color="text.secondary">
          {nothing}
        </Typography>
      )}
      {rows.map((row) => (
        <Box key={row.list} data-impact={row.list} sx={ROW}>
          <Box sx={{ minWidth: 0, pt: { sm: 0.5 } }}>
            <Typography variant="body2" color="text.secondary">
              {/* The count stays with its word. */}
              {row.layer} · {row.what.replace(' ', '\u00a0')}
            </Typography>
            {row.state && (
              <Typography variant="body2" sx={{ color: COLOR[row.state.tone], fontWeight: 600 }}>
                {row.state.text.charAt(0).toUpperCase() + row.state.text.slice(1)}
              </Typography>
            )}
          </Box>
          <Box sx={{ minWidth: 0 }}>
            <ShowAllList
              items={row.items}
              what={row.what}
              label={`${row.layer}: ${row.what}`}
              sx={{ display: 'flex', flexWrap: 'wrap', columnGap: 2.5 }}
              render={(item) => <Item key={item.key} item={item} own={row.list === 'verifiedQueries' || item.explained.length > 0} />}
            />
          </Box>
        </Box>
      ))}
      {others.length > 0 && (
        <Box data-impact="others" sx={{ borderTop: 1, borderColor: 'divider', pt: 1.5 }}>
          <Typography variant="body2" color="text.secondary" sx={{ mb: 0.5 }}>
            Also explained by this finding
          </Typography>
          <ShowAllList
            items={others}
            what={`${others.length} findings`}
            label="Other findings explained by this one"
            sx={{ display: 'flex', flexDirection: 'column', gap: 1 }}
            render={(o) => (
              <Box component="li" key={o.id} sx={{ overflowWrap: 'anywhere' }}>
                <Typography variant="body2">{o.title}</Typography>
                <Typography variant="body2" color="text.secondary">
                  {o.sentence}
                </Typography>
              </Box>
            )}
          />
        </Box>
      )}
      {untilTreated && (
        <Box data-impact="untilTreated" sx={ROW}>
          <Typography variant="body2" color="text.secondary" sx={{ pt: { sm: 0.5 } }}>
            Data Agent, until treated
          </Typography>
          <Box sx={{ minWidth: 0, maxWidth: '80ch' }}>{untilTreated}</Box>
        </Box>
      )}
    </Card>
  );
}
