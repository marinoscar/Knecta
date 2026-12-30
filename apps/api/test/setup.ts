import { config } from 'dotenv';
import { resolve } from 'path';
import { bindSharedLimitStore } from '../src/common/shared-limits/shared-limit-store';
import { MemorySharedLimitStore } from './helpers/memory-limit-store';

// Load test environment variables
config({ path: resolve(__dirname, '../.env.test') });

// Set test environment
process.env.NODE_ENV = 'test';

// Increase timeout for integration tests
jest.setTimeout(30000);

// Request limits without a database (#1406). An application a spec boots binds its own store.
const limits = new MemorySharedLimitStore();
bindSharedLimitStore(limits);
beforeEach(() => limits.clearAll());

// Global test utilities
beforeAll(async () => {
  // Any global setup
});

afterAll(async () => {
  // Any global cleanup
});
