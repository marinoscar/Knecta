// =============================================================================
// The settings hub: ONE component, every settings surface
// (ported from the Hexactra Console's `platform-web/settings/ui/SettingsHub`)
// =============================================================================
//
// A searchable, grouped view of a settings registry: a card grid from `sm` up,
// an iOS-style drill-down list below it. The admin hub (`/admin/settings`) and
// the per-user hub (`/settings`) are the same component with a different
// array. Nothing in this file names a surface.
//
// BREAKPOINT GATE: `isCompactWindow` is `down('sm')`, coupled with the shell's
// rail gate (`up('sm')`), the bottom bar and the app bar's drill-down. Below
// `sm` there is no rail, so the hub IS the navigation and the app bar shows
// the back arrow; if the two disagreed the user would get a back-arrow header
// above a card grid. Move them together or not at all.
// =============================================================================
import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  Box,
  Card,
  CardActionArea,
  CardContent,
  Chip,
  Grid,
  IconButton,
  InputAdornment,
  List,
  ListItemButton,
  ListItemIcon,
  ListItemText,
  TextField,
  Typography,
  useMediaQuery,
  useTheme,
} from '@mui/material';
import SearchIcon from '@mui/icons-material/Search';
import ClearIcon from '@mui/icons-material/Clear';
import ChevronRightIcon from '@mui/icons-material/ChevronRight';

import { PageContainer, PageHeader } from '../../ui';
import { visibleSettingsSections, type SettingsSectionDef } from './registry';
import { useCanSeeCard } from './useCanSeeCard';

export interface SettingsHubProps {
  sections: readonly SettingsSectionDef[];
  title: string;
  subtitle?: string;
}

/** The settings hub. */
export function SettingsHub({ sections, title, subtitle }: SettingsHubProps) {
  const navigate = useNavigate();
  const theme = useTheme();
  const can = useCanSeeCard();
  const [query, setQuery] = useState('');
  const isCompactWindow = useMediaQuery(theme.breakpoints.down('sm'));
  // The same helper the console rail uses, so the two cannot disagree. Sections
  // emptied by the permission gate or the search are dropped.
  const visibleSections = visibleSettingsSections(sections, can, query);
  const trimmedQuery = query.trim();

  return (
    <PageContainer>
      <PageHeader title={title} subtitle={subtitle} />
      <TextField
        value={query}
        onChange={(e) => setQuery(e.target.value)}
        size="small"
        placeholder="Search settings"
        // No debounce: this filters an in-memory array of a few items.
        sx={{ mb: 3, width: '100%', maxWidth: { xs: '100%', sm: 420 } }}
        // The placeholder is not a label, so the accessible name is explicit.
        inputProps={{ 'aria-label': 'Search settings' }}
        InputProps={{
          startAdornment: (
            <InputAdornment position="start">
              <SearchIcon fontSize="small" color="disabled" />
            </InputAdornment>
          ),
          // Only when there is something to clear: a permanent clear button is a dead tab stop.
          endAdornment: query ? (
            <InputAdornment position="end">
              <IconButton size="small" aria-label="Clear settings search" onClick={() => setQuery('')}>
                <ClearIcon fontSize="small" />
              </IconButton>
            </InputAdornment>
          ) : null,
        }}
      />

      {visibleSections.length === 0 && trimmedQuery !== '' && (
        <Typography variant="body2" color="text.secondary" role="status">
          No settings match “{trimmedQuery}”.
        </Typography>
      )}

      {visibleSections.map((section) => (
        <Box key={section.label} component="section" aria-label={section.label} sx={{ mb: 4 }}>
          <Typography
            variant="overline"
            component="h2"
            sx={{ display: 'block', mb: isCompactWindow ? 0.5 : 1.5, color: 'text.secondary', fontWeight: 600, letterSpacing: '0.1em' }}
          >
            {section.label}
          </Typography>
          {isCompactWindow ? (
            <List disablePadding>
              {section.cards.map((card) => {
                // A card without a path is as inert as a disabled one.
                const inert = card.disabled || !card.path;
                return (
                  <ListItemButton
                    key={card.title}
                    disabled={inert}
                    onClick={() => card.path && navigate(card.path)}
                    sx={{
                      borderRadius: 1,
                      minHeight: 48,
                      borderBottom: `1px solid ${theme.palette.divider}`,
                      // Matches the disabled card's 0.6: the same state at two widths.
                      '&.Mui-disabled': { opacity: 0.6 },
                    }}
                  >
                    <ListItemIcon sx={{ minWidth: 40, color: 'primary.main' }}>
                      <card.Icon fontSize="small" />
                    </ListItemIcon>
                    <ListItemText primary={card.title} />
                    {inert ? <Chip label="Coming soon" size="small" /> : <ChevronRightIcon fontSize="small" color="disabled" />}
                  </ListItemButton>
                );
              })}
            </List>
          ) : (
            <Grid container spacing={2}>
              {section.cards.map((card) => {
                const inert = card.disabled || !card.path;
                const body = (
                  <CardContent>
                    <card.Icon sx={{ fontSize: 40 }} color="primary" />
                    <Typography variant="subtitle1" component="h3" sx={{ fontWeight: 600, mt: 1 }}>
                      {card.title}
                    </Typography>
                    <Typography variant="body2" color="text.secondary" sx={{ mt: 0.5 }}>
                      {card.description}
                    </Typography>
                    {inert && <Chip label="Coming soon" size="small" sx={{ mt: 1 }} />}
                  </CardContent>
                );
                return (
                  <Grid item key={card.title} xs={12} sm={6} md={4}>
                    {inert ? (
                      <Card variant="outlined" aria-disabled="true" sx={{ height: '100%', opacity: 0.6, cursor: 'default' }}>
                        {body}
                      </Card>
                    ) : (
                      <Card variant="outlined" sx={{ height: '100%' }}>
                        <CardActionArea
                          onClick={() => card.path && navigate(card.path)}
                          sx={{ height: '100%', display: 'flex', flexDirection: 'column', alignItems: 'flex-start', justifyContent: 'flex-start' }}
                        >
                          {body}
                        </CardActionArea>
                      </Card>
                    )}
                  </Grid>
                );
              })}
            </Grid>
          )}
        </Box>
      ))}
    </PageContainer>
  );
}
