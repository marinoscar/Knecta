import { z } from 'zod';
import { component } from '../openapi/response-schema';

export const DeviceCodeSchema = component(
  'DeviceCode',
  z.object({
    deviceCode: z.string().describe('Device verification code (opaque string for device)'),
    userCode: z.string().describe('User verification code (human-readable)'),
    verificationUri: z.string().describe('End-user verification URI'),
    verificationUriComplete: z.string().describe('Complete verification URI with user code pre-filled'),
    expiresIn: z.number().describe('Lifetime in seconds of device_code and user_code'),
    interval: z.number().describe('Minimum polling interval in seconds'),
  }).describe('A device code, after RFC 8628.'),
);

export const DeviceTokensSchema = component(
  'DeviceTokens',
  z.object({
    accessToken: z.string().describe('JWT access token'),
    refreshToken: z.string().describe('Refresh token for obtaining new access tokens'),
    tokenType: z.string().describe('Token type (always Bearer)'),
    expiresIn: z.number().describe('Access token lifetime in seconds'),
  }).describe('Tokens of an approved device.'),
);

export const DeviceActivationSchema = component(
  'DeviceActivation',
  z.object({
    verificationUri: z.string().describe('Verification URI base'),
    userCode: z.string().optional().describe('User verification code (if provided in query)'),
    clientInfo: z.record(z.unknown()).optional().describe('Client information for the device (if code is valid)'),
    expiresAt: z.string().optional().describe('Expiration timestamp (if code is valid)'),
  }).describe('What the activation page shows.'),
);

export const DeviceDecisionResultSchema = component(
  'DeviceDecisionResult',
  z.object({
    success: z.boolean().describe('Whether the operation was successful'),
    message: z.string().describe('Result message'),
  }).describe('Outcome of approving, denying or revoking a device.'),
);

export const DeviceSessionSchema = component(
  'DeviceSession',
  z.object({
    id: z.string().describe('Device session ID'),
    userCode: z.string().describe('User verification code'),
    status: z.string().describe('Device status: pending, approved, denied or expired'),
    clientInfo: z.record(z.unknown()).optional().describe('Client information'),
    createdAt: z.string().describe('When the device was authorized'),
    expiresAt: z.string().describe('When the session expires'),
  }).describe('A device that is signed in.'),
);

export const DeviceSessionPageSchema = component(
  'DeviceSessionPage',
  z.object({
    sessions: z.array(DeviceSessionSchema).describe('Array of device sessions'),
    total: z.number().describe('Total count of sessions'),
    page: z.number().describe('Current page number'),
    limit: z.number().describe('Page size'),
  }).describe('One page of device sessions.'),
);
