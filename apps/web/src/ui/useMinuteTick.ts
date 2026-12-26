// One timer for every relative time on the screen: it ticks once a minute and
// stops while the tab is hidden.
import { useSyncExternalStore } from 'react';

const MINUTE_MS = 60_000;

let tick = 0;
let timer: ReturnType<typeof setInterval> | undefined;
const listeners = new Set<() => void>();

const advance = () => {
  tick += 1;
  listeners.forEach((listener) => listener());
};

const start = () => {
  if (timer === undefined) timer = setInterval(advance, MINUTE_MS);
};

const stop = () => {
  if (timer !== undefined) clearInterval(timer);
  timer = undefined;
};

const onVisibilityChange = () => {
  if (document.hidden) {
    stop();
    return;
  }
  advance(); // catch up at once
  start();
};

function subscribe(listener: () => void) {
  if (listeners.size === 0) {
    document.addEventListener('visibilitychange', onVisibilityChange);
    if (!document.hidden) start();
  }
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) {
      document.removeEventListener('visibilitychange', onVisibilityChange);
      stop();
    }
  };
}

const snapshot = () => tick;
const never = () => () => {};
const still = () => 0;

/** Renders the component again every minute while `enabled`. */
export function useMinuteTick(enabled = true): void {
  useSyncExternalStore(enabled ? subscribe : never, enabled ? snapshot : still);
}
