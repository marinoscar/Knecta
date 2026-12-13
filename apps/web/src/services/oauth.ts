// API functions of the OAuth / MCP hosted-clients endpoints (epic #92, contract §5).
// Every call goes through the shared `api` client: the web JWT in the
// Authorization header, never a cookie, so the consent POST cannot be forged
// cross-site.
import { api } from './api';
import type {
  CreateOAuthClientBody,
  CreateOAuthClientResponse,
  McpInfo,
  OAuthClient,
  OAuthClientListParams,
  OAuthConsentRequest,
  OAuthDecisionBody,
  OAuthDecisionResponse,
  OAuthGrant,
  UpdateOAuthClientBody,
} from '../types/oauth';

const enc = encodeURIComponent;

// --- Consent -----------------------------------------------------------------

export function getConsentRequest(id: string): Promise<OAuthConsentRequest> {
  return api.get<OAuthConsentRequest>(`/oauth/requests/${enc(id)}`);
}

export function decideConsentRequest(id: string, body: OAuthDecisionBody): Promise<OAuthDecisionResponse> {
  return api.post<OAuthDecisionResponse>(`/oauth/requests/${enc(id)}/decision`, body);
}

// --- The signed-in person's connected apps -----------------------------------

export function getMyGrants(): Promise<OAuthGrant[]> {
  return api.get<OAuthGrant[]>('/oauth/grants');
}

export function revokeMyGrant(id: string): Promise<void> {
  return api.delete<void>(`/oauth/grants/${enc(id)}`);
}

export function getMcpInfo(): Promise<McpInfo> {
  return api.get<McpInfo>('/oauth/mcp-info');
}

// --- Administration ----------------------------------------------------------

export function getOAuthClients(params: OAuthClientListParams = {}): Promise<OAuthClient[]> {
  const query = new URLSearchParams();
  if (params.source) query.set('source', params.source);
  if (params.includeDisabled !== undefined) query.set('includeDisabled', String(params.includeDisabled));
  const qs = query.toString();
  return api.get<OAuthClient[]>(`/oauth/clients${qs ? `?${qs}` : ''}`);
}

export function createOAuthClient(body: CreateOAuthClientBody): Promise<CreateOAuthClientResponse> {
  return api.post<CreateOAuthClientResponse>('/oauth/clients', body);
}

export function updateOAuthClient(id: string, body: UpdateOAuthClientBody): Promise<OAuthClient> {
  return api.patch<OAuthClient>(`/oauth/clients/${enc(id)}`, body);
}

export function rotateOAuthClientSecret(id: string): Promise<{ clientSecret: string }> {
  return api.post<{ clientSecret: string }>(`/oauth/clients/${enc(id)}/rotate-secret`);
}
