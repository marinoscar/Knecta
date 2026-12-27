/**
 * The graph toolbar (BO.9): entry switch (Domains, Explore, Browse), search,
 * view switch (Business, Mapping, Physical), Fit, zoom, optional extra
 * actions (re-layout, join labels) and the count text. One toolbar for the
 * three views: each view owns its canvas and passes the actions that drive it.
 *
 * On a phone it collapses to the view switch, search, Fit and an overflow
 * menu; each switch takes a full row with equal buttons (44 px high), so the
 * toolbar wraps the same way at every phone width. Every button has an accessible name and a tooltip, and is reachable
 * by keyboard with the theme's focus ring.
 *
 * A view can add choices of its own (`choices`: the Overview's Arrange and
 * Show, #512): segmented switches on a wide screen, sections of the overflow
 * menu on a phone. An action marked `prominent` is an outlined button with
 * its label where there is room.
 *
 * Inside the graph panel the last button enters full screen (#467); in full
 * screen the same tools float over the canvas (`FullscreenToolbar`).
 */
import { useState } from 'react';
import type { ReactNode } from 'react';
import {
  Box,
  Button,
  Divider,
  IconButton,
  InputAdornment,
  ListItemIcon,
  ListItemText,
  Menu,
  MenuItem,
  TextField,
  ToggleButton,
  ToggleButtonGroup,
  Tooltip,
  Typography,
} from '@mui/material';
import type { SvgIconComponent } from '@mui/icons-material';
import {
  Add as ZoomInIcon,
  CenterFocusWeak as FitIcon,
  MoreVert as MoreIcon,
  Remove as ZoomOutIcon,
  Search as SearchIcon,
} from '@mui/icons-material';
import { useBreakpoint } from '../../../ui';
import { EnterFullscreenButton, FullscreenToolbar } from './FullscreenToolbar';
import { ChoiceSwitch, choiceMenuItems } from './ToolbarChoices';
import type { ToolbarChoice } from './ToolbarChoices';

export type { ToolbarChoice } from './ToolbarChoices';
import { useGraphFullscreenContext } from './graphFullscreen';

export type GraphViewMode = 'business' | 'mapping' | 'physical';
/** Where the Graph tab starts; `overview` (every concept as a dot) is reached from Explore or Domains (BO.12). */
export type GraphEntry = 'domains' | 'explore' | 'browse' | 'overview';
/** The entries on the entry switch. */
export const SWITCH_ENTRIES: GraphEntry[] = ['domains', 'explore', 'browse'];

export const VIEW_LABELS: Record<GraphViewMode, string> = { business: 'Business', mapping: 'Mapping', physical: 'Physical' };
export const ENTRY_LABELS: Record<GraphEntry, string> = { domains: 'Domains', explore: 'Explore', browse: 'Browse', overview: 'Overview' };

export interface ToolbarAction {
  key: string;
  label: string;
  Icon: SvgIconComponent;
  onClick: () => void;
  /** A toggle: shown pressed (aria-pressed) when true. */
  pressed?: boolean;
  disabled?: boolean;
  /** An outlined button with its label where there is room (a wide toolbar, full screen). */
  prominent?: boolean;
}

export interface GraphToolbarProps {
  view: GraphViewMode;
  onViewChange?: (view: GraphViewMode) => void;
  /** Views offered; default all three. */
  views?: GraphViewMode[];
  entry?: GraphEntry;
  onEntryChange?: (entry: GraphEntry) => void;
  /** Entries that are built; the others show disabled. Without `entry`, no entry switch. */
  availableEntries?: GraphEntry[];
  /** The search control; default an inert field (BO.12 wires search by meaning), null for none. */
  search?: ReactNode;
  /** Camera buttons; left out (a list view such as Browse) when absent. */
  onFit?: () => void;
  onZoomIn?: () => void;
  onZoomOut?: () => void;
  /** More buttons after zoom (re-layout, join labels). */
  actions?: ToolbarAction[];
  /** Choices of the view itself (the Overview's Arrange and Show). */
  choices?: ToolbarChoice[];
  countText?: string;
}

function InertSearch() {
  return (
    <TextField
      size="small"
      placeholder="Find a concept or KPI"
      disabled
      inputProps={{ 'aria-label': 'Find a concept or KPI' }}
      InputProps={{
        startAdornment: (
          <InputAdornment position="start">
            <SearchIcon fontSize="small" />
          </InputAdornment>
        ),
      }}
      sx={{ minWidth: { xs: 0, sm: 160 }, flex: { xs: '1 1 auto', md: '0 1 240px' } }}
    />
  );
}

function ToolButton({ action }: { action: ToolbarAction }) {
  if (action.prominent) {
    return (
      <Button
        size="small"
        variant="outlined"
        onClick={action.onClick}
        disabled={action.disabled}
        startIcon={<action.Icon fontSize="small" />}
        sx={{ textTransform: 'none', whiteSpace: 'nowrap', flex: 'none' }}
      >
        {action.label}
      </Button>
    );
  }
  return (
    <Tooltip title={action.label}>
      <span>
        <IconButton
          size="small"
          aria-label={action.label}
          aria-pressed={action.pressed === undefined ? undefined : action.pressed}
          onClick={action.onClick}
          disabled={action.disabled}
          color={action.pressed ? 'primary' : 'default'}
          sx={{ minWidth: { xs: 44, sm: 'auto' }, minHeight: { xs: 44, sm: 'auto' } }}
        >
          <action.Icon fontSize="small" />
        </IconButton>
      </span>
    </Tooltip>
  );
}

export function GraphToolbar({
  view,
  onViewChange,
  views = ['business', 'mapping', 'physical'],
  entry,
  onEntryChange,
  availableEntries = ['explore'],
  search,
  onFit,
  onZoomIn,
  onZoomOut,
  actions = [],
  choices = [],
  countText,
}: GraphToolbarProps) {
  const { isPhone } = useBreakpoint();
  const fullscreen = useGraphFullscreenContext();
  const [menuAnchor, setMenuAnchor] = useState<HTMLElement | null>(null);

  const fit: ToolbarAction | null = onFit ? { key: 'fit', label: 'Fit to screen', Icon: FitIcon, onClick: onFit } : null;
  const zoomIn: ToolbarAction | null = onZoomIn ? { key: 'zoom-in', label: 'Zoom in', Icon: ZoomInIcon, onClick: onZoomIn } : null;
  const zoomOut: ToolbarAction | null = onZoomOut ? { key: 'zoom-out', label: 'Zoom out', Icon: ZoomOutIcon, onClick: onZoomOut } : null;

  const entrySwitch = entry ? (
    <ToggleButtonGroup
      size="small"
      exclusive
      fullWidth={isPhone}
      value={entry}
      aria-label="Start from"
      onChange={(_e, value: GraphEntry | null) => value && onEntryChange?.(value)}
    >
      {SWITCH_ENTRIES.map((e) => (
        <ToggleButton key={e} value={e} disabled={!availableEntries.includes(e)} sx={{ px: { xs: 0.5, sm: 1.5 }, textTransform: 'none', minHeight: { xs: 44, sm: 'auto' } }}>
          {ENTRY_LABELS[e]}
        </ToggleButton>
      ))}
    </ToggleButtonGroup>
  ) : null;

  const viewSwitch = views.length > 1 && (
    <ToggleButtonGroup
      size="small"
      exclusive
      fullWidth={isPhone}
      value={view}
      aria-label="View"
      onChange={(_e, value: GraphViewMode | null) => value && onViewChange?.(value)}
    >
      {views.map((v) => (
        <ToggleButton key={v} value={v} sx={{ px: { xs: 0.5, sm: 1.5 }, textTransform: 'none', minHeight: { xs: 44, sm: 'auto' } }}>
          {VIEW_LABELS[v]}
        </ToggleButton>
      ))}
    </ToggleButtonGroup>
  );

  /** Only the view switch (a view that waits for data, #1229): nothing to see larger. */
  const switchOnly = search === null && !fit && actions.length === 0;
  if (fullscreen?.active) {
    const isZoom = (a: ToolbarAction) => a.key === 'relayout';
    return (
      <FullscreenToolbar
        isPhone={isPhone}
        entrySwitch={entrySwitch}
        search={search === undefined ? <InertSearch /> : search}
        viewSwitch={viewSwitch}
        actions={actions.filter((a) => !isZoom(a))}
        choices={choices}
        zoomActions={[zoomIn, zoomOut, fit, ...actions.filter(isZoom)].filter((a): a is ToolbarAction => a !== null)}
        countText={countText}
        entry={entry}
        entries={entry ? SWITCH_ENTRIES.map((e) => ({ value: e, label: ENTRY_LABELS[e], disabled: !availableEntries.includes(e) })) : []}
        onEntryChange={onEntryChange}
        view={view}
        views={views.map((v) => ({ value: v, label: VIEW_LABELS[v] }))}
        onViewChange={onViewChange}
      />
    );
  }

  const frame = {
    flex: 'none',
    display: 'flex',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: 1,
    px: 1.5,
    py: 1,
    borderBottom: 1,
    borderColor: 'divider',
    bgcolor: 'background.paper',
  } as const;

  if (isPhone) {
    const overflow = [zoomIn, zoomOut, ...actions].filter((a): a is ToolbarAction => a !== null);
    return (
      <Box role="toolbar" aria-label="Graph tools" sx={frame}>
        {entrySwitch}
        {viewSwitch}
        {!switchOnly && (
          <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.5, width: '100%' }}>
            {search === undefined ? <InertSearch /> : search}
            {fit && <ToolButton action={fit} />}
            {overflow.length > 0 && (
            <Tooltip title="More tools">
              <IconButton
                aria-label="More graph tools"
                aria-haspopup="menu"
                onClick={(e) => setMenuAnchor(e.currentTarget)}
                sx={{ minWidth: 44, minHeight: 44 }}
              >
                <MoreIcon fontSize="small" />
              </IconButton>
            </Tooltip>
            )}
            <EnterFullscreenButton />
          </Box>
        )}
        <Menu anchorEl={menuAnchor} open={!!menuAnchor} onClose={() => setMenuAnchor(null)}>
          {overflow.map((a) => (
            <MenuItem
              key={a.key}
              disabled={a.disabled}
              selected={a.pressed}
              onClick={() => {
                setMenuAnchor(null);
                a.onClick();
              }}
              sx={{ minHeight: 44 }}
            >
              <ListItemIcon>
                <a.Icon fontSize="small" />
              </ListItemIcon>
              <ListItemText>{a.label}</ListItemText>
            </MenuItem>
          ))}
          {choiceMenuItems(choices, () => setMenuAnchor(null))}
        </Menu>
        {countText && (
          <Typography variant="caption" color="text.secondary" sx={{ width: '100%' }}>
            {countText}
          </Typography>
        )}
      </Box>
    );
  }

  return (
    <Box role="toolbar" aria-label="Graph tools" sx={frame}>
      {entrySwitch}
      {search === undefined ? <InertSearch /> : search}
      {viewSwitch}
      {(fit || zoomIn || zoomOut || actions.length > 0) && <Divider orientation="vertical" flexItem sx={{ mx: 0.5 }} />}
      {fit && <ToolButton action={fit} />}
      {zoomIn && <ToolButton action={zoomIn} />}
      {zoomOut && <ToolButton action={zoomOut} />}
      {actions
        .filter((a) => !a.prominent)
        .map((a) => (
          <ToolButton key={a.key} action={a} />
        ))}
      {choices.map((choice) => (
        <ChoiceSwitch key={choice.key} choice={choice} />
      ))}
      {actions
        .filter((a) => a.prominent)
        .map((a) => (
          <ToolButton key={a.key} action={a} />
        ))}
      {countText && (
        <Typography variant="body2" color="text.secondary" aria-live="polite" sx={{ ml: 'auto', pl: 1, whiteSpace: 'nowrap' }}>
          {countText}
        </Typography>
      )}
      {fullscreen && !switchOnly && (
        <>
          {!countText && <Box sx={{ ml: 'auto' }} />}
          <Divider orientation="vertical" flexItem sx={{ mx: 0.5 }} />
          <EnterFullscreenButton />
        </>
      )}
    </Box>
  );
}
