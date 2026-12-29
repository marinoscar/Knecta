/**
 * Full screen for the ontology graph (#467): only the canvas and its tools.
 *
 * `useGraphFullscreen` owns the mode. Entering asks the browser for full
 * screen (the Fullscreen API) and, whether or not the browser agrees, draws
 * the graph over the whole window with the app shell, page header and tabs
 * hidden. Where the API is missing (iPhone Safari) that is all it does.
 *
 * The browser's full screen is requested on the document, not on the graph's
 * wrapper: menus, tooltips and the confirm dialog are portalled to the body,
 * and an element in full screen would hide them. The wrapper covers the
 * window instead (`position: fixed`), so what shows is the same.
 *
 * Esc: where Keyboard Lock exists (`navigator.keyboard.lock`), Escape is
 * locked while in full screen, so a tap closes a popup as usual and holding
 * it (`ESC_HOLD_MS`) exits. Elsewhere the browser's Esc exits and
 * `fullscreenchange` brings the state back; without the API, Esc exits here.
 * Leaving keeps the view, entry, concept and query (they live in the URL;
 * full screen does not).
 *
 * Auto-hide (off by default) is remembered in localStorage: user settings are
 * validated by a strict schema on the API that would drop an unknown key.
 */
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';

/** Hold Escape this long to leave full screen while Escape is locked. */
export const ESC_HOLD_MS = 600;
/** Idle time before the tools fold to a pill when auto-hide is on. */
export const AUTO_HIDE_DELAY_MS = 3000;
/** Where the auto-hide choice is remembered. */
export const FULLSCREEN_AUTOHIDE_KEY = 'knecta.ontology.fullscreenAutoHide';

interface KeyboardLock {
  lock?: (keys?: string[]) => Promise<void>;
  unlock?: () => void;
}

function keyboardLock(): KeyboardLock | undefined {
  if (typeof navigator === 'undefined') return undefined;
  return (navigator as Navigator & { keyboard?: KeyboardLock }).keyboard;
}

/** True when the browser can put the page in full screen. */
export function fullscreenApiAvailable(): boolean {
  if (typeof document === 'undefined') return false;
  return typeof document.documentElement.requestFullscreen === 'function' && document.fullscreenEnabled !== false;
}

/** Focus is in something that takes text: a key there is typing, not a shortcut. */
export function isTextTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target.isContentEditable) return true;
  const tag = target.tagName;
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
  return !!target.closest('[role="textbox"], [contenteditable="true"], .cm-editor');
}

/** A menu, popover or dialog is open: its own Esc handling comes first. */
function overlayOpen(): boolean {
  return !!document.querySelector('.MuiPopover-root, .MuiMenu-root, .MuiDialog-root, [role="dialog"][aria-modal="true"]');
}

export function readAutoHide(): boolean {
  try {
    return window.localStorage.getItem(FULLSCREEN_AUTOHIDE_KEY) === 'true';
  } catch {
    return false;
  }
}

function writeAutoHide(value: boolean): void {
  try {
    window.localStorage.setItem(FULLSCREEN_AUTOHIDE_KEY, String(value));
  } catch {
    // Private mode or storage full: the choice lasts for this page only.
  }
}

export interface GraphFullscreenControls {
  /** Full screen is on (the browser's, or the shell-hidden fallback). */
  active: boolean;
  /** The browser's own full screen is on. */
  native: boolean;
  enter: () => void;
  exit: () => void;
  toggle: () => void;
}

/**
 * The full-screen mode of the graph. `enabled` false (another tab) turns the
 * F shortcut off. The state is not in the URL.
 */
export function useGraphFullscreen(enabled = true): GraphFullscreenControls {
  const [active, setActive] = useState(false);
  const [native, setNative] = useState(false);
  const activeRef = useRef(false);
  activeRef.current = active;
  const nativeRef = useRef(false);
  const lockedRef = useRef(false);

  const unlock = useCallback(() => {
    if (lockedRef.current) keyboardLock()?.unlock?.();
    lockedRef.current = false;
  }, []);

  const exit = useCallback(() => {
    setActive(false);
    unlock();
    const wasNative = nativeRef.current;
    nativeRef.current = false;
    setNative(false);
    if (wasNative && document.fullscreenElement && typeof document.exitFullscreen === 'function') {
      document.exitFullscreen().catch(() => undefined);
    }
  }, [unlock]);

  const enter = useCallback(() => {
    setActive(true);
    if (!fullscreenApiAvailable() || document.fullscreenElement) return;
    let request: Promise<void> | undefined;
    try {
      request = document.documentElement.requestFullscreen();
    } catch {
      return; // refused: the shell-hidden mode stays
    }
    Promise.resolve(request)
      .then(() => {
        if (!activeRef.current) return;
        nativeRef.current = true;
        setNative(true);
        const keyboard = keyboardLock();
        if (keyboard?.lock) {
          keyboard
            .lock(['Escape'])
            .then(() => {
              lockedRef.current = true;
            })
            .catch(() => undefined);
        }
      })
      .catch(() => undefined);
  }, []);

  const toggle = useCallback(() => (activeRef.current ? exit() : enter()), [enter, exit]);

  // The browser left full screen (its own Esc, F11, a tab switch): follow it.
  useEffect(() => {
    const onChange = () => {
      if (document.fullscreenElement) {
        if (activeRef.current) {
          nativeRef.current = true;
          setNative(true);
        }
        return;
      }
      if (nativeRef.current) {
        nativeRef.current = false;
        setNative(false);
        unlock();
        setActive(false);
      }
    };
    document.addEventListener('fullscreenchange', onChange);
    return () => document.removeEventListener('fullscreenchange', onChange);
  }, [unlock]);

  // F toggles; Esc exits where the browser does not do it for us.
  useEffect(() => {
    if (!enabled) return undefined;
    let holdTimer: ReturnType<typeof setTimeout> | null = null;
    const clearHold = () => {
      if (holdTimer) clearTimeout(holdTimer);
      holdTimer = null;
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && activeRef.current) {
        if (lockedRef.current) {
          // Locked: a tap goes to the page (closes a popup); a hold exits.
          if (!event.repeat && !holdTimer) holdTimer = setTimeout(() => {
            holdTimer = null;
            exit();
          }, ESC_HOLD_MS);
          return;
        }
        if (nativeRef.current) return; // the browser handles its own Esc
        if (isTextTarget(event.target) || overlayOpen()) return;
        // Before the canvas sees it, so the drawer and selection stay as they are.
        event.stopPropagation();
        exit();
        return;
      }
      if ((event.key === 'f' || event.key === 'F') && !event.ctrlKey && !event.metaKey && !event.altKey) {
        if (event.defaultPrevented || event.repeat || isTextTarget(event.target) || overlayOpen()) return;
        event.preventDefault();
        toggle();
      }
    };
    const onKeyUp = (event: KeyboardEvent) => {
      if (event.key === 'Escape') clearHold();
    };
    document.addEventListener('keydown', onKeyDown, true);
    document.addEventListener('keyup', onKeyUp, true);
    return () => {
      clearHold();
      document.removeEventListener('keydown', onKeyDown, true);
      document.removeEventListener('keyup', onKeyUp, true);
    };
  }, [enabled, exit, toggle]);

  // The page behind does not scroll while the graph covers it.
  useEffect(() => {
    if (!active) return undefined;
    const previous = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = previous;
    };
  }, [active]);

  // Leaving the page leaves full screen.
  useEffect(
    () => () => {
      if (nativeRef.current && document.fullscreenElement && typeof document.exitFullscreen === 'function') {
        document.exitFullscreen().catch(() => undefined);
      }
      if (lockedRef.current) keyboardLock()?.unlock?.();
    },
    [],
  );

  return useMemo(() => ({ active, native, enter, exit, toggle }), [active, native, enter, exit, toggle]);
}

/** The remembered auto-hide choice. */
export function useFullscreenAutoHide(): [boolean, (value: boolean) => void] {
  const [autoHide, setAutoHideState] = useState(readAutoHide);
  const setAutoHide = useCallback((value: boolean) => {
    writeAutoHide(value);
    setAutoHideState(value);
  }, []);
  return [autoHide, setAutoHide];
}

/**
 * True after `delay` ms with no pointer, touch or key in `root`, while
 * `enabled` and nothing holds the tools open.
 */
export function useIdle(root: HTMLElement | null, enabled: boolean, delay = AUTO_HIDE_DELAY_MS): [boolean, () => void] {
  const [idle, setIdle] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const wake = useCallback(() => {
    setIdle(false);
    if (timer.current) clearTimeout(timer.current);
    timer.current = enabled ? setTimeout(() => setIdle(true), delay) : null;
  }, [enabled, delay]);

  useEffect(() => {
    wake();
    const stop = () => {
      if (timer.current) clearTimeout(timer.current);
    };
    if (!enabled || !root) return stop;
    const events = ['pointermove', 'pointerdown', 'touchstart', 'keydown', 'wheel'] as const;
    events.forEach((e) => root.addEventListener(e, wake, { passive: true }));
    return () => {
      events.forEach((e) => root.removeEventListener(e, wake));
      stop();
    };
  }, [root, enabled, wake]);

  return [enabled && idle, wake];
}

export interface GraphFullscreenContextValue extends GraphFullscreenControls {
  /** Shown first in the full-screen toolbar. */
  ontologyName?: string;
  autoHide: boolean;
  setAutoHide: (value: boolean) => void;
  /** The concept drawer is open: the floating tools move clear of it. */
  drawerOpen: boolean;
  /** The tools are folded to a pill (auto-hide). */
  folded: boolean;
  /** Unfold the tools and restart the idle timer. */
  wake: () => void;
  /** Something holds the tools open (search, a menu): no folding. */
  setHold: (key: string, held: boolean) => void;
  /** Where the full-screen toolbar and zoom group are drawn. */
  toolbarSlot: HTMLElement | null;
  zoomSlot: HTMLElement | null;
  /** Pixels of the right edge the open drawer covers: the floating tools stand left of them. */
  rightInset: number;
}

export const GraphFullscreenContext = createContext<GraphFullscreenContextValue | null>(null);

/** The full-screen state around the graph; null outside `OntologyGraphPanel`. */
export function useGraphFullscreenContext(): GraphFullscreenContextValue | null {
  return useContext(GraphFullscreenContext);
}

/** Holds the tools open while `held` (an open menu, a focused search). */
export function useHoldTools(key: string, held: boolean): void {
  const ctx = useGraphFullscreenContext();
  const setHold = ctx?.setHold;
  useEffect(() => {
    if (!setHold || !held) return undefined;
    setHold(key, true);
    return () => setHold(key, false);
  }, [setHold, key, held]);
}

/** A set of named holds, as state. */
export function useHolds(): [boolean, (key: string, held: boolean) => void] {
  const [holds, setHolds] = useState<ReadonlySet<string>>(() => new Set());
  const setHold = useCallback((key: string, held: boolean) => {
    setHolds((prev) => {
      if (prev.has(key) === held) return prev;
      const next = new Set(prev);
      if (held) next.add(key);
      else next.delete(key);
      return next;
    });
  }, []);
  return useMemo(() => [holds.size > 0, setHold], [holds, setHold]);
}
