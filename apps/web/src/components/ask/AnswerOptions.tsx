import { useId, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import {
  Box,
  Button,
  Chip,
  Divider,
  Drawer,
  IconButton,
  ListItemIcon,
  ListItemText,
  ListSubheader,
  Menu,
  MenuItem,
  MenuList,
  Switch,
  Tooltip,
  Typography,
} from '@mui/material';
import {
  Add as AddIcon,
  ArrowBack as ArrowBackIcon,
  Check as CheckIcon,
  ChevronRight as ChevronRightIcon,
  Close as CloseIcon,
  ExpandMore as ExpandMoreIcon,
} from '@mui/icons-material';
import type { AvailableModel } from '../../types';
import { useBreakpoint } from '../../ui';
import { groupByProvider } from './models';

export type AskMode = 'standard' | 'deep_research';

export const MODE_LABEL: Record<AskMode, string> = {
  standard: 'Standard',
  deep_research: 'Deep research',
};

export const MODE_DESCRIPTION: Record<AskMode, string> = {
  standard: 'A direct answer, usually in seconds',
  deep_research: 'A report with its evidence, takes a few minutes',
};

const MODES: AskMode[] = ['standard', 'deep_research'];

/** The models the person may use, and the one the next question goes to. */
export interface AskModels {
  models: AvailableModel[];
  selectedId: string | null;
  onChange: (model: AvailableModel) => void;
}

export interface AskWebSearch {
  checked: boolean;
  onToggle: () => void;
  disabled?: boolean;
  /** The model of the next question cannot search: the row shows off and says why. `checked` is left as it is. */
  unavailable?: boolean;
}

/** The model to name in the box, or null when there is nothing to choose (fewer than two models). */
function shownModel(choice: AskModels | undefined): AvailableModel | null {
  if (!choice || choice.models.length < 2) return null;
  return choice.models.find((m) => m.id === choice.selectedId) ?? choice.models.find((m) => m.isDefault) ?? choice.models[0];
}

const MENU_WIDTH = 392;
const MODEL_LIST_WIDTH = 340;
/** The least distance (px) to the edge of the window, and the gap between the menu and the list beside it. */
const WINDOW_MARGIN = 16;
const FLYOUT_GAP = 4;
/** The list of models takes at most this much of the window's height, then it scrolls. */
const MODEL_LIST_MAX_HEIGHT = '60vh';

const rowSx = { minHeight: { xs: 56, sm: 48 } } as const;
const iconButtonSx = { width: 44, height: 44 } as const;

function subheader(id: string, label: string) {
  return (
    <ListSubheader key={id} id={id} disableSticky role="presentation" sx={{ bgcolor: 'transparent', lineHeight: 1.4, py: 1, overflowWrap: 'anywhere' }}>
      {label}
    </ListSubheader>
  );
}

interface RadioRow {
  key: string;
  checked: boolean;
  primary: ReactNode;
  secondary: string | null;
  describedBy?: string;
  onClick: () => void;
}

function radioRow({ key, checked, primary, secondary, describedBy, onClick }: RadioRow) {
  return (
    <MenuItem
      key={key}
      role="menuitemradio"
      aria-checked={checked}
      aria-describedby={describedBy}
      selected={checked}
      autoFocus={checked}
      onClick={onClick}
      sx={{ ...rowSx, whiteSpace: 'normal' }}
    >
      <ListItemIcon>{checked ? <CheckIcon fontSize="small" /> : null}</ListItemIcon>
      <ListItemText primary={primary} secondary={secondary} sx={{ minWidth: 0, overflowWrap: 'anywhere' }} />
    </MenuItem>
  );
}

/** The chip on the platform's default model. */
export function DefaultModelChip() {
  return <Chip component="span" label="Default" size="small" variant="outlined" sx={{ height: 20, flex: 'none' }} />;
}

/** The list of models: the same beside the menu, under the model's name and in the phone's sheet. */
function modelRows(idPrefix: string, choice: AskModels, shown: AvailableModel, onChosen: () => void) {
  return groupByProvider(choice.models).flatMap((group) => {
    const headerId = `${idPrefix}-${group.id}`;
    return [
      subheader(headerId, group.name),
      ...group.models.map((model) =>
        radioRow({
          key: model.id,
          checked: model.id === shown.id,
          describedBy: headerId,
          primary: (
            <Box component="span" sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
              <Box component="span" sx={{ minWidth: 0 }}>
                {model.name}
              </Box>
              {model.isDefault && <DefaultModelChip />}
            </Box>
          ),
          secondary: model.description,
          onClick: () => {
            choice.onChange(model);
            onChosen();
          },
        }),
      ),
    ];
  });
}

interface UseAnswerOptionsProps {
  /** Absent: no answer mode to choose. */
  mode?: AskMode;
  onModeChange: (mode: AskMode) => void;
  models?: AskModels;
  webSearch?: AskWebSearch;
  disabled?: boolean;
  /** The docked composer sits at the bottom of the window: its menus open upwards. */
  openUp?: boolean;
}

/**
 * The plus button and the model's name in the question box (#1394). From `sm` up the plus opens a menu,
 * and its "Model" row a list beside it; on a phone both open one sheet, with the models on its second
 * page. A control with nothing to offer is null.
 */
export function useAnswerOptions({ mode, onModeChange, models: choice, webSearch, disabled = false, openUp = false }: UseAnswerOptionsProps) {
  const { isPhone } = useBreakpoint();
  const baseId = useId();
  const menuId = `${baseId}-menu`;
  const flyoutId = `${baseId}-flyout`;
  const listId = `${baseId}-list`;
  const sheetTitleId = `${baseId}-sheet`;
  const webReasonId = `${baseId}-web-reason`;
  const plusRef = useRef<HTMLButtonElement | null>(null);

  const [menuAnchor, setMenuAnchor] = useState<HTMLElement | null>(null);
  const [flyoutAnchor, setFlyoutAnchor] = useState<HTMLElement | null>(null);
  /** The window has no room beside the menu: the models take the menu's place. */
  const [modelsInMenu, setModelsInMenu] = useState(false);
  const [listAnchor, setListAnchor] = useState<HTMLElement | null>(null);
  const [sheetOpen, setSheetOpen] = useState(false);
  const [sheetPage, setSheetPage] = useState<'main' | 'model'>('main');

  const model = shownModel(choice);

  const close = () => {
    setMenuAnchor(null);
    setFlyoutAnchor(null);
    setListAnchor(null);
    setSheetOpen(false);
  };

  const openSheet = (page: 'main' | 'model') => {
    setSheetPage(page);
    setSheetOpen(true);
  };

  const openModels = (row: HTMLElement) => {
    if (isPhone) {
      setSheetPage('model');
      return;
    }
    const room = window.innerWidth - row.getBoundingClientRect().right;
    if (room >= MODEL_LIST_WIDTH + FLYOUT_GAP + WINDOW_MARGIN) setFlyoutAnchor(row);
    else setModelsInMenu(true);
  };

  const mainRows: ReactNode[] = [];
  if (mode !== undefined) {
    const headerId = `${baseId}-how`;
    mainRows.push(
      subheader(headerId, 'How to answer'),
      ...MODES.map((m) =>
        radioRow({
          key: m,
          checked: m === mode,
          primary: MODE_LABEL[m],
          secondary: MODE_DESCRIPTION[m],
          describedBy: headerId,
          onClick: () => {
            onModeChange(m);
            close();
          },
        }),
      ),
    );
  }
  if (model) {
    if (mainRows.length > 0) mainRows.push(<Divider key="model-divider" component="li" />);
    mainRows.push(
      <MenuItem
        key="model"
        aria-haspopup="menu"
        aria-expanded={isPhone ? undefined : !!flyoutAnchor}
        aria-controls={flyoutAnchor ? flyoutId : undefined}
        onClick={(e) => openModels(e.currentTarget)}
        onKeyDown={(e: KeyboardEvent<HTMLElement>) => {
          if (e.key !== 'ArrowRight') return;
          e.preventDefault();
          openModels(e.currentTarget);
        }}
        sx={{ ...rowSx, gap: 1, ...(flyoutAnchor ? { bgcolor: 'action.hover' } : {}) }}
      >
        <ListItemText primary="Model" sx={{ flex: 'none' }} />
        <Typography component="span" variant="body2" color="text.secondary" noWrap sx={{ flex: 1, minWidth: 0, textAlign: 'right' }}>
          {model.name}
        </Typography>
        <ChevronRightIcon fontSize="small" sx={{ color: 'text.secondary', mr: -0.5 }} />
      </MenuItem>,
    );
  }
  if (webSearch) {
    if (mainRows.length > 0) mainRows.push(<Divider key="web-divider" component="li" />);
    const unavailable = !!webSearch.unavailable;
    const checked = !unavailable && webSearch.checked;
    const off = unavailable || !!webSearch.disabled;
    mainRows.push(
      <MenuItem
        key="web"
        role="menuitemcheckbox"
        aria-checked={checked}
        aria-label="Web search"
        aria-describedby={unavailable ? webReasonId : undefined}
        disabled={off}
        onClick={webSearch.onToggle}
        // The reason stays readable: only the name of a row that cannot be used is greyed.
        sx={{ ...rowSx, ...(unavailable ? { whiteSpace: 'normal', '&.Mui-disabled': { opacity: 1 } } : {}) }}
      >
        <ListItemText
          primary="Web search"
          secondary={unavailable ? 'Not available for this model' : null}
          primaryTypographyProps={unavailable ? { color: 'text.disabled' } : undefined}
          secondaryTypographyProps={{ id: webReasonId }}
        />
        {/* The row is the control; the switch only shows its state, so nothing can reach it. */}
        <Box component="span" {...{ inert: '' }} sx={{ display: 'inline-flex', pointerEvents: 'none' }}>
          <Switch edge="end" checked={checked} disabled={off} inputProps={{ 'aria-hidden': true, tabIndex: -1 }} readOnly />
        </Box>
      </MenuItem>,
    );
  }

  // A row that says why it cannot be used is reached with the arrow keys too.
  const disabledItemsFocusable = !!webSearch?.unavailable;

  const anchorSide = openUp ? 'top' : 'bottom';
  const paperSide = openUp ? 'bottom' : 'top';

  const plusControl =
    mainRows.length > 0 ? (
      <>
        <Tooltip title="Answer options">
          <Box component="span" sx={{ display: 'inline-flex', flex: 'none' }}>
            <IconButton
              ref={plusRef}
              aria-label="Answer options"
              aria-haspopup={isPhone ? 'dialog' : 'menu'}
              aria-expanded={!!menuAnchor || sheetOpen}
              aria-controls={menuAnchor ? menuId : undefined}
              onClick={(e) => {
                if (isPhone) {
                  openSheet('main');
                  return;
                }
                setModelsInMenu(false);
                setMenuAnchor(e.currentTarget);
              }}
              disabled={disabled}
              data-testid="ask-options"
              sx={{ width: { xs: 44, sm: 36 }, height: { xs: 44, sm: 36 }, border: 1, borderColor: 'divider', borderRadius: 1, color: 'text.primary' }}
            >
              <AddIcon fontSize="small" />
            </IconButton>
          </Box>
        </Tooltip>
        {/* Before the menu: when both close, the focus goes back to the row and then to the plus. */}
        {choice && model && (
          <Menu
            id={flyoutId}
            anchorEl={flyoutAnchor}
            open={!!flyoutAnchor}
            onClose={(_e, reason) => {
              // Escape goes back to the menu; a click elsewhere closes both.
              if (reason === 'backdropClick') close();
              else setFlyoutAnchor(null);
            }}
            onKeyDown={(e: KeyboardEvent) => {
              if (e.key === 'ArrowLeft') setFlyoutAnchor(null);
            }}
            disableScrollLock
            anchorOrigin={{ vertical: 'top', horizontal: 'right' }}
            transformOrigin={{ vertical: 'top', horizontal: 'left' }}
            marginThreshold={WINDOW_MARGIN}
            MenuListProps={{ 'aria-label': 'Model', dense: true }}
            slotProps={{ paper: { sx: { width: MODEL_LIST_WIDTH, maxHeight: MODEL_LIST_MAX_HEIGHT, ml: `${FLYOUT_GAP}px`, mt: -1 } } }}
          >
            {modelRows(flyoutId, choice, model, close)}
          </Menu>
        )}
        <Menu
          id={menuId}
          anchorEl={menuAnchor}
          open={!!menuAnchor}
          onClose={(_e, reason) => {
            // Escape on the models that took the menu's place goes back to it.
            if (modelsInMenu && reason === 'escapeKeyDown') setModelsInMenu(false);
            else close();
          }}
          onKeyDown={(e: KeyboardEvent) => {
            if (modelsInMenu && e.key === 'ArrowLeft') setModelsInMenu(false);
          }}
          disableScrollLock
          anchorOrigin={{ vertical: anchorSide, horizontal: 'left' }}
          transformOrigin={{ vertical: paperSide, horizontal: 'left' }}
          MenuListProps={{ 'aria-label': modelsInMenu ? 'Model' : 'Answer options', dense: true, disabledItemsFocusable }}
          slotProps={{
            paper: {
              sx: { width: modelsInMenu ? MODEL_LIST_WIDTH : MENU_WIDTH, maxWidth: 'calc(100vw - 32px)', ...(modelsInMenu ? { maxHeight: MODEL_LIST_MAX_HEIGHT } : {}) },
            },
          }}
        >
          {modelsInMenu && choice && model ? modelRows(menuId, choice, model, close) : mainRows}
        </Menu>
        <Drawer
          anchor="bottom"
          open={sheetOpen}
          onClose={close}
          PaperProps={{
            role: 'dialog',
            'aria-modal': true,
            'aria-labelledby': sheetTitleId,
            sx: { borderTopLeftRadius: 16, borderTopRightRadius: 16, maxHeight: '80vh', pb: 'env(safe-area-inset-bottom)' },
          }}
        >
          <Box sx={{ display: 'flex', alignItems: 'center', flex: 'none', gap: 0.5, pl: sheetPage === 'model' ? 0.5 : 2, pr: 1, pt: 1 }}>
            {sheetPage === 'model' && (
              <IconButton aria-label="Back to the answer options" onClick={() => setSheetPage('main')} sx={iconButtonSx}>
                <ArrowBackIcon />
              </IconButton>
            )}
            <Typography id={sheetTitleId} variant="h6" component="h2" sx={{ flex: 1 }}>
              {sheetPage === 'model' ? 'Model' : 'Answer options'}
            </Typography>
            <IconButton aria-label="Close" onClick={close} sx={iconButtonSx}>
              <CloseIcon />
            </IconButton>
          </Box>
          <MenuList
            key={sheetPage}
            aria-labelledby={sheetTitleId}
            autoFocusItem
            disabledItemsFocusable={disabledItemsFocusable}
            sx={{ pt: 0, overflowY: 'auto', ...(sheetPage === 'model' ? { maxHeight: MODEL_LIST_MAX_HEIGHT } : {}) }}
          >
            {sheetPage === 'model' && choice && model ? modelRows(sheetTitleId, choice, model, close) : mainRows}
          </MenuList>
        </Drawer>
      </>
    ) : null;

  const modelControl =
    choice && model ? (
      <>
        <Button
          color="inherit"
          aria-label={`Model: ${model.name}`}
          aria-haspopup={isPhone ? 'dialog' : 'menu'}
          aria-expanded={!!listAnchor || (sheetOpen && sheetPage === 'model')}
          aria-controls={listAnchor ? listId : undefined}
          onClick={(e) => (isPhone ? openSheet('model') : setListAnchor(e.currentTarget))}
          disabled={disabled}
          endIcon={<ExpandMoreIcon fontSize="small" />}
          data-testid="ask-model"
          sx={{
            textTransform: 'none',
            fontWeight: 400,
            color: 'text.secondary',
            px: { xs: 0.5, sm: 1 },
            minWidth: 0,
            minHeight: { xs: 44, sm: 36 },
            maxWidth: 220,
            // The ontology's name shortens first, down to its least width; then this one.
            flex: '0 1 auto',
            '& .MuiButton-endIcon': { ml: 0.25, mr: 0 },
          }}
        >
          <Box component="span" sx={{ minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
            {model.name}
          </Box>
        </Button>
        <Menu
          id={listId}
          anchorEl={listAnchor}
          open={!!listAnchor}
          onClose={close}
          disableScrollLock
          anchorOrigin={{ vertical: anchorSide, horizontal: 'right' }}
          transformOrigin={{ vertical: paperSide, horizontal: 'right' }}
          MenuListProps={{ 'aria-label': 'Model', dense: true }}
          slotProps={{ paper: { sx: { width: MODEL_LIST_WIDTH, maxWidth: 'calc(100vw - 32px)', maxHeight: MODEL_LIST_MAX_HEIGHT } } }}
        >
          {modelRows(listId, choice, model, close)}
        </Menu>
      </>
    ) : null;

  return { plusControl, modelControl, focusPlus: () => plusRef.current?.focus() };
}
