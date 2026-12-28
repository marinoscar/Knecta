import ArrowDropDownIcon from '@mui/icons-material/ArrowDropDown';
import MoreVertIcon from '@mui/icons-material/MoreVert';
import { Box, Button, IconButton, Link, ListItemIcon, ListItemText, Menu, MenuItem, Stack, Tooltip, Typography } from '@mui/material';
import { Fragment, useId, useState, type ElementType, type ReactNode } from 'react';
import { Link as RouterLink } from 'react-router-dom';

import { useBreakpoint } from './useBreakpoint';

/** One action of a page (a header button, a menu item, an empty state's button). */
export interface PageAction {
  key: string;
  label: string;
  /** An icon component, for example one of `@mui/icons-material`. */
  Icon?: ElementType;
  /** What the action does. Give `onClick` or `to`. */
  onClick?: () => void;
  /** Where the action goes, as a router link. */
  to?: string;
  color?: 'primary' | 'secondary' | 'inherit' | 'error' | 'warning' | 'success' | 'info';
  disabled?: boolean;
  /** A hidden action is not rendered (a permission the viewer lacks). */
  hidden?: boolean;
  /** Why the action is disabled, or what it does: a tooltip on the button (also on a disabled one). */
  tooltip?: string;
  /**
   * The action opens a menu of these choices instead (Export → JSON, CSV).
   * On a phone they join the "More" menu as "<label> · <choice>". An empty
   * list disables the action.
   */
  menu?: PageActionChoice[];
  /**
   * The action opens this menu instead, for choices a flat list cannot hold.
   * It opens at the button, and on a phone at "More".
   */
  renderMenu?: (menu: PageActionMenu) => ReactNode;
  /**
   * Of less use than the others: with two or more of these, a `PageHeader`
   * puts them in its "More" menu from `sm` up too. One alone stays a button.
   */
  lesser?: boolean;
}

/** What `renderMenu` passes to the menu it renders. */
export interface PageActionMenu {
  id: string;
  anchorEl: HTMLElement | null;
  open: boolean;
  onClose: () => void;
}

/** One choice of an action's menu. */
export interface PageActionChoice {
  key: string;
  label: string;
  onClick?: () => void;
  to?: string;
  disabled?: boolean;
  /** A mark before the label, and its colour in the theme (`success.main`). */
  Icon?: ElementType;
  iconColor?: string;
  /** A second line under the label. Not shown in the phone's "More" menu. */
  secondary?: string;
  /** A line after this choice. */
  divider?: boolean;
}

export interface PageHeaderProps {
  /** The page's `h1`. It wraps and never truncates. */
  title: ReactNode;
  subtitle?: ReactNode;
  /** A link above the title, to the page this one belongs to. */
  back?: { to: string; label: string };
  /** Secondary actions: buttons from `sm` up (the `lesser` ones in "More"), one "More" menu on a phone. */
  actions?: PageAction[];
  /** The page's main action: a contained button, always visible. */
  primary?: PageAction;
  /** The title's size; `h4` unless the title is long text (a run's goal). */
  variant?: 'h4' | 'h5' | 'h6';
  /** Rendered under the title and subtitle: chips, a status line. */
  children?: ReactNode;
}

/** A primary label longer than this gets a full-width button on a phone; a shorter one an icon button. */
export const PRIMARY_ICON_MAX_LABEL = 12;

/** The props that make a button or menu item a click target or a router link. */
function target(action: Pick<PageAction, 'onClick' | 'to'>): Record<string, unknown> {
  return action.to !== undefined ? { component: RouterLink, to: action.to, onClick: action.onClick } : { onClick: action.onClick };
}

/**
 * The top of every page: an optional back link, the title, and the page's
 * actions. On a phone (below `sm`) the secondary actions collapse into one
 * "More" menu and the primary stays visible. From `sm` up only the `lesser`
 * ones do.
 */
export function PageHeader({ title, subtitle, back, actions, primary, variant = 'h4', children }: PageHeaderProps) {
  const { isPhone } = useBreakpoint();
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const menuId = useId();
  /** The action of "More" whose own menu is open there. */
  const [ownMenu, setOwnMenu] = useState<{ key: string; anchor: HTMLElement } | null>(null);
  const secondary = (actions ?? []).filter((a) => !a.hidden);
  const lesser = secondary.filter((a) => a.lesser);
  /** The actions in "More". */
  const inMore = isPhone ? secondary : lesser.length > 1 ? lesser : [];
  const main = primary && !primary.hidden ? primary : null;
  const PrimaryIcon = main?.Icon;
  // On a phone a short primary is an icon button beside the title; a long one (or one without an icon) is a full-width button under it.
  const primaryAsIcon = isPhone && main !== null && PrimaryIcon !== undefined && main.label.length <= PRIMARY_ICON_MAX_LABEL;
  const primaryBelow = isPhone && main !== null && !primaryAsIcon;

  const moreButton = inMore.length > 0 && (
    <IconButton
      aria-label="More"
      aria-haspopup="menu"
      aria-controls={anchor ? menuId : undefined}
      aria-expanded={anchor ? 'true' : undefined}
      sx={{ width: 44, height: 44 }}
      onClick={(e) => setAnchor(e.currentTarget)}
    >
      <MoreVertIcon />
    </IconButton>
  );

  return (
    <Box component="header" sx={{ mb: { xs: 2, sm: 3 } }}>
      {back && (
        <Link component={RouterLink} to={back.to} variant="body2" underline="hover" sx={{ display: 'inline-flex', alignItems: 'center', minHeight: { xs: 44, sm: 'auto' }, mb: { xs: 0, sm: 1 } }}>
          ← {back.label}
        </Link>
      )}
      <Stack direction="row" spacing={1} sx={{ alignItems: 'flex-start' }}>
        <Typography variant={variant} component="h1" sx={{ flexGrow: 1, minWidth: 0, overflowWrap: 'anywhere', fontSize: variant === 'h4' ? { xs: '1.625rem', sm: '2.125rem' } : undefined }}>
          {title}
        </Typography>
        {!isPhone && (secondary.length > 0 || main) && (
          <Stack direction="row" spacing={1} useFlexGap sx={{ flexShrink: 0, flexWrap: 'wrap', justifyContent: 'flex-end', alignItems: 'center', maxWidth: '60%' }}>
            {secondary.filter((a) => !inMore.includes(a)).map((a) => {
              const Icon = a.Icon;
              if (a.menu || a.renderMenu) return <MenuButton key={a.key} action={a} />;
              const button = (
                <Button key={a.key} variant="outlined" color={a.color ?? 'primary'} disabled={a.disabled} startIcon={Icon ? <Icon /> : undefined} {...target(a)}>
                  {a.label}
                </Button>
              );
              // A disabled button fires no events: the span carries the tooltip.
              return a.tooltip ? (
                <Tooltip key={a.key} title={a.tooltip}>
                  <span>{button}</span>
                </Tooltip>
              ) : (
                button
              );
            })}
            {moreButton}
            {main && (
              <Button variant="contained" color={main.color ?? 'primary'} disabled={main.disabled} startIcon={PrimaryIcon ? <PrimaryIcon /> : undefined} {...target(main)}>
                {main.label}
              </Button>
            )}
          </Stack>
        )}
        {isPhone && (primaryAsIcon || secondary.length > 0) && (
          <Stack direction="row" sx={{ flexShrink: 0, alignItems: 'center' }}>
            {primaryAsIcon && main && PrimaryIcon && (
              <IconButton aria-label={main.label} color={main.color ?? 'primary'} disabled={main.disabled} sx={{ width: 44, height: 44 }} {...target(main)}>
                <PrimaryIcon />
              </IconButton>
            )}
            {moreButton}
          </Stack>
        )}
      </Stack>
      {subtitle && (
        <Typography color="text.secondary" sx={{ mt: 1, overflowWrap: 'anywhere' }}>
          {subtitle}
        </Typography>
      )}
      {children && <Box sx={{ mt: 1 }}>{children}</Box>}
      {primaryBelow && main && (
        <Button fullWidth variant="contained" color={main.color ?? 'primary'} disabled={main.disabled} startIcon={PrimaryIcon ? <PrimaryIcon /> : undefined} sx={{ mt: 2, minHeight: 44 }} {...target(main)}>
          {main.label}
        </Button>
      )}
      <Menu id={menuId} anchorEl={anchor} open={inMore.length > 0 && Boolean(anchor)} onClose={() => setAnchor(null)}>
        {inMore.flatMap(menuItems).map((a) => {
          const Icon = a.Icon;
          return (
            <MenuItem
              key={a.key}
              disabled={a.disabled}
              sx={{ minHeight: 44, color: a.color === 'error' ? 'error.main' : undefined }}
              {...target(a)}
              onClick={() => {
                if (a.renderMenu && anchor) setOwnMenu({ key: a.key, anchor });
                setAnchor(null);
                a.onClick?.();
              }}
            >
              {Icon && (
                <ListItemIcon sx={{ color: 'inherit' }}>
                  <Icon fontSize="small" />
                </ListItemIcon>
              )}
              <ListItemText primary={a.label} secondary={a.disabled ? a.tooltip : undefined} />
            </MenuItem>
          );
        })}
      </Menu>
      {inMore.map((a) =>
        a.renderMenu ? (
          <Fragment key={a.key}>
            {a.renderMenu({ id: `${menuId}-${a.key}`, anchorEl: ownMenu?.anchor ?? null, open: ownMenu?.key === a.key, onClose: () => setOwnMenu(null) })}
          </Fragment>
        ) : null,
      )}
    </Box>
  );
}

/** In "More" an action with a menu becomes one item per choice. */
function menuItems(a: PageAction): PageAction[] {
  if (!a.menu) return [a];
  return a.menu.map((c) => ({ key: `${a.key}-${c.key}`, label: `${a.label} · ${c.label}`, Icon: a.Icon, onClick: c.onClick, to: c.to, color: a.color, disabled: a.disabled || c.disabled }));
}

/** A secondary action with a menu of choices (from `sm` up). */
function MenuButton({ action }: { action: PageAction }) {
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const id = useId();
  const Icon = action.Icon;
  const choices = action.menu ?? [];
  return (
    <>
      <Button
        variant="outlined"
        color={action.color ?? 'primary'}
        disabled={action.disabled || (!action.renderMenu && choices.length === 0)}
        startIcon={Icon ? <Icon /> : undefined}
        endIcon={<ArrowDropDownIcon />}
        aria-haspopup="menu"
        aria-controls={anchor ? id : undefined}
        aria-expanded={anchor ? 'true' : undefined}
        onClick={(e) => setAnchor(e.currentTarget)}
      >
        {action.label}
      </Button>
      {action.renderMenu ? (
        action.renderMenu({ id, anchorEl: anchor, open: Boolean(anchor), onClose: () => setAnchor(null) })
      ) : (
        <Menu id={id} anchorEl={anchor} open={Boolean(anchor)} onClose={() => setAnchor(null)}>
          {choices.map((c) => (
            <MenuItem
              key={c.key}
              disabled={c.disabled}
              divider={c.divider}
              sx={c.secondary ? { minHeight: 44 } : undefined}
              {...target(c)}
              onClick={() => {
                setAnchor(null);
                c.onClick?.();
              }}
            >
              {c.Icon && (
                <ListItemIcon sx={{ color: c.iconColor }}>
                  <c.Icon fontSize="small" />
                </ListItemIcon>
              )}
              {c.secondary ? <ListItemText primary={c.label} secondary={c.secondary} /> : c.label}
            </MenuItem>
          ))}
        </Menu>
      )}
    </>
  );
}
