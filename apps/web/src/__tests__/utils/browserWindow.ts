/**
 * The test setup replaces `window.location` by a fixed object that never
 * follows the history. This window has the real one, for a test that needs the
 * address to change: `<BrowserRouter window={browserWindow}>`.
 */
export const browserWindow: Window = new Proxy(window, {
  get(target, key) {
    if (key === 'location') return document.location;
    const value: unknown = Reflect.get(target, key, target);
    return typeof value === 'function' ? value.bind(target) : value;
  },
});
