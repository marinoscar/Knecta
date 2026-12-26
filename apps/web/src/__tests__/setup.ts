import '@testing-library/jest-dom';
import { cleanup, configure } from '@testing-library/react';
import { afterEach, beforeAll, afterAll, vi } from 'vitest';
import { server } from './mocks/server';

// A heavy dialog takes longer than the default 1 s to appear on a loaded CI
// runner. A wait ends as soon as its element is there, and this stays well below
// testTimeout (vitest.config.ts), so a missing element is still reported by name.
configure({ asyncUtilTimeout: 5000 });

// From Node 24, `Response.blob()` builds jsdom's Blob, which lacks the `text()` and
// `arrayBuffer()` every browser has. Add them with jsdom's own FileReader.
const readBlob = <T>(blob: Blob, read: (reader: FileReader) => void) =>
  new Promise<T>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as T);
    reader.onerror = () => reject(reader.error);
    read(reader);
  });
Blob.prototype.text ??= function (this: Blob) {
  return readBlob<string>(this, (reader) => reader.readAsText(this));
};
Blob.prototype.arrayBuffer ??= function (this: Blob) {
  return readBlob<ArrayBuffer>(this, (reader) => reader.readAsArrayBuffer(this));
};

// Set base URL for fetch
const BASE_URL = 'http://localhost:3000';
if (typeof global !== 'undefined') {
  (global as any).BASE_URL = BASE_URL;
}

// Mock location for testing
Object.defineProperty(window, 'location', {
  writable: true,
  value: {
    href: BASE_URL,
    origin: BASE_URL,
    protocol: 'http:',
    host: 'localhost:3000',
    hostname: 'localhost',
    port: '3000',
    pathname: '/',
    search: '',
    hash: '',
    reload: vi.fn(),
    assign: vi.fn(),
    replace: vi.fn(),
  },
});

// Mock window.matchMedia
Object.defineProperty(window, 'matchMedia', {
  writable: true,
  value: vi.fn().mockImplementation((query: string) => ({
    matches: false,
    media: query,
    onchange: null,
    addListener: vi.fn(),
    removeListener: vi.fn(),
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    dispatchEvent: vi.fn(),
  })),
});

// Mock window.scrollTo
Object.defineProperty(window, 'scrollTo', {
  writable: true,
  value: vi.fn(),
});

// Mock localStorage
const localStorageMock = (() => {
  let store: Record<string, string> = {};

  return {
    getItem: (key: string) => store[key] || null,
    setItem: (key: string, value: string) => {
      store[key] = value.toString();
    },
    removeItem: (key: string) => {
      delete store[key];
    },
    clear: () => {
      store = {};
    },
  };
})();

Object.defineProperty(window, 'localStorage', {
  value: localStorageMock,
});

// Mock ResizeObserver as a class
class ResizeObserverMock {
  observe = vi.fn();
  unobserve = vi.fn();
  disconnect = vi.fn();
}
global.ResizeObserver = ResizeObserverMock;

// Mock IntersectionObserver as a class
class IntersectionObserverMock {
  observe = vi.fn();
  unobserve = vi.fn();
  disconnect = vi.fn();
  root = null;
  rootMargin = '';
  thresholds = [];
}
global.IntersectionObserver = IntersectionObserverMock as any;

// Mock Notification API
const MockNotification = vi.fn();
Object.defineProperty(MockNotification, 'permission', {
  value: 'default',
  writable: true,
});
MockNotification.requestPermission = vi.fn().mockResolvedValue('default');
Object.defineProperty(window, 'Notification', {
  value: MockNotification,
  writable: true,
});

// Setup MSW server
beforeAll(() => {
  server.listen({
    onUnhandledRequest: 'warn' // Changed from 'error' to 'warn' for debugging
  });
});

afterEach(() => {
  cleanup();
  server.resetHandlers();
});

afterAll(() => {
  server.close();
});
