# Device Authorization Flow (RFC 8628)

This guide covers the Device Authorization Flow implementation in the Enterprise Application Foundation.

## Table of Contents

- [Overview](#overview)
- [Use Cases](#use-cases)
- [How It Works](#how-it-works)
- [API Reference](#api-reference)
- [Integration Guides](#integration-guides)
- [Configuration](#configuration)
- [Device Session Management](#device-session-management)
- [Security Considerations](#security-considerations)
- [Error Handling](#error-handling)

---

## Overview

The Device Authorization Flow (defined in [RFC 8628](https://datatracker.ietf.org/doc/html/rfc8628)) is an OAuth 2.0 extension that enables input-constrained devices to obtain user authorization without requiring a web browser on the device itself.

**Key Characteristics:**
- User authenticates on a separate device (phone, computer)
- Device polls for authorization status
- Short, human-readable codes for easy entry
- Secure, standards-compliant implementation

**Benefits:**
- Works on devices without browsers or keyboards
- User-friendly verification process
- Secure by design (hashed codes, rate limiting, expiration)
- Fully compatible with existing OAuth infrastructure

---

## Use Cases

### CLI Applications
Command-line tools that need user authentication without opening a local web browser.

**Example:** A deployment CLI that needs access to your organization's API:
```bash
$ deploy-cli login
Please visit: http://localhost:8319/activate
Enter code: ABCD-1234
Waiting for authorization...
✓ Authorized successfully!
```

### API Reference
Interactive API documentation tools that need authenticated requests.

**Example:** Testing protected endpoints on the API reference page without complex OAuth redirects.

### Mobile Applications
Native mobile apps that want to provide a web-based authorization flow without handling OAuth redirects directly.

### IoT Devices
Smart devices (TVs, thermostats, etc.) with limited input capabilities that need user authorization.

**Example:** A smart TV app displays a code for the user to enter on their phone or computer.

### Third-Party Integrations
External services that need to access your API on behalf of users.

---

## How It Works

### Flow Diagram

```
┌──────────────┐                                  ┌──────────────┐
│    Device    │                                  │     User     │
│ (CLI/App/IoT)│                                  │  (Browser)   │
└──────┬───────┘                                  └──────┬───────┘
       │                                                 │
       │  1. POST /auth/device/code                     │
       ├──────────────────────────────────────►         │
       │                                        │        │
       │  deviceCode: "abc123..."               │        │
       │  userCode: "ABCD-1234"                │        │
       │  verificationUri: "/activate"          │        │
       │◄──────────────────────────────────────         │
       │                                                 │
       │  2. Display code to user                       │
       │  "Visit /activate and enter: ABCD-1234"        │
       │                                                 │
       │                                          3. Navigate to
       │                                             /activate page
       │                                                 │
       │                                          4. Enter code
       │                                             "ABCD-1234"
       │                                                 │
       │                                          5. POST /auth/device/authorize
       │                                             {approve: true}
       │                                                 │
       │  6. POST /auth/device/token                    │
       │     (polling every 5 seconds)                  │
       ├──────────────────────────────────────►         │
       │                                        │        │
       │  Error: authorization_pending          │        │
       │◄──────────────────────────────────────         │
       │                                                 │
       │  7. POST /auth/device/token (retry)            │
       ├──────────────────────────────────────►         │
       │                                        │        │
       │  accessToken: "eyJ..."                │        │
       │  refreshToken: "xyz..."                │        │
       │◄──────────────────────────────────────         │
       │                                                 │
       │  8. Use tokens for API requests                │
       ├──────────────────────────────────────►         │
```

### Step-by-Step Process

#### 1. Device Requests Authorization
The device initiates the flow by requesting a device code pair:

```http
POST /api/auth/device/code
Content-Type: application/json

{
  "clientInfo": {
    "deviceName": "My CLI Tool",
    "userAgent": "My CLI Tool/1.0.0 (linux)"
  }
}
```

#### 2. Server Returns Codes
The API responds with device and user codes:

```json
{
  "data": {
    "deviceCode": "a4f3b8c9d2e1f5a6b7c8d9e0f1a2b3c4",
    "userCode": "ABCD-1234",
    "verificationUri": "http://localhost:8319/activate",
    "verificationUriComplete": "http://localhost:8319/activate?code=ABCD-1234",
    "expiresIn": 900,
    "interval": 5
  }
}
```

#### 3. User Navigates to Activation Page
The user opens the `verificationUri` or `verificationUriComplete` in a web browser and logs in (if not already authenticated).

#### 4. User Enters Code
On the activation page, the user enters the `userCode` displayed by the device. A link with the code (`verificationUriComplete`) fills it in. The page then shows which device is asking and offers **Approve** and **Deny**.

<img src="ux/screenshots/web-device-activate-desktop-dark.png" alt="Authorize Device page on desktop showing the device name, client, IP address, time remaining and the Deny and Approve buttons" width="68%"> <img src="ux/screenshots/web-device-activate-phone-dark.png" alt="Authorize Device page on a phone" width="24%">

#### 5. User Approves or Denies
The frontend calls the authorization endpoint:

```http
POST /api/auth/device/authorize
Authorization: Bearer <user_access_token>
Content-Type: application/json

{
  "userCode": "ABCD-1234",
  "approve": true
}
```

#### 6. Device Polls for Token
Meanwhile, the device continuously polls the token endpoint:

```http
POST /api/auth/device/token
Content-Type: application/json

{
  "deviceCode": "a4f3b8c9d2e1f5a6b7c8d9e0f1a2b3c4"
}
```

**While Pending:**
```json
{
  "error": "authorization_pending",
  "error_description": "User has not yet authorized this device"
}
```

**After Approval:**
```json
{
  "data": {
    "accessToken": "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9...",
    "refreshToken": "a1b2c3d4e5f6g7h8i9j0k1l2m3n4o5p6",
    "tokenType": "Bearer",
    "expiresIn": 900
  }
}
```

#### 7. Device Uses Tokens
The device can now use the access token for authenticated API requests.

---

## API Reference

### Public Endpoints

#### POST /api/auth/device/code
Generate a new device code pair to initiate the device authorization flow.

**Request:**
```json
{
  "clientInfo": {
    "deviceName": "My Application",
    "userAgent": "My Application/1.0.0 (linux)"
  }
}
```

**Request Fields:**
| Field | Type | Required | Description |
|-------|------|----------|-------------|
| `clientInfo` | object | No | Optional metadata about the client device |
| `clientInfo.deviceName` | string | No | Name of the device or application, shown on the activation page |
| `clientInfo.userAgent` | string | No | Client software string, shown on the activation page |

Other keys in `clientInfo` are dropped.

**Response (200 OK):**
```json
{
  "data": {
    "deviceCode": "a4f3b8c9d2e1f5a6b7c8d9e0f1a2b3c4",
    "userCode": "ABCD-1234",
    "verificationUri": "http://localhost:8319/activate",
    "verificationUriComplete": "http://localhost:8319/activate?code=ABCD-1234",
    "expiresIn": 900,
    "interval": 5
  }
}
```

**Response Fields:**
| Field | Type | Description |
|-------|------|-------------|
| `deviceCode` | string | Opaque code for device polling (keep secret) |
| `userCode` | string | Human-readable code for user entry (8 chars, formatted XXXX-XXXX) |
| `verificationUri` | string | URL where user should authorize |
| `verificationUriComplete` | string | URL with user code pre-filled |
| `expiresIn` | number | Code lifetime in seconds (default: 900) |
| `interval` | number | Minimum polling interval in seconds (default: 5) |

---

#### POST /api/auth/device/token
Poll for authorization status and obtain tokens when approved.

**Request:**
```json
{
  "deviceCode": "a4f3b8c9d2e1f5a6b7c8d9e0f1a2b3c4"
}
```

**Request Fields:**
| Field | Type | Required | Description |
|-------|------|----------|-------------|
| `deviceCode` | string | Yes | Device code from /auth/device/code |

**Response (200 OK - Authorized):**
```json
{
  "data": {
    "accessToken": "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9...",
    "refreshToken": "a1b2c3d4e5f6g7h8i9j0k1l2m3n4o5p6",
    "tokenType": "Bearer",
    "expiresIn": 900
  }
}
```

**Response Fields (Success):**
| Field | Type | Description |
|-------|------|-------------|
| `accessToken` | string | JWT access token for API requests |
| `refreshToken` | string | Refresh token for obtaining new access tokens |
| `tokenType` | string | Token type (always "Bearer") |
| `expiresIn` | number | Access token lifetime in seconds |

**Error Responses:**

See [Error Handling](#error-handling) section for detailed error codes and meanings.

---

### Authenticated Endpoints

All authenticated endpoints require a valid JWT access token in the Authorization header:
```
Authorization: Bearer <access_token>
```

#### GET /api/auth/device/activate
Get activation page information and optionally validate a user code.

**Query Parameters:**
| Parameter | Type | Required | Description |
|-----------|------|----------|-------------|
| `code` | string | No | User verification code to validate |

**Request (No Code):**
```http
GET /api/auth/device/activate
Authorization: Bearer <token>
```

**Response (No Code):**
```json
{
  "data": {
    "verificationUri": "http://localhost:8319/activate"
  }
}
```

**Request (With Code):**
```http
GET /api/auth/device/activate?code=ABCD-1234
Authorization: Bearer <token>
```

**Response (With Code):**
```json
{
  "data": {
    "verificationUri": "http://localhost:8319/activate",
    "userCode": "ABCD-1234",
    "clientInfo": {
      "deviceName": "My CLI Tool",
      "userAgent": "My CLI Tool/1.0.0 (linux)"
    },
    "expiresAt": "2024-01-01T12:15:00.000Z"
  }
}
```

**Error Responses:**
- **404 Not Found** - Invalid user code
- **400 Bad Request** - Code has expired or already been processed

---

#### POST /api/auth/device/authorize
Approve or deny a device authorization request.

**Request:**
```json
{
  "userCode": "ABCD-1234",
  "approve": true
}
```

**Request Fields:**
| Field | Type | Required | Description |
|-------|------|----------|-------------|
| `userCode` | string | Yes | User code from the device |
| `approve` | boolean | Yes | true to approve, false to deny |

**Response (200 OK):**
```json
{
  "data": {
    "success": true,
    "message": "Device authorized successfully"
  }
}
```

**Error Responses:**
- **404 Not Found** - Invalid user code
- **400 Bad Request** - Code has expired or already been processed

---

#### GET /api/auth/device/sessions
List the current user's device sessions (see [Device Session Management](#device-session-management)).

**Query Parameters:**
| Parameter | Type | Required | Default | Description |
|-----------|------|----------|---------|-------------|
| `page` | number | No | 1 | Page number |
| `pageSize` | number | No | 10 | Items per page |
| `limit` | number | No | - | Deprecated: older name of `pageSize`, which wins when both are given |

**Request:**
```http
GET /api/auth/device/sessions?page=1&pageSize=10
Authorization: Bearer <token>
```

**Response:**
```json
{
  "data": {
    "items": [
      {
        "id": "uuid-1234",
        "userCode": "ABCD-1234",
        "status": "approved",
        "clientInfo": {
          "deviceName": "My CLI Tool",
          "userAgent": "My CLI Tool/1.0.0 (linux)"
        },
        "createdAt": "2024-01-01T12:00:00.000Z",
        "expiresAt": "2024-01-15T12:00:00.000Z"
      }
    ],
    "total": 5,
    "page": 1,
    "pageSize": 10,
    "totalPages": 1,
    "sessions": [...],
    "limit": 10
  }
}
```

**Deprecated:** `sessions` holds the same list as `items`, and `limit` the same number as `pageSize`. Both are still sent for older clients.

---

#### DELETE /api/auth/device/sessions/:id
Revoke a device session and the refresh tokens issued for it (see [Revoking a Session](#revoking-a-session)).

**Parameters:**
- `id` (path) - Session ID to revoke

**Request:**
```http
DELETE /api/auth/device/sessions/uuid-1234
Authorization: Bearer <token>
```

**Response (200 OK):**
```json
{
  "data": {
    "success": true,
    "message": "Device session revoked successfully"
  }
}
```

**Error Responses:**
- **404 Not Found** - Session not found or doesn't belong to current user

---

## Integration Guides

### CLI Application (Node.js)

```javascript
const axios = require('axios');

const API_BASE = 'http://localhost:8319/api';

async function loginWithDeviceFlow() {
  // Step 1: Request device code
  const codeResponse = await axios.post(`${API_BASE}/auth/device/code`, {
    clientInfo: {
      deviceName: 'My CLI Tool',
      userAgent: `my-cli/1.0.0 (${process.platform})`,
    },
  });

  const { deviceCode, userCode, verificationUriComplete, interval } =
    codeResponse.data.data;

  // Step 2: Display instructions to user
  console.log('\nTo authorize this device:');
  console.log(`1. Visit: ${verificationUriComplete}`);
  console.log(`2. Enter code: ${userCode}`);
  console.log('\nWaiting for authorization...\n');

  // Step 3: Poll for token
  let pollInterval = interval * 1000; // Convert to milliseconds
  let authorized = false;

  while (!authorized) {
    await new Promise(resolve => setTimeout(resolve, pollInterval));

    try {
      const tokenResponse = await axios.post(`${API_BASE}/auth/device/token`, {
        deviceCode,
      });

      // Success! Store tokens
      const { accessToken, refreshToken } = tokenResponse.data.data;
      console.log('✓ Authorized successfully!');

      // Save tokens to config file or environment
      saveTokens(accessToken, refreshToken);
      authorized = true;

    } catch (error) {
      const errorCode = error.response?.data?.error;

      if (errorCode === 'authorization_pending') {
        // Still waiting, continue polling
        process.stdout.write('.');
        continue;
      } else if (errorCode === 'slow_down') {
        // Increase polling interval
        console.log('\nSlowing down polling...');
        pollInterval += 5000;
      } else if (errorCode === 'expired_token') {
        console.error('\n✗ Code expired. Please try again.');
        process.exit(1);
      } else if (errorCode === 'access_denied') {
        console.error('\n✗ Authorization denied.');
        process.exit(1);
      } else {
        console.error('\n✗ Error:', error.message);
        process.exit(1);
      }
    }
  }
}

function saveTokens(accessToken, refreshToken) {
  // Save to config file, environment, or secure storage
  // Implementation depends on your application
}

// Run the login flow
loginWithDeviceFlow().catch(console.error);
```

---

### CLI Application (Python)

```python
import requests
import time
import sys

API_BASE = 'http://localhost:8319/api'

def login_with_device_flow():
    # Step 1: Request device code
    response = requests.post(f'{API_BASE}/auth/device/code', json={
        'clientInfo': {
            'deviceName': 'My Python CLI',
            'userAgent': f'my-python-cli/1.0.0 ({sys.platform})',
        }
    })

    data = response.json()['data']
    device_code = data['deviceCode']
    user_code = data['userCode']
    verification_uri = data['verificationUriComplete']
    interval = data['interval']

    # Step 2: Display instructions
    print('\nTo authorize this device:')
    print(f'1. Visit: {verification_uri}')
    print(f'2. Enter code: {user_code}')
    print('\nWaiting for authorization...\n')

    # Step 3: Poll for token
    poll_interval = interval
    authorized = False

    while not authorized:
        time.sleep(poll_interval)

        try:
            token_response = requests.post(
                f'{API_BASE}/auth/device/token',
                json={'deviceCode': device_code}
            )
            token_response.raise_for_status()

            # Success!
            tokens = token_response.json()['data']
            print('✓ Authorized successfully!')

            # Save tokens
            save_tokens(tokens['accessToken'], tokens['refreshToken'])
            authorized = True

        except requests.HTTPError as e:
            error_data = e.response.json()
            error_code = error_data.get('error')

            if error_code == 'authorization_pending':
                print('.', end='', flush=True)
                continue
            elif error_code == 'slow_down':
                print('\nSlowing down polling...')
                poll_interval += 5
            elif error_code == 'expired_token':
                print('\n✗ Code expired. Please try again.')
                sys.exit(1)
            elif error_code == 'access_denied':
                print('\n✗ Authorization denied.')
                sys.exit(1)
            else:
                print(f'\n✗ Error: {e}')
                sys.exit(1)

def save_tokens(access_token, refresh_token):
    # Save to config file or secure storage
    pass

# Run the login flow
if __name__ == '__main__':
    login_with_device_flow()
```

---

### API Reference Page

On the API reference (`/api/docs`), a [personal access token](API.md#personal-access-tokens) is simpler: create one under **Settings → Access tokens** and enter it under **Authentication**, where `personal-access-token` is preselected. To use device flow instead:

1. **Request Device Code:** Call `POST /api/auth/device/code` from the API reference
2. **Copy User Code:** Note the `userCode` from the response
3. **Authorize in Browser:** Open the `verificationUriComplete` URL
4. **Enter Code:** Input the user code on the activation page
5. **Poll for Token:** Call `POST /api/auth/device/token` with the `deviceCode`
6. **Use Token:** Under **Authentication**, select `web-session` and paste the `accessToken`, without `Bearer`

---

### Mobile Application

For React Native or native mobile apps:

```javascript
// React Native example
import React, { useState, useEffect } from 'react';
import { View, Text, Button, Linking } from 'react-native';
import axios from 'axios';

function DeviceAuthScreen() {
  const [userCode, setUserCode] = useState(null);
  const [verificationUri, setVerificationUri] = useState(null);
  const [deviceCode, setDeviceCode] = useState(null);

  useEffect(() => {
    initiateDeviceAuth();
  }, []);

  async function initiateDeviceAuth() {
    const response = await axios.post('http://localhost:8319/api/auth/device/code', {
      clientInfo: {
        deviceName: 'My Mobile App',
        userAgent: `my-app/1.0.0 (${Platform.OS})`,
      },
    });

    const { deviceCode, userCode, verificationUriComplete, interval } =
      response.data.data;

    setDeviceCode(deviceCode);
    setUserCode(userCode);
    setVerificationUri(verificationUriComplete);

    // Start polling
    pollForAuthorization(deviceCode, interval);
  }

  async function pollForAuthorization(deviceCode, interval) {
    const pollInterval = interval * 1000;

    const poll = async () => {
      try {
        const response = await axios.post('http://localhost:8319/api/auth/device/token', {
          deviceCode,
        });

        // Success! Save tokens and navigate to main app
        const { accessToken, refreshToken } = response.data.data;
        await saveTokens(accessToken, refreshToken);
        navigation.navigate('Home');

      } catch (error) {
        const errorCode = error.response?.data?.error;

        if (errorCode === 'authorization_pending') {
          // Continue polling
          setTimeout(poll, pollInterval);
        } else if (errorCode === 'slow_down') {
          // Increase interval
          setTimeout(poll, pollInterval + 5000);
        } else {
          // Handle error
          console.error('Auth error:', errorCode);
        }
      }
    };

    setTimeout(poll, pollInterval);
  }

  function openVerificationUri() {
    Linking.openURL(verificationUri);
  }

  return (
    <View>
      <Text>To authorize this app:</Text>
      <Text>1. Tap the button below to open your browser</Text>
      <Text>2. Enter this code: {userCode}</Text>
      <Button title="Open Browser" onPress={openVerificationUri} />
      <Text>Waiting for authorization...</Text>
    </View>
  );
}
```

---

## Configuration

### Environment Variables

The API reads these variables. `infra/deploy/compose.yml` passes its whole `.env` file to the API. `infra/compose/base.compose.yml` does not pass these two, so with that stack add them to the `api` service environment; setting them only in `infra/compose/.env` has no effect:

```bash
# Device Authorization Flow (RFC 8628)
DEVICE_CODE_EXPIRY_MINUTES=15
DEVICE_CODE_POLL_INTERVAL=5
```

**Variables:**

| Variable | Type | Default | Description |
|----------|------|---------|-------------|
| `DEVICE_CODE_EXPIRY_MINUTES` | number | 15 | How long device codes remain valid (minutes) |
| `DEVICE_CODE_POLL_INTERVAL` | number | 5 | Minimum time between polling requests (seconds) |

### Configuration Notes

**Expiry Time:**
- **Too short** (< 5 minutes): Users may not have enough time to complete authorization
- **Too long** (> 30 minutes): Increases security risk if codes are leaked
- **Recommended:** 10-15 minutes for most use cases

**Poll Interval:**
- **Too short** (< 3 seconds): Unnecessary server load
- **Too long** (> 10 seconds): Poor user experience
- **Recommended:** 5 seconds for optimal balance

### Backend Configuration

Device auth configuration is loaded in `apps/api/src/config/configuration.ts`:

```typescript
deviceAuth: {
  expiryMinutes: parseInt(process.env.DEVICE_CODE_EXPIRY_MINUTES || '15', 10),
  pollInterval: parseInt(process.env.DEVICE_CODE_POLL_INTERVAL || '5', 10),
}
```

---

## Device Session Management

A device session is a device code that a user approved. The sessions API lists devices that hold a live refresh token, and codes approved but not yet exchanged for tokens. It is an API only: the web app and the CLI have no screen or command for it.

### Viewing Active Sessions

```http
GET /api/auth/device/sessions?page=1&pageSize=10
Authorization: Bearer <token>
```

**Response shows:**
- User code for identification
- Client information (device name, user agent)
- Creation time of the code
- Status `approved`, and the expiry of the device's refresh token (of the code, when not yet exchanged)

### Revoking a Session

```http
DELETE /api/auth/device/sessions/{session_id}
Authorization: Bearer <token>
```

**Effect:**
- The code is marked as denied, so a code not yet exchanged gives no tokens
- Every refresh token issued for the code, rotations included, is revoked in the same transaction. The device's next refresh answers 401, and the user's other sessions are not affected
- Audited `auth.device_session_revoked` (ids and a count)

**Limits:**
- An access token the device already holds works until it expires (15 minutes by default)
- Tokens issued before the migration `20261224170000_refresh_token_device_code` have no link to their device and are not revoked. To cut those off, use **Sign out everywhere else** in Settings > Sign-in and security (`POST /api/auth/logout-others`), or `POST /api/auth/logout-all`. An administrator can use **Sign out of all devices** on the Users page

### Session Lifecycle

1. **Pending**: Code generated, waiting for user authorization
2. **Approved**: User approved, device can obtain tokens (single use)
3. **Denied**: User denied or session revoked
4. **Expired**: Code expired before use or marked as used

**Note:** After a device obtains tokens, its code is marked as expired (used) and the device goes on with refresh tokens, each carrying the code. The session stays listed, as `approved`, while one of them is live. A daily job (02:00) deletes expired codes, but keeps a code while a refresh token that has not expired points at it.

---

## Security Considerations

### Code Format
- **User codes** use only unambiguous characters (no 0/O, 1/I/l)
- 8 characters formatted as `XXXX-XXXX` for easy reading
- Character set: `ABCDEFGHJKLMNPQRSTUVWXYZ23456789`

### Code Hashing
- **Device codes** are hashed (SHA-256) before storage
- Only hashes stored in database, never plaintext
- Prevents code leakage from database compromise

### Rate Limiting
- **Per-device rate limiting** enforced on polling
- If device polls too frequently, returns `slow_down` error
- Prevents polling DoS attacks

### Expiration
- **Time-based expiration**: Default 15 minutes
- **Single-use codes**: Marked as expired after token issuance
- **Automatic cleanup**: Expired codes removed by scheduled task

### User Control
- **Explicit approval required**: Users must actively approve each device
- **Deny option**: Users can explicitly deny authorization
- **Session management**: Revoking a device session, or signing out other devices, revokes the device's refresh tokens
- **Logging**: Approvals, denials and revocations are written to the API log. A revocation is also an `audit_events` row (`auth.device_session_revoked`); approvals and denials are not

### Input Validation
- User codes normalized (uppercase, whitespace removed)
- Client info validated and sanitized
- Device codes validated format and length

### Database Security
- Device codes stored as SHA-256 hashes
- Foreign key constraints prevent orphaned records
- Indexes optimize lookup performance

---

## Error Handling

The token endpoint answers with the OAuth 2.0 error codes of RFC 8628. Every error is status 400 with the body below, sent as is and not in the API's usual error envelope. (A request body without `deviceCode` is a validation error in the usual envelope.)

### Error Response Format

```json
{
  "error": "authorization_pending",
  "error_description": "User has not yet authorized this device"
}
```

### Error Codes

#### authorization_pending
**Status:** 400 Bad Request
**Meaning:** User has not yet authorized the device
**Action:** Continue polling at specified interval

```json
{
  "error": "authorization_pending",
  "error_description": "User has not yet authorized this device"
}
```

---

#### slow_down
**Status:** 400 Bad Request
**Meaning:** Device is polling too frequently
**Action:** Increase polling interval by at least 5 seconds

```json
{
  "error": "slow_down",
  "error_description": "Polling too frequently. Please slow down."
}
```

**Client Implementation:**
```javascript
if (error === 'slow_down') {
  pollInterval += 5000; // Add 5 seconds
}
```

---

#### expired_token
**Status:** 400 Bad Request
**Meaning:** Device code has expired
**Action:** Start a new device flow (request new code)

```json
{
  "error": "expired_token",
  "error_description": "The device code has expired"
}
```

---

#### access_denied
**Status:** 400 Bad Request
**Meaning:** User denied authorization, or revoked the session before the exchange
**Action:** Inform user and stop polling

```json
{
  "error": "access_denied",
  "error_description": "User denied the authorization request"
}
```

---

#### invalid_grant
**Status:** 400 Bad Request
**Meaning:** Invalid device code provided
**Action:** Verify device code and restart flow if necessary

```json
{
  "error": "invalid_grant",
  "error_description": "Invalid device code"
}
```

---

### Error Handling Best Practices

**Polling Loop:**
```javascript
async function pollForToken(deviceCode, interval) {
  let pollInterval = interval * 1000;

  while (true) {
    await sleep(pollInterval);

    try {
      const tokens = await requestToken(deviceCode);
      return tokens; // Success!

    } catch (error) {
      switch (error.code) {
        case 'authorization_pending':
          // Continue polling
          continue;

        case 'slow_down':
          // Increase interval
          pollInterval += 5000;
          continue;

        case 'expired_token':
          throw new Error('Code expired. Please restart authentication.');

        case 'access_denied':
          throw new Error('Authorization denied by user.');

        default:
          throw new Error(`Unexpected error: ${error.message}`);
      }
    }
  }
}
```

**User Feedback:**
- Show "Waiting for authorization..." during `authorization_pending`
- Display error messages clearly for `expired_token` and `access_denied`
- Handle `slow_down` silently (no user notification needed)

---

## Troubleshooting

### "Invalid user code" (404 Not Found)

**Cause:** User entered wrong code or code doesn't exist

**Solutions:**
1. Verify the user code is entered correctly (case-insensitive)
2. Check that the code hasn't expired (15 minutes default)
3. Ensure database is seeded and running

---

### "This code has expired" (400 Bad Request)

**Cause:** More than 15 minutes (default) elapsed since code generation

**Solutions:**
1. Restart the device authorization flow
2. Increase `DEVICE_CODE_EXPIRY_MINUTES` if users need more time

---

### "This code has already been processed" (400 Bad Request)

**Cause:** Code already approved or denied by user

**Solutions:**
1. If approved: device should have received tokens
2. If denied: restart authorization flow
3. Don't attempt to reuse codes

---

### Polling Returns "slow_down" Repeatedly

**Cause:** Device polling too frequently

**Solutions:**
1. Respect the `interval` returned in the initial response
2. Increase polling interval when `slow_down` received
3. Check `DEVICE_CODE_POLL_INTERVAL` configuration

---

### Tokens Not Returned After Approval

**Possible Causes:**
1. Device stopped polling before approval completed
2. Network connectivity issues
3. User account disabled

**Solutions:**
1. Ensure continuous polling until success or explicit error
2. Check API logs for detailed error information
3. Verify user account is active

---

## Additional Resources

- **RFC 8628 Specification:** https://datatracker.ietf.org/doc/html/rfc8628
- **API Documentation:** http://localhost:8319/api/docs
- **Security Architecture:** [SECURITY-ARCHITECTURE.md](SECURITY-ARCHITECTURE.md)
- **API Reference:** [API.md](API.md)

---

## Summary

The Device Authorization Flow provides a secure, user-friendly way for input-constrained devices to obtain user authorization. Key features include:

- Standards-compliant RFC 8628 implementation
- Secure code generation and hashing
- Rate limiting and expiration protection
- User-friendly short codes (XXXX-XXXX format)
- Full session management capabilities
- Comprehensive error handling

For questions or issues, refer to the main documentation or contact the development team.
