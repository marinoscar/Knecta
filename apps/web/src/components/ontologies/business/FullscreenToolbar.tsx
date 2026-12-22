/**
 * The graph toolbar in full screen (#467), drawn by `GraphToolbar` into the
 * full-screen frame: one floating row on top (ontology name, entry switch,
 * search, view switch, the view's own tools, "Exit full screen (Esc)") and
 * the zoom group at the bottom right (zoom, fit, re-arrange). A view's own
 * choices (the Overview's Arrange and Show, #512) are switches in the row and,
 * on a phone, sections of the view menu.
 *
 * On a phone the row holds a view menu (entry, view, auto-hide), a search
 * button that opens the field in the row, and exit; every target is 44 px.
 *
 * With auto-hide on, the row folds to a pill after a few idle seconds and
 * the zoom group fades; never while search, a menu or the drawer is open.
 */
import { useState } from 'react';
import type { ReactNode } from 'react';
import { createPortal } from 'react-dom';
import {
  Box,
  Button,
  Divider,
  IconButton,
  ListItemIcon,
  ListItemText,
  ListSubheader,
  Menu,
  MenuItem,
  Paper,
  Tooltip,
  Typography,
} from '@mui/material';
import {
  Check as CheckIcon,
  Close as CloseIcon,
  ExpandMore as ExpandIcon,
  Fullscreen as EnterIcon,
  FullscreenExit as ExitIcon,
  HubOutlined as OntologyIcon,
  Menu as ViewMenuIcon,
  MoreVert as MoreIcon,
  Search as SearchIcon,
} from '@mui/icons-material';
import type { GraphEntry, GraphViewMode, ToolbarAction } from './GraphToolbar';
import { ChoiceSwitch, choiceMenuItems } from './ToolbarChoices';
import type { ToolbarChoice } from './ToolbarChoices';
import { isTextTarget, useGraphFullscreenContext, useHoldTools } from './graphFullscreen';

export const ENTER_FULLSCREEN_LABEL = 'Full screen (F)';
export const EXIT_FULLSCREEN_LABEL = 'Exit full screen (Esc)';
export const AUTO_HIDE_LABEL = 'Fold the tools when idle';

interface Choice<T> {
  value: T;
  label: string;
  disabled?: boolean;
}

export interface FullscreenToolbarProps {
  isPhone: boolean;
  entrySwitch: ReactNode;
  search: ReactNode;
  viewSwitch: ReactNode;
  /** The view's own tools (show every concept, centre here, join labels). */
  actions: ToolbarAction[];
  /** The view's own choices (the Overview's Arrange and Show). */
  choices?: ToolbarChoice[];
  /** Zoom in, zoom out, fit, re-arrange. */
  zoomActions: ToolbarAction[];
  countText?: string;
  entry?: GraphEntry;
  entries: Choice<GraphEntry>[];
  onEntryChange?: (entry: GraphEntry) => void;
  view: GraphViewMode;
  views: Choice<GraphViewMode>[];
  onViewChange?: (view: GraphViewMode) => void;
}

function FloatingButton({ action, big }: { action: ToolbarAction; big?: boolean }) {
  if (action.prominent && !big) {
    return (
      <Button
        size="small"
        variant="outlined"
        onClick={action.onClick}
        disabled={action.disabled}
        startIcon={<action.Icon fontSize="small" />}
        sx={{ textTransform: 'none', whiteSpace: 'nowrap', flex: 'none', minHeight: 40 }}
      >
        {action.label}
      </Button>
    );
  }
  return (
    <Tooltip title={action.label} placement="left">
      <span>
        <IconButton
          size={big ? 'medium' : 'small'}
          aria-label={action.label}
          aria-pressed={action.pressed === undefined ? undefined : action.pressed}
          onClick={action.onClick}
          disabled={action.disabled}
          color={action.pressed ? 'primary' : 'default'}
          sx={{ minWidth: 44, minHeight: 44 }}
        >
          <action.Icon fontSize="small" />
        </IconButton>
      </span>
    </Tooltip>
  );
}

/** The button at the end of the normal toolbar that enters full screen. */
export function EnterFullscreenButton() {
  const fs = useGraphFullscreenContext();
  if (!fs) return null;
  return (
    <Tooltip title={ENTER_FULLSCREEN_LABEL}>
      <IconButton
        size="small"
        aria-label={ENTER_FULLSCREEN_LABEL}
        aria-keyshortcuts="F"
        onClick={fs.enter}
        sx={{ minWidth: { xs: 44, sm: 'auto' }, minHeight: { xs: 44, sm: 'auto' } }}
      >
        <EnterIcon fontSize="small" />
      </IconButton>
    </Tooltip>
  );
}

function ExitButton({ compact, onExit }: { compact: boolean; onExit: () => void }) {
  if (compact) {
    return (
      <Tooltip title={EXIT_FULLSCREEN_LABEL}>
        <IconButton aria-label={EXIT_FULLSCREEN_LABEL} aria-keyshortcuts="Escape" onClick={onExit} color="primary" sx={{ minWidth: 44, minHeight: 44, border: 1, borderColor: 'divider' }}>
          <ExitIcon />
        </IconButton>
      </Tooltip>
    );
  }
  return (
    <Tooltip title={EXIT_FULLSCREEN_LABEL}>
      <Button
        size="small"
        variant="outlined"
        aria-label={EXIT_FULLSCREEN_LABEL}
        aria-keyshortcuts="Escape"
        onClick={onExit}
        startIcon={<ExitIcon fontSize="small" />}
        sx={{ textTransform: 'none', whiteSpace: 'nowrap', flex: 'none' }}
      >
        Exit full screen
        <Box
          component="kbd"
          sx={{ ml: 1, px: 0.75, borderRadius: 0.5, border: 1, borderColor: 'divider', fontFamily: 'inherit', fontSize: '0.75rem', color: 'text.secondary' }}
        >
          Esc
        </Box>
      </Button>
    </Tooltip>
  );
}

export function FullscreenToolbar({
  isPhone,
  entrySwitch,
  search,
  viewSwitch,
  actions,
  choices = [],
  zoomActions,
  countText,
  entry,
  entries,
  onEntryChange,
  view,
  views,
  onViewChange,
}: FullscreenToolbarProps) {
  const fs = useGraphFullscreenContext();
  const [menuAnchor, setMenuAnchor] = useState<HTMLElement | null>(null);
  const [searchOpen, setSearchOpen] = useState(false);
  const [focusWithin, setFocusWithin] = useState(false);
  useHoldTools('toolbar-menu', !!menuAnchor);
  useHoldTools('toolbar-focus', focusWithin);
  useHoldTools('toolbar-search', searchOpen);
  if (!fs) return null;

  const closeMenu = () => setMenuAnchor(null);
  const pick = (fn: () => void) => () => {
    closeMenu();
    fn();
  };
  const entryLabel = entries.find((e) => e.value === entry)?.label;
  const viewLabel = views.find((v) => v.value === view)?.label ?? '';
  const where = [entryLabel, viewLabel].filter(Boolean).join(' · ');

  const autoHideItem = (
    <MenuItem
      role="menuitemcheckbox"
      aria-checked={fs.autoHide}
      onClick={pick(() => fs.setAutoHide(!fs.autoHide))}
      sx={{ minHeight: 44 }}
    >
      <ListItemIcon>{fs.autoHide && <CheckIcon fontSize="small" />}</ListItemIcon>
      <ListItemText>{AUTO_HIDE_LABEL}</ListItemText>
    </MenuItem>
  );

  const menu = (
    <Menu anchorEl={menuAnchor} open={!!menuAnchor} onClose={closeMenu} MenuListProps={{ 'aria-label': isPhone ? 'View menu' : 'More full-screen tools' }}>
      {isPhone && entries.length > 0 && <ListSubheader>Start from</ListSubheader>}
      {isPhone &&
        entries.map((e) => (
          <MenuItem key={e.value} disabled={e.disabled} selected={e.value === entry} onClick={pick(() => onEntryChange?.(e.value))} sx={{ minHeight: 44 }}>
            <ListItemText>{e.label}</ListItemText>
            {e.value === entry && <CheckIcon fontSize="small" color="primary" />}
          </MenuItem>
        ))}
      {isPhone &&
        actions.map((a) => (
          <MenuItem key={a.key} disabled={a.disabled} selected={a.pressed} onClick={pick(a.onClick)} sx={{ minHeight: 44 }}>
            <ListItemIcon>
              <a.Icon fontSize="small" />
            </ListItemIcon>
            <ListItemText>{a.label}</ListItemText>
          </MenuItem>
        ))}
      {isPhone && choiceMenuItems(choices, closeMenu)}
      {isPhone && views.length > 1 && <ListSubheader>View</ListSubheader>}
      {isPhone &&
        views.length > 1 &&
        views.map((v) => (
          <MenuItem key={v.value} selected={v.value === view} onClick={pick(() => onViewChange?.(v.value))} sx={{ minHeight: 44 }}>
            <ListItemText>{v.label}</ListItemText>
            {v.value === view && <CheckIcon fontSize="small" color="primary" />}
          </MenuItem>
        ))}
      {isPhone && <Divider />}
      {autoHideItem}
    </Menu>
  );

  const row = isPhone ? (
    <>
      {searchOpen ? (
        <>
          <Box sx={{ flex: '1 1 auto', minWidth: 0, display: 'flex' }}>{search}</Box>
          <IconButton aria-label="Close the search" onClick={() => setSearchOpen(false)} sx={{ minWidth: 44, minHeight: 44 }}>
            <CloseIcon />
          </IconButton>
        </>
      ) : (
        <>
          <Button
            aria-label={`View menu: ${where}`}
            aria-haspopup="menu"
            onClick={(e) => setMenuAnchor(e.currentTarget)}
            startIcon={<ViewMenuIcon />}
            endIcon={<ExpandIcon />}
            color="inherit"
            sx={{ flex: '1 1 auto', minWidth: 0, minHeight: 44, justifyContent: 'flex-start', textTransform: 'none' }}
          >
            <Box sx={{ minWidth: 0, textAlign: 'left' }}>
              <Typography variant="subtitle2" noWrap component="span" sx={{ display: 'block' }}>
                {entryLabel ?? viewLabel}
              </Typography>
              <Typography variant="caption" color="text.secondary" noWrap component="span" sx={{ display: 'block' }}>
                {[viewLabel, fs.ontologyName].filter(Boolean).join(' · ')}
              </Typography>
            </Box>
          </Button>
          {search && (
            <IconButton aria-label="Search" onClick={() => setSearchOpen(true)} sx={{ minWidth: 44, minHeight: 44 }}>
              <SearchIcon />
            </IconButton>
          )}
        </>
      )}
      <ExitButton compact onExit={fs.exit} />
    </>
  ) : (
    <>
      {fs.ontologyName && (
        <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, minWidth: 0, maxWidth: { sm: 160, lg: 240 }, flex: '0 1 auto' }}>
          <OntologyIcon fontSize="small" color="primary" aria-hidden />
          <Typography variant="subtitle2" noWrap title={fs.ontologyName}>
            {fs.ontologyName}
          </Typography>
        </Box>
      )}
      {entrySwitch}
      {search}
      {viewSwitch}
      {choices.map((choice) => (
        <ChoiceSwitch key={choice.key} choice={choice} />
      ))}
      {actions.map((a) => (
        <FloatingButton key={a.key} action={a} />
      ))}
      {countText && (
        <Typography variant="body2" color="text.secondary" aria-live="polite" sx={{ whiteSpace: 'nowrap', display: { xs: 'none', xl: 'block' } }}>
          {countText}
        </Typography>
      )}
      <Box sx={{ flex: '1 0 0', display: 'flex', justifyContent: 'flex-end', alignItems: 'center', gap: 1 }}>
      <Tooltip title="More full-screen tools">
        <IconButton aria-label="More full-screen tools" aria-haspopup="menu" onClick={(e) => setMenuAnchor(e.currentTarget)} sx={{ minWidth: 40, minHeight: 40 }}>
          <MoreIcon fontSize="small" />
        </IconButton>
      </Tooltip>
      <ExitButton compact={false} onExit={fs.exit} />
      </Box>
    </>
  );

  const toolbar = (
    <Box sx={{ position: 'relative' }}>
      <Paper
        role="toolbar"
        aria-label="Graph tools"
        aria-hidden={fs.folded || undefined}
        elevation={6}
        onFocus={(e) => setFocusWithin(isTextTarget(e.target))}
        onBlur={(e) => {
          if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setFocusWithin(false);
        }}
        sx={{
          display: 'flex',
          flexWrap: isPhone ? 'nowrap' : 'wrap',
          alignItems: 'center',
          gap: 1,
          px: { xs: 0.5, sm: 1.5 },
          py: { xs: 0.5, sm: 1 },
          border: 1,
          borderColor: 'divider',
          borderRadius: 2,
          // Folded: kept in the layout (nothing moves), out of sight and reach.
          visibility: fs.folded ? 'hidden' : 'visible',
        }}
      >
        {row}
      </Paper>
      {fs.folded && (
        <Paper
          elevation={6}
          data-testid="fullscreen-pill"
          sx={{
            position: 'absolute',
            top: 0,
            left: '50%',
            transform: 'translateX(-50%)',
            display: 'flex',
            alignItems: 'center',
            gap: 1,
            pl: 2,
            pr: 0.5,
            py: 0.5,
            border: 1,
            borderColor: 'divider',
            borderRadius: 999,
            maxWidth: '100%',
          }}
        >
          <OntologyIcon fontSize="small" color="primary" aria-hidden />
          {fs.ontologyName && (
            <Typography variant="subtitle2" noWrap>
              {fs.ontologyName}
            </Typography>
          )}
          <Typography variant="body2" color="text.secondary" noWrap sx={{ display: { xs: 'none', sm: 'block' } }}>
            {where}
          </Typography>
          <Tooltip title="Show the tools">
            <IconButton aria-label="Show the tools" onClick={fs.wake} sx={{ minWidth: 44, minHeight: 44 }}>
              <ExpandIcon />
            </IconButton>
          </Tooltip>
          <ExitButton compact onExit={fs.exit} />
        </Paper>
      )}
      {menu}
    </Box>
  );

  const zoom = zoomActions.length > 0 && (
    <Paper
      role="group"
      aria-label="Zoom"
      elevation={6}
      sx={{
        display: 'flex',
        flexDirection: 'column',
        p: 0.5,
        border: 1,
        borderColor: 'divider',
        borderRadius: 2,
        opacity: fs.folded ? 0.4 : 1,
        transition: (t) => t.transitions.create('opacity'),
        '&:hover, &:focus-within': { opacity: 1 },
      }}
    >
      {zoomActions.map((a) => (
        <FloatingButton key={a.key} action={a} big />
      ))}
    </Paper>
  );

  return (
    <>
      {fs.toolbarSlot && createPortal(toolbar, fs.toolbarSlot)}
      {fs.zoomSlot && zoom && createPortal(zoom, fs.zoomSlot)}
    </>
  );
}

export default FullscreenToolbar;
