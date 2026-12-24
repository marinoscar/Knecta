import { config } from '../utils/config.js';
import { sleep } from '../utils/exec.js';
import * as output from '../utils/output.js';
import { AuthTokens, saveTokens } from './auth-store.js';

/**
 * Device code response from the API
 */
interface DeviceCodeResponse {
  data: {
    deviceCode: string;
    userCode: string;
    verificationUri: string;
    verificationUriComplete: string;
    expiresIn: number;
    interval: number;
  };
}

/**
 * Token response from the API
 */
interface TokenResponse {
  data: {
    accessToken: string;
    refreshToken: string;
    tokenType: string;
    expiresIn: number;
  };
}

/**
 * Error response from the API
 */
interface ErrorResponse {
  error?: string;
  message?: string;
}

/** A device flow outcome that ends polling (denied, expired, refused). */
export class DeviceFlowError extends Error {
  constructor(
    message: string,
    public readonly code: string,
  ) {
    super(message);
    this.name = 'DeviceFlowError';
  }
}

/**
 * The RFC 8628 error code of a token poll answer. The API sends
 * `{ error, error_description }` at the top level; an older API wrapped its
 * errors, so `error` is also looked for one level down (`message`, `details`,
 * `data`). Returns '' when the body holds none.
 */
export function deviceTokenErrorCode(body: unknown): string {
  if (!body || typeof body !== 'object') return '';
  const record = body as Record<string, unknown>;
  if (typeof record.error === 'string') return record.error;
  for (const key of ['message', 'details', 'data']) {
    const inner = record[key];
    if (inner && typeof inner === 'object') {
      const code = (inner as Record<string, unknown>).error;
      if (typeof code === 'string') return code;
    }
  }
  return '';
}

/**
 * Perform device authorization flow
 */
export async function loginWithDeviceFlow(): Promise<AuthTokens> {
  // Step 1: Request device code
  output.info('Requesting device authorization...');

  const codeResponse = await fetch(`${config.apiUrl}/auth/device/code`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      clientInfo: {
        deviceName: 'Knecta CLI',
        userAgent: 'app-cli/1.0.0',
      },
    }),
  });

  if (!codeResponse.ok) {
    const error = (await codeResponse.json()) as ErrorResponse;
    throw new Error(error.message || 'Failed to request device code');
  }

  const { data: codeData } = (await codeResponse.json()) as DeviceCodeResponse;

  // Step 2: Display to user and open browser
  output.blank();
  output.info(`Opening browser to: ${codeData.verificationUriComplete}`);
  output.blank();
  output.bold(`Your code: ${codeData.userCode}`);
  output.blank();
  output.dim('If the browser does not open, visit the URL above and enter the code.');
  output.blank();

  // Try to open browser - use dynamic import with better error handling
  try {
    const openModule = await import('open');
    const openFn = openModule.default;
    await openFn(codeData.verificationUriComplete);
    output.dim('Browser opened.');
  } catch (err) {
    output.warn('Could not open browser automatically.');
    output.info(`Please visit: ${codeData.verificationUriComplete}`);
  }

  // Step 3: Poll for authorization
  output.info('Waiting for authorization (this may take a few minutes)...');

  let pollInterval = (codeData.interval || 5) * 1000; // Default 5 seconds
  const expiresIn = (codeData.expiresIn || 900) * 1000; // Default 15 minutes
  const deadline = Date.now() + expiresIn;

  // What the last poll that could not be understood looked like, for the
  // message when the code runs out.
  let lastProblem = '';

  // Polling always ends when the device code does (`expires_in`), whatever
  // the API answers.
  while (Date.now() < deadline) {
    await sleep(Math.min(pollInterval, Math.max(0, deadline - Date.now())));

    let tokenResponse: Response;
    try {
      tokenResponse = await fetch(`${config.apiUrl}/auth/device/token`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          deviceCode: codeData.deviceCode,
        }),
      });
    } catch {
      // Network error: try again until the code expires
      lastProblem = 'the API could not be reached';
      process.stdout.write('!');
      continue;
    }

    let body: unknown;
    try {
      body = await tokenResponse.json();
    } catch {
      body = undefined;
    }

    if (tokenResponse.ok) {
      const tokenData = (body as TokenResponse | undefined)?.data;
      if (!tokenData?.accessToken || !tokenData.refreshToken) {
        output.blank();
        throw new DeviceFlowError(
          'The API approved the device but its answer held no tokens. Please try again.',
          'invalid_response',
        );
      }

      // Calculate expiration timestamp
      const expiresAt = Date.now() + tokenData.expiresIn * 1000;

      const tokens: AuthTokens = {
        accessToken: tokenData.accessToken,
        refreshToken: tokenData.refreshToken,
        expiresAt,
      };

      // Save tokens
      saveTokens(tokens);
      output.blank();

      return tokens;
    }

    const errorCode = deviceTokenErrorCode(body);

    switch (errorCode) {
      case 'authorization_pending':
        // User hasn't approved yet, continue polling
        process.stdout.write('.');
        continue;

      case 'slow_down':
        // Polling too fast: wait 5 seconds longer from now on (RFC 8628)
        pollInterval += 5000;
        process.stdout.write('s');
        continue;

      case 'expired_token':
        output.blank();
        throw new DeviceFlowError(
          'The authorization code expired before it was approved. Run the login again.',
          errorCode,
        );

      case 'access_denied':
        output.blank();
        throw new DeviceFlowError(
          'Authorization was denied in the browser. This device was not signed in.',
          errorCode,
        );

      case 'invalid_grant':
      case 'invalid_request':
      case 'invalid_client':
      case 'unauthorized_client':
      case 'unsupported_grant_type':
        // The API will never approve this code: stop now
        output.blank();
        throw new DeviceFlowError(
          `The API refused the device code (${errorCode}). Run the login again.`,
          errorCode,
        );

      default:
        // An answer this CLI does not understand (an unparseable body, an
        // unknown code, an older API that wraps its errors). Keep trying,
        // but only until the code expires.
        lastProblem = errorCode
          ? `the API answered "${errorCode}" (HTTP ${tokenResponse.status})`
          : `the API answered HTTP ${tokenResponse.status} without an error code`;
        process.stdout.write('?');
        continue;
    }
  }

  output.blank();
  throw new DeviceFlowError(
    lastProblem
      ? `Authorization timed out: the code expired, and at the last attempt ${lastProblem}. Please try again.`
      : 'Authorization timed out: the code expired before it was approved. Please try again.',
    'timeout',
  );
}

/**
 * Refresh the access token using the refresh token
 */
export async function refreshAccessToken(refreshToken: string): Promise<AuthTokens> {
  const response = await fetch(`${config.apiUrl}/auth/refresh`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ refreshToken }),
  });

  if (!response.ok) {
    throw new Error('Failed to refresh token. Please login again.');
  }

  const { data } = (await response.json()) as TokenResponse;

  const expiresAt = Date.now() + data.expiresIn * 1000;

  const tokens: AuthTokens = {
    accessToken: data.accessToken,
    refreshToken: data.refreshToken,
    expiresAt,
  };

  saveTokens(tokens);

  return tokens;
}
