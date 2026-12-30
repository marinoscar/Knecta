import { createReadStream, statSync } from 'fs';
import { basename } from 'path';
import { config } from '../utils/config.js';
import {
  AuthTokens,
  loadTokens,
  saveTokens,
  isTokenExpired,
} from './auth-store.js';
import { refreshAccessToken } from './device-flow.js';
import { throwIfNoAccess } from './access-errors.js';
import { throwIfOverBudget } from './token-budget.js';

/**
 * API request options
 */
export interface ApiRequestOptions extends RequestInit {
  requireAuth?: boolean;
}

/**
 * Ensure we have valid tokens, refreshing if necessary
 */
async function ensureValidTokens(): Promise<AuthTokens> {
  const tokens = loadTokens();

  if (!tokens) {
    throw new Error('Not authenticated. Run: app auth login');
  }

  if (isTokenExpired(tokens)) {
    // Try to refresh the token
    try {
      return await refreshAccessToken(tokens.refreshToken);
    } catch {
      throw new Error('Session expired. Please login again: app auth login');
    }
  }

  return tokens;
}

/**
 * Make an authenticated API request
 */
export async function apiRequest(
  path: string,
  options: ApiRequestOptions = {}
): Promise<Response> {
  const { requireAuth = true, ...fetchOptions } = options;

  const url = `${config.apiUrl}${path}`;
  const headers = new Headers(fetchOptions.headers);
  // The API refuses an empty body that is announced as JSON
  if (fetchOptions.body != null && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }

  if (requireAuth) {
    const tokens = await ensureValidTokens();
    headers.set('Authorization', `Bearer ${tokens.accessToken}`);
  }

  const response = await fetch(url, {
    ...fetchOptions,
    headers,
  });

  // Handle 401 errors
  if (response.status === 401 && requireAuth) {
    throw new Error('Session expired. Please login again: app auth login');
  }

  await throwIfOverBudget(response);
  await throwIfNoAccess(response);

  return response;
}

/**
 * Upload options for file uploads
 */
export interface UploadOptions {
  metadata?: Record<string, unknown>;
  onProgress?: (loaded: number, total: number) => void;
}

/**
 * Upload a file to the storage API
 * Uses multipart/form-data for file uploads
 */
export async function apiUploadFile(
  filePath: string,
  options: UploadOptions = {}
): Promise<Response> {
  const tokens = await ensureValidTokens();
  const fileName = basename(filePath);
  const fileStats = statSync(filePath);

  // Read file as blob
  const { readFile } = await import('fs/promises');
  const fileBuffer = await readFile(filePath);
  const blob = new Blob([fileBuffer]);

  // Create FormData with file
  const formData = new FormData();
  formData.append('file', blob, fileName);

  // Add metadata if provided
  if (options.metadata) {
    formData.append('metadata', JSON.stringify(options.metadata));
  }

  const url = `${config.apiUrl}/storage/objects`;

  const response = await fetch(url, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${tokens.accessToken}`,
      // Don't set Content-Type - let fetch set it with boundary
    },
    body: formData,
  });

  // Handle 401 errors
  if (response.status === 401) {
    throw new Error('Session expired. Please login again: app auth login');
  }

  await throwIfOverBudget(response);

  return response;
}

interface UserResponse {
  data: {
    id: string;
    email: string;
    displayName: string;
    roles: string[];
  };
}

/**
 * Get current user info from /api/auth/me
 */
export async function getCurrentUser(): Promise<{
  id: string;
  email: string;
  displayName: string;
  roles: string[];
}> {
  const response = await apiRequest('/auth/me');

  if (!response.ok) {
    throw new Error('Failed to get user info');
  }

  const result = (await response.json()) as UserResponse;
  return result.data;
}

/**
 * Check if the API is healthy
 */
export async function checkHealth(): Promise<{
  live: boolean;
  ready: boolean;
}> {
  try {
    const liveResponse = await fetch(`${config.apiUrl}/health/live`, {
      method: 'GET',
    });

    const readyResponse = await fetch(`${config.apiUrl}/health/ready`, {
      method: 'GET',
    });

    return {
      live: liveResponse.ok,
      ready: readyResponse.ok,
    };
  } catch {
    return {
      live: false,
      ready: false,
    };
  }
}
