const API_BASE_URL = import.meta.env.VITE_API_BASE_URL || '/api';

interface RequestOptions extends RequestInit {
  skipAuth?: boolean;
  /** Sees the final successful response before its body is read (response headers such as X-Total-Count). */
  onResponse?: (response: Response) => void;
}

class ApiService {
  private accessToken: string | null = null;
  private refreshPromise: Promise<boolean> | null = null;

  setAccessToken(token: string | null) {
    this.accessToken = token;
  }

  getAccessToken(): string | null {
    return this.accessToken;
  }

  private async request<T>(
    endpoint: string,
    options: RequestOptions = {},
  ): Promise<T> {
    const { skipAuth = false, onResponse, ...fetchOptions } = options;

    const headers: HeadersInit = {
      ...fetchOptions.headers,
    };

    // Only set Content-Type for requests with a body (Fastify 5 is strict about this)
    if (fetchOptions.body) {
      (headers as Record<string, string>)['Content-Type'] = 'application/json';
    }

    if (!skipAuth && this.accessToken) {
      (headers as Record<string, string>)['Authorization'] = `Bearer ${this.accessToken}`;
    }

    const response = await fetch(`${API_BASE_URL}${endpoint}`, {
      ...fetchOptions,
      headers,
      credentials: 'include', // Include cookies for refresh token
    });

    if (response.status === 401 && !skipAuth) {
      // Try to refresh token (only once, avoid infinite loops)
      const refreshed = await this.refreshToken();
      if (refreshed) {
        // Update authorization header with new token and retry ONCE
        const retryHeaders: HeadersInit = {
          'Content-Type': 'application/json',
          ...fetchOptions.headers,
          'Authorization': `Bearer ${this.accessToken}`,
        };

        const retryResponse = await fetch(`${API_BASE_URL}${endpoint}`, {
          ...fetchOptions,
          headers: retryHeaders,
          credentials: 'include',
        });

        if (!retryResponse.ok) {
          const error = await retryResponse.json().catch(() => ({}));
          throw new ApiError(
            error.message || 'Request failed',
            retryResponse.status,
            error.code,
            error.details,
          );
        }

        onResponse?.(retryResponse);
        if (retryResponse.status === 204) {
          return undefined as T;
        }

        const data = await retryResponse.json();
        return data.data ?? data;
      }
      throw new ApiError('Unauthorized', 401);
    }

    if (!response.ok) {
      const error = await response.json().catch(() => ({}));
      throw new ApiError(
        error.message || 'Request failed',
        response.status,
        error.code,
        error.details,
      );
    }

    onResponse?.(response);
    // Handle 204 No Content
    if (response.status === 204) {
      return undefined as T;
    }

    const data = await response.json();
    return data.data ?? data;
  }

  async refreshToken(): Promise<boolean> {
    // If a refresh is already in progress, wait for it
    if (this.refreshPromise) {
      return this.refreshPromise;
    }

    // Start a new refresh
    this.refreshPromise = this.doRefreshToken();

    try {
      return await this.refreshPromise;
    } finally {
      this.refreshPromise = null;
    }
  }

  private async doRefreshToken(): Promise<boolean> {
    try {
      const response = await fetch(`${API_BASE_URL}/auth/refresh`, {
        method: 'POST',
        credentials: 'include',
      });

      if (!response.ok) {
        this.accessToken = null;
        return false;
      }

      const responseData = await response.json();
      // Unwrap the { data: { accessToken } } structure from TransformInterceptor
      const tokenData = responseData.data ?? responseData;

      // Validate that we actually got a token
      if (!tokenData.accessToken || typeof tokenData.accessToken !== 'string') {
        this.accessToken = null;
        return false;
      }

      this.accessToken = tokenData.accessToken;
      return true;
    } catch {
      this.accessToken = null;
      return false;
    }
  }

  /**
   * A GET whose body is not the JSON envelope (a file export): the raw
   * response, with the same auth and single refresh retry as `request`.
   * Throws an ApiError on a non-2xx status.
   */
  async getRaw(endpoint: string): Promise<Response> {
    const send = () =>
      fetch(`${API_BASE_URL}${endpoint}`, {
        method: 'GET',
        headers: this.accessToken ? { Authorization: `Bearer ${this.accessToken}` } : {},
        credentials: 'include',
      });
    let response = await send();
    if (response.status === 401 && (await this.refreshToken())) response = await send();
    if (!response.ok) {
      const error = await response.json().catch(() => ({}));
      throw new ApiError(error.message || 'Request failed', response.status, error.code, error.details);
    }
    return response;
  }

  // Generic methods
  get<T>(endpoint: string, options?: RequestOptions) {
    return this.request<T>(endpoint, { ...options, method: 'GET' });
  }

  post<T>(endpoint: string, body?: unknown, options?: RequestOptions) {
    return this.request<T>(endpoint, {
      ...options,
      method: 'POST',
      body: body ? JSON.stringify(body) : undefined,
    });
  }

  put<T>(endpoint: string, body?: unknown, options?: RequestOptions) {
    return this.request<T>(endpoint, {
      ...options,
      method: 'PUT',
      body: body ? JSON.stringify(body) : undefined,
    });
  }

  patch<T>(endpoint: string, body?: unknown, options?: RequestOptions) {
    return this.request<T>(endpoint, {
      ...options,
      method: 'PATCH',
      body: body ? JSON.stringify(body) : undefined,
    });
  }

  delete<T>(endpoint: string, options?: RequestOptions) {
    return this.request<T>(endpoint, { ...options, method: 'DELETE' });
  }
}

export class ApiError extends Error {
  constructor(
    message: string,
    public status: number,
    public code?: string,
    public details?: unknown,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

export const api = new ApiService();

// Import types
import type {
  AllowlistResponse,
  AllowedEmailEntry,
  UsersResponse,
  UserListItem,
  DeviceActivationInfo,
  DeviceAuthorizationResponse,
  ConnectionsResponse,
  DataConnection,
  CreateConnectionPayload,
  UpdateConnectionPayload,
  TestConnectionPayload,
  ConnectionTestResult,
  SemanticModelsResponse,
  SemanticModel,
  SemanticModelValidation,
  SemanticModelRun,
  CreateRunPayload,
  ColumnInfo,
  LLMProviderInfo,
  LLMProviderDetail,
  CreateLlmProviderRequest,
  UpdateLlmProviderRequest,
  OntologiesResponse,
  Ontology,
  CreateOntologyPayload,
  OntologyDeletionPreview,
  OntologyGraph,
  OntologyGraphDataset,
  OntologyGraphOverview,
  OntologyGraphSearchResponse,
  VerifiedQuery,
  VerifiedQueriesResponse,
  VerifiedQueryPayload,
  VerifiedQueryStatus,
  VerifiedQueryValidation,
  AnswerFeedback,
  AnswerFeedbackPayload,
  AnswerFeedbackQueueItem,
  AnswerFeedbackQueueResponse,
  AnswerFeedbackRating,
  AnswerFeedbackReviewStatus,
  AnswerReview,
  AnswerReviewPayload,
  OntologyValueIndexStatus,
  DataChatsResponse,
  DataChat,
  StarterQuestionsResponse,
  LlmTraceRecord,
  ChatShareInfo,
  SharedChatData,
  DataImport,
  DataImportRun,
  DataImportsResponse,
  DataImportRunsResponse,
  SheetPreviewResult,
  AboutInfo,
  HomeSummary,
  AgentMode,
  AnswerNowResponse,
  DataAgentFeatures,
} from '../types';

// About API (which commit is deployed; `system_settings:read`)
export async function getAbout(): Promise<AboutInfo> {
  return api.get<AboutInfo>('/admin/about');
}

// Home summary (HOME.2): one request for everything home shows
export async function getHomeSummary(): Promise<HomeSummary> {
  return api.get<HomeSummary>('/home/summary');
}

// Allowlist API
export async function getAllowlist(params?: {
  page?: number;
  pageSize?: number;
  search?: string;
  status?: 'all' | 'pending' | 'claimed';
}): Promise<AllowlistResponse> {
  const searchParams = new URLSearchParams();
  if (params?.page) searchParams.set('page', String(params.page));
  if (params?.pageSize) searchParams.set('pageSize', String(params.pageSize));
  if (params?.search) searchParams.set('search', params.search);
  if (params?.status) searchParams.set('status', params.status);

  return api.get<AllowlistResponse>(`/allowlist?${searchParams}`);
}

export async function addToAllowlist(
  email: string,
  notes?: string,
): Promise<AllowedEmailEntry> {
  return api.post<AllowedEmailEntry>('/allowlist', { email, notes });
}

export async function removeFromAllowlist(id: string): Promise<void> {
  await api.delete<void>(`/allowlist/${id}`);
}

// Users API
export async function getUsers(params?: {
  page?: number;
  pageSize?: number;
  search?: string;
  role?: string;
  isActive?: boolean;
}): Promise<UsersResponse> {
  const searchParams = new URLSearchParams();
  if (params?.page) searchParams.set('page', String(params.page));
  if (params?.pageSize) searchParams.set('pageSize', String(params.pageSize));
  if (params?.search) searchParams.set('search', params.search);
  if (params?.role) searchParams.set('role', params.role);
  if (params?.isActive !== undefined)
    searchParams.set('isActive', String(params.isActive));

  return api.get<UsersResponse>(`/users?${searchParams}`);
}

export async function updateUser(
  id: string,
  data: { displayName?: string; isActive?: boolean },
): Promise<UserListItem> {
  return api.patch<UserListItem>(`/users/${id}`, data);
}

export async function updateUserRoles(
  id: string,
  roles: string[],
): Promise<UserListItem> {
  return api.put<UserListItem>(`/users/${id}/roles`, { roles });
}

// Device Activation API
export async function getDeviceActivationInfo(
  userCode: string,
): Promise<DeviceActivationInfo> {
  return api.get<DeviceActivationInfo>(`/auth/device/activate?code=${userCode}`);
}

export async function authorizeDevice(
  userCode: string,
  approve: boolean,
): Promise<DeviceAuthorizationResponse> {
  return api.post<DeviceAuthorizationResponse>('/auth/device/authorize', {
    userCode,
    approve,
  });
}

// Connections API
export async function getConnections(params?: {
  page?: number;
  pageSize?: number;
  search?: string;
  dbType?: string;
  sortBy?: string;
  sortOrder?: 'asc' | 'desc';
}): Promise<ConnectionsResponse> {
  const searchParams = new URLSearchParams();
  if (params?.page) searchParams.set('page', String(params.page));
  if (params?.pageSize) searchParams.set('pageSize', String(params.pageSize));
  if (params?.search) searchParams.set('search', params.search);
  if (params?.dbType) searchParams.set('dbType', params.dbType);
  if (params?.sortBy) searchParams.set('sortBy', params.sortBy);
  if (params?.sortOrder) searchParams.set('sortOrder', params.sortOrder);

  return api.get<ConnectionsResponse>(`/connections?${searchParams}`);
}

export async function getConnection(id: string): Promise<DataConnection> {
  return api.get<DataConnection>(`/connections/${id}`);
}

export async function createConnection(
  data: CreateConnectionPayload,
): Promise<DataConnection> {
  return api.post<DataConnection>('/connections', data);
}

export async function updateConnection(
  id: string,
  data: UpdateConnectionPayload,
): Promise<DataConnection> {
  return api.patch<DataConnection>(`/connections/${id}`, data);
}

export async function deleteConnection(id: string): Promise<void> {
  await api.delete<void>(`/connections/${id}`);
}

export async function testNewConnection(
  data: TestConnectionPayload,
): Promise<ConnectionTestResult> {
  return api.post<ConnectionTestResult>('/connections/test', data);
}

export async function testExistingConnection(
  id: string,
): Promise<ConnectionTestResult> {
  return api.post<ConnectionTestResult>(`/connections/${id}/test`);
}

// ==========================================
// Semantic Models API
// ==========================================

export async function getSemanticModels(params?: {
  page?: number;
  pageSize?: number;
  search?: string;
  status?: string;
  connectionId?: string;
  sortBy?: string;
  sortOrder?: 'asc' | 'desc';
}): Promise<SemanticModelsResponse> {
  const searchParams = new URLSearchParams();
  if (params?.page) searchParams.set('page', String(params.page));
  if (params?.pageSize) searchParams.set('pageSize', String(params.pageSize));
  if (params?.search) searchParams.set('search', params.search);
  if (params?.status) searchParams.set('status', params.status);
  if (params?.connectionId) searchParams.set('connectionId', params.connectionId);
  if (params?.sortBy) searchParams.set('sortBy', params.sortBy);
  if (params?.sortOrder) searchParams.set('sortOrder', params.sortOrder);
  const query = searchParams.toString();
  return api.get<SemanticModelsResponse>(`/semantic-models${query ? `?${query}` : ''}`);
}

export async function getSemanticModel(id: string): Promise<SemanticModel> {
  return api.get<SemanticModel>(`/semantic-models/${id}`);
}

/**
 * Update a semantic model. With `modelVersion` the API checks it (`If-Match`)
 * and answers 409 `MODEL_VERSION_STALE` when the model changed since.
 */
export async function updateSemanticModel(
  id: string,
  data: { name?: string; description?: string; model?: Record<string, unknown> },
  modelVersion?: number,
): Promise<SemanticModel & { validation?: { fixedIssues: string[]; warnings: string[] } }> {
  return api.patch<SemanticModel & { validation?: { fixedIssues: string[]; warnings: string[] } }>(
    `/semantic-models/${id}`,
    data,
    modelVersion !== undefined ? { headers: { 'If-Match': `"${modelVersion}"` } } : undefined,
  );
}

export async function deleteSemanticModel(id: string): Promise<void> {
  await api.delete<void>(`/semantic-models/${id}`);
}

export async function validateSemanticModel(model: Record<string, unknown>): Promise<SemanticModelValidation> {
  return api.post<SemanticModelValidation>('/semantic-models/validate', { model });
}

export async function exportSemanticModelYaml(id: string): Promise<{ yaml: string; name: string }> {
  return api.get<{ yaml: string; name: string }>(`/semantic-models/${id}/yaml`);
}

export async function getSemanticModelRuns(modelId: string): Promise<SemanticModelRun[]> {
  return api.get<SemanticModelRun[]>(`/semantic-models/${modelId}/runs`);
}

export async function createSemanticModelRun(data: CreateRunPayload): Promise<SemanticModelRun> {
  return api.post<SemanticModelRun>('/semantic-models/runs', data);
}

export async function getSemanticModelRun(runId: string): Promise<SemanticModelRun> {
  return api.get<SemanticModelRun>(`/semantic-models/runs/${runId}`);
}

export async function cancelSemanticModelRun(runId: string): Promise<SemanticModelRun> {
  return api.post<SemanticModelRun>(`/semantic-models/runs/${runId}/cancel`);
}

export async function listAllRuns(opts?: {
  page?: number;
  pageSize?: number;
  status?: string;
}): Promise<{ items: SemanticModelRun[]; total: number; page: number; pageSize: number; totalPages: number }> {
  const params = new URLSearchParams();
  if (opts?.page) params.set('page', String(opts.page));
  if (opts?.pageSize) params.set('pageSize', String(opts.pageSize));
  if (opts?.status) params.set('status', opts.status);
  const query = params.toString();
  return api.get(`/semantic-models/runs${query ? `?${query}` : ''}`);
}

export async function deleteSemanticModelRun(runId: string): Promise<void> {
  await api.delete<void>(`/semantic-models/runs/${runId}`);
}

// ==========================================
// Discovery API
// ==========================================

export async function getConnectionColumns(connectionId: string, database: string, schema: string, table: string): Promise<ColumnInfo[]> {
  return api.get<ColumnInfo[]>(`/connections/${connectionId}/databases/${encodeURIComponent(database)}/schemas/${encodeURIComponent(schema)}/tables/${encodeURIComponent(table)}/columns`);
}

// ==========================================
// LLM Providers API
// ==========================================

export async function getLlmProviders(): Promise<{ providers: LLMProviderInfo[] }> {
  return api.get<{ providers: LLMProviderInfo[] }>('/llm/providers');
}

export async function getLlmProviderById(id: string): Promise<LLMProviderDetail> {
  return api.get<LLMProviderDetail>(`/llm/providers/${id}`);
}

export async function createLlmProvider(data: CreateLlmProviderRequest): Promise<LLMProviderDetail> {
  return api.post<LLMProviderDetail>('/llm/providers', data);
}

export async function updateLlmProvider(id: string, data: UpdateLlmProviderRequest): Promise<LLMProviderDetail> {
  return api.patch<LLMProviderDetail>(`/llm/providers/${id}`, data);
}

export async function deleteLlmProvider(id: string): Promise<void> {
  return api.delete<void>(`/llm/providers/${id}`);
}

export async function testLlmProvider(id: string): Promise<{ success: boolean; message: string }> {
  return api.post<{ success: boolean; message: string }>(`/llm/providers/${id}/test`);
}

// ==========================================
// Ontologies API
// ==========================================

export async function getOntologies(params?: {
  page?: number;
  pageSize?: number;
  search?: string;
  status?: string;
  sortBy?: string;
  sortOrder?: 'asc' | 'desc';
  /** Only ontologies switched on (true) or off (false) for the Data Agent. */
  dataAgentEnabled?: boolean;
}): Promise<OntologiesResponse> {
  const searchParams = new URLSearchParams();
  if (params?.page) searchParams.set('page', String(params.page));
  if (params?.pageSize) searchParams.set('pageSize', String(params.pageSize));
  if (params?.search) searchParams.set('search', params.search);
  if (params?.status) searchParams.set('status', params.status);
  if (params?.sortBy) searchParams.set('sortBy', params.sortBy);
  if (params?.sortOrder) searchParams.set('sortOrder', params.sortOrder);
  if (params?.dataAgentEnabled !== undefined) searchParams.set('dataAgentEnabled', String(params.dataAgentEnabled));
  const query = searchParams.toString();
  return api.get<OntologiesResponse>(`/ontologies${query ? `?${query}` : ''}`);
}

export async function getOntology(id: string): Promise<Ontology> {
  return api.get<Ontology>(`/ontologies/${id}`);
}

/** Switch an ontology on or off for the Data Agent (`ontologies:write`). */
export async function updateOntology(id: string, data: { dataAgentEnabled: boolean }): Promise<Ontology> {
  return api.patch<Ontology>(`/ontologies/${id}`, data);
}

export async function createOntology(data: CreateOntologyPayload): Promise<Ontology> {
  return api.post<Ontology>('/ontologies', data);
}

/** Starts the deletion in the background (202): the ontology comes back `deleting`, with its `deletion`. */
export async function deleteOntology(id: string): Promise<Ontology> {
  return api.delete<Ontology>(`/ontologies/${id}`);
}

/** Continues a deletion that stopped (202; 409 `DELETION_RUNNING`). */
export async function continueOntologyDeletion(id: string): Promise<Ontology> {
  return api.post<Ontology>(`/ontologies/${id}/deletion/continue`);
}

/** What a deletion would take away, for its confirmation. */
export async function getOntologyDeletionPreview(id: string): Promise<OntologyDeletionPreview> {
  return api.get<OntologyDeletionPreview>(`/ontologies/${id}/deletion/preview`);
}

/** Starts a rebuild in the background (202): the ontology comes back `creating`, with its running `build`. */
export async function rebuildOntology(id: string): Promise<Ontology> {
  return api.post<Ontology>(`/ontologies/${id}/rebuild`);
}

/** Continues the last build from its first failed step, in the background (202). */
export async function retryOntologyBuild(id: string): Promise<Ontology> {
  return api.post<Ontology>(`/ontologies/${id}/build/retry`);
}

// Verified queries (DA2.15): listing needs ontologies:read, changes ontologies:write

export async function getVerifiedQueries(
  ontologyId: string,
  status?: VerifiedQueryStatus,
): Promise<VerifiedQueriesResponse> {
  return api.get<VerifiedQueriesResponse>(
    `/ontologies/${ontologyId}/verified-queries${status ? `?status=${status}` : ''}`,
  );
}

export async function createVerifiedQuery(ontologyId: string, data: VerifiedQueryPayload): Promise<VerifiedQuery> {
  return api.post<VerifiedQuery>(`/ontologies/${ontologyId}/verified-queries`, data);
}

export async function updateVerifiedQuery(
  ontologyId: string,
  queryId: string,
  data: Partial<VerifiedQueryPayload>,
): Promise<VerifiedQuery> {
  return api.patch<VerifiedQuery>(`/ontologies/${ontologyId}/verified-queries/${queryId}`, data);
}

export async function deleteVerifiedQuery(ontologyId: string, queryId: string): Promise<void> {
  await api.delete<void>(`/ontologies/${ontologyId}/verified-queries/${queryId}`);
}

export async function validateVerifiedQuery(
  ontologyId: string,
  queryId: string,
  /** The connection to check it on, when its SQL does not tell (#648). */
  sourceKey?: string,
): Promise<{ validation: VerifiedQueryValidation; item: VerifiedQuery }> {
  return api.post<{ validation: VerifiedQueryValidation; item: VerifiedQuery }>(
    `/ontologies/${ontologyId}/verified-queries/${queryId}/validate`,
    sourceKey ? { sourceKey } : undefined,
  );
}

// Answer feedback (DA4.18): the chat owner rates an answer (data_agent:write);
// reviewers with ontologies:write see the ontology's queue and set a review status.

export async function putAnswerFeedback(
  chatId: string,
  messageId: string,
  data: AnswerFeedbackPayload,
): Promise<AnswerFeedback> {
  return api.put<AnswerFeedback>(`/data-agent/chats/${chatId}/messages/${messageId}/feedback`, data);
}

export async function deleteAnswerFeedback(chatId: string, messageId: string): Promise<void> {
  await api.delete<void>(`/data-agent/chats/${chatId}/messages/${messageId}/feedback`);
}

export async function getAnswerFeedbackQueue(
  ontologyId: string,
  params: { page?: number; pageSize?: number; reviewStatus?: AnswerFeedbackReviewStatus; rating?: AnswerFeedbackRating } = {},
): Promise<AnswerFeedbackQueueResponse> {
  const query = new URLSearchParams();
  if (params.page) query.set('page', String(params.page));
  if (params.pageSize) query.set('pageSize', String(params.pageSize));
  if (params.reviewStatus) query.set('reviewStatus', params.reviewStatus);
  if (params.rating) query.set('rating', params.rating);
  const qs = query.toString();
  return api.get<AnswerFeedbackQueueResponse>(`/ontologies/${ontologyId}/answer-feedback${qs ? `?${qs}` : ''}`);
}

export async function updateAnswerFeedbackReview(
  ontologyId: string,
  feedbackId: string,
  reviewStatus: AnswerFeedbackReviewStatus,
): Promise<AnswerFeedbackQueueItem> {
  return api.patch<AnswerFeedbackQueueItem>(`/ontologies/${ontologyId}/answer-feedback/${feedbackId}`, { reviewStatus });
}

/** The review of one answer (DIAG2.3, `ontologies:write`); null when there is none. */
export async function getAnswerReview(ontologyId: string, messageId: string): Promise<AnswerReview | null> {
  try {
    return await api.get<AnswerReview>(`/ontologies/${ontologyId}/answer-reviews/${messageId}`);
  } catch (err) {
    if (err instanceof ApiError && err.status === 404) return null;
    throw err;
  }
}

/** Replaces the whole review: a field left out would be cleared. 422 `REVIEW_INVALID` names the fields. */
export async function putAnswerReview(ontologyId: string, messageId: string, data: AnswerReviewPayload): Promise<AnswerReview> {
  return api.put<AnswerReview>(`/ontologies/${ontologyId}/answer-reviews/${messageId}`, data);
}

export async function deleteAnswerReview(ontologyId: string, messageId: string): Promise<void> {
  await api.delete(`/ontologies/${ontologyId}/answer-reviews/${messageId}`);
}

export async function getOntologyValueIndex(id: string): Promise<OntologyValueIndexStatus> {
  return api.get<OntologyValueIndexStatus>(`/ontologies/${id}/values`);
}

export async function refreshOntologyValueIndex(id: string): Promise<OntologyValueIndexStatus> {
  return api.post<OntologyValueIndexStatus>(`/ontologies/${id}/values/refresh`);
}

export async function getOntologyGraph(id: string): Promise<OntologyGraph> {
  return api.get<OntologyGraph>(`/ontologies/${id}/graph`);
}

export async function getOntologyGraphOverview(id: string): Promise<OntologyGraphOverview> {
  return api.get<OntologyGraphOverview>(`/ontologies/${id}/graph/overview`);
}

export async function getOntologyGraphDataset(id: string, name: string): Promise<OntologyGraphDataset> {
  return api.get<OntologyGraphDataset>(`/ontologies/${id}/graph/datasets/${encodeURIComponent(name)}`);
}

export async function searchOntologyGraph(id: string, q: string, limit = 25): Promise<OntologyGraphSearchResponse> {
  return api.get<OntologyGraphSearchResponse>(`/ontologies/${id}/graph/search?${new URLSearchParams({ q, limit: String(limit) })}`);
}

export async function exportOntologyRdf(id: string): Promise<{ rdf: string; name: string }> {
  return api.get<{ rdf: string; name: string }>(`/ontologies/${id}/rdf`);
}

// ============================================================================
// Data Agent API
// ============================================================================

export async function getDataChats(params?: {
  page?: number;
  pageSize?: number;
  search?: string;
  ontologyId?: string;
  sortBy?: string;
  sortOrder?: string;
  /** `deep_research`: only chats whose last answer is a Deep research run (HOME.10). */
  mode?: 'deep_research';
}): Promise<DataChatsResponse> {
  const queryParams = new URLSearchParams();
  if (params?.page) queryParams.set('page', String(params.page));
  if (params?.pageSize) queryParams.set('pageSize', String(params.pageSize));
  if (params?.search) queryParams.set('search', params.search);
  if (params?.ontologyId) queryParams.set('ontologyId', params.ontologyId);
  if (params?.sortBy) queryParams.set('sortBy', params.sortBy);
  if (params?.sortOrder) queryParams.set('sortOrder', params.sortOrder);
  if (params?.mode) queryParams.set('mode', params.mode);
  const qs = queryParams.toString();
  return api.get<DataChatsResponse>(`/data-agent/chats${qs ? `?${qs}` : ''}`);
}

export async function createDataChat(data: {
  name: string;
  ontologyId: string;
  llmProvider?: string | null;
}): Promise<DataChat> {
  return api.post<DataChat>('/data-agent/chats', data);
}

export async function getDataChat(id: string): Promise<DataChat> {
  return api.get<DataChat>(`/data-agent/chats/${id}`);
}

export async function updateDataChat(
  id: string,
  data: { name?: string; llmProvider?: string | null; webSearchEnabled?: boolean | null },
): Promise<DataChat> {
  return api.patch<DataChat>(`/data-agent/chats/${id}`, data);
}

export async function deleteDataChat(id: string): Promise<void> {
  return api.delete<void>(`/data-agent/chats/${id}`);
}

export async function sendDataAgentMessage(
  chatId: string,
  content: string,
  mode?: AgentMode,
): Promise<{ userMessage: { id: string }; assistantMessage: { id: string } }> {
  // DA4.15: `mode` is sent only for Deep research; a standard request body is unchanged
  return api.post(`/data-agent/chats/${chatId}/messages`, mode === 'deep_research' ? { content, mode } : { content });
}

/**
 * Stop a running Deep research answer and write the report from what it
 * found (DA4.15). 202 `{ status: 'stopping' }`; 409 `RESEARCH_NOT_RUNNING`
 * when the message is not a running research run.
 */
export async function answerResearchNow(chatId: string, messageId: string): Promise<AnswerNowResponse> {
  return api.post<AnswerNowResponse>(`/data-agent/chats/${chatId}/messages/${messageId}/answer-now`, {});
}

/** Data Agent switches for the chat (DA4.15): Deep research, web search, suggestions. */
export async function getDataAgentFeatures(): Promise<DataAgentFeatures> {
  return api.get<DataAgentFeatures>('/data-agent/features');
}

/**
 * Starter questions for a new chat on an ontology (DA4.22): active verified
 * queries first, then templates over the model's metrics; at most six, built
 * in code. Empty when suggestions are switched off; 409 when the ontology is
 * not available in the Data Agent.
 */
export async function getStarterQuestions(ontologyId: string): Promise<StarterQuestionsResponse> {
  return api.get<StarterQuestionsResponse>(
    `/data-agent/ontologies/${encodeURIComponent(ontologyId)}/starter-questions`,
  );
}

export async function getMessageTraces(
  chatId: string,
  messageId: string,
): Promise<LlmTraceRecord[]> {
  return api.get<LlmTraceRecord[]>(`/data-agent/chats/${chatId}/messages/${messageId}/traces`);
}

// ============================================================================
// Data Agent Preferences API
// ============================================================================

/** Where a preference came from: typed by the user, an answer they gave to a clarification, or a default assumption they proceeded with. */
export type AgentPreferenceSource = 'manual' | 'auto_captured' | 'auto_assumed';

export interface AgentPreference {
  id: string;
  userId: string;
  ontologyId: string | null;
  key: string;
  value: string;
  source: AgentPreferenceSource;
  createdAt: string;
  updatedAt: string;
}

export async function getAgentPreferences(
  ontologyId?: string,
  scope?: 'global' | 'ontology' | 'all',
): Promise<AgentPreference[]> {
  const params = new URLSearchParams();
  if (ontologyId) params.set('ontologyId', ontologyId);
  if (scope) params.set('scope', scope);
  const qs = params.toString();
  // api.get already unwraps { data: ... } via the TransformInterceptor handling in request()
  return api.get<AgentPreference[]>(`/data-agent/preferences${qs ? `?${qs}` : ''}`);
}

export async function createAgentPreference(data: {
  ontologyId?: string | null;
  key: string;
  value: string;
  source?: AgentPreferenceSource;
}): Promise<AgentPreference> {
  return api.post<AgentPreference>('/data-agent/preferences', data);
}

export async function updateAgentPreference(
  id: string,
  data: { value: string },
): Promise<AgentPreference> {
  return api.patch<AgentPreference>(`/data-agent/preferences/${id}`, data);
}

export async function deleteAgentPreference(id: string): Promise<void> {
  return api.delete<void>(`/data-agent/preferences/${id}`);
}

export async function clearAgentPreferences(ontologyId?: string): Promise<void> {
  const params = ontologyId ? `?ontologyId=${ontologyId}` : '';
  return api.delete<void>(`/data-agent/preferences${params}`);
}

// ============================================================================
// Chat Sharing API
// ============================================================================

export async function createChatShare(
  chatId: string,
  expiresInDays?: number,
): Promise<ChatShareInfo> {
  return api.post<ChatShareInfo>(
    `/data-agent/chats/${chatId}/share`,
    expiresInDays !== undefined ? { expiresInDays } : {},
  );
}

export async function getChatShareStatus(chatId: string): Promise<ChatShareInfo> {
  return api.get<ChatShareInfo>(`/data-agent/chats/${chatId}/share`);
}

export async function revokeChatShare(chatId: string): Promise<void> {
  return api.delete<void>(`/data-agent/chats/${chatId}/share`);
}

export async function getSharedChat(shareToken: string): Promise<SharedChatData> {
  return api.get<SharedChatData>(`/data-agent/share/${shareToken}`, { skipAuth: true });
}

// ============================================================================
// Data Imports API
// ============================================================================

export async function getDataImports(params?: {
  page?: number;
  pageSize?: number;
  search?: string;
  status?: string;
  sortBy?: string;
  sortOrder?: 'asc' | 'desc';
}): Promise<DataImportsResponse> {
  const searchParams = new URLSearchParams();
  if (params?.page) searchParams.set('page', String(params.page));
  if (params?.pageSize) searchParams.set('pageSize', String(params.pageSize));
  if (params?.search) searchParams.set('search', params.search);
  if (params?.status) searchParams.set('status', params.status);
  if (params?.sortBy) searchParams.set('sortBy', params.sortBy);
  if (params?.sortOrder) searchParams.set('sortOrder', params.sortOrder);
  const query = searchParams.toString();
  return api.get<DataImportsResponse>(`/data-imports${query ? `?${query}` : ''}`);
}

export async function getDataImport(id: string): Promise<DataImport> {
  return api.get<DataImport>(`/data-imports/${id}`);
}

export async function uploadDataImportFile(file: File, name?: string): Promise<DataImport> {
  const formData = new FormData();
  formData.append('file', file);
  if (name) formData.append('name', name);

  const token = api.getAccessToken();
  const response = await fetch(`${API_BASE_URL}/data-imports/upload`, {
    method: 'POST',
    headers: {
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    credentials: 'include',
    body: formData,
  });

  if (!response.ok) {
    const error = await response.json().catch(() => ({}));
    throw new Error((error as { message?: string }).message || `Upload failed: ${response.status}`);
  }

  const data = await response.json();
  return data.data ?? data;
}

export async function getDataImportPreview(id: string): Promise<unknown> {
  return api.get(`/data-imports/${id}/preview`);
}

export async function getExcelSheetPreview(
  id: string,
  body: { sheetName: string; range?: object; hasHeader?: boolean; limit?: number },
): Promise<SheetPreviewResult> {
  return api.post<SheetPreviewResult>(`/data-imports/${id}/preview`, body);
}

export async function updateDataImport(id: string, data: object): Promise<DataImport> {
  return api.patch<DataImport>(`/data-imports/${id}`, data);
}

export async function deleteDataImport(id: string): Promise<void> {
  await api.delete<void>(`/data-imports/${id}`);
}

export async function createDataImportRun(importId: string): Promise<DataImportRun> {
  return api.post<DataImportRun>('/data-imports/runs', { importId });
}

export async function getDataImportRuns(
  importId: string,
  params?: { page?: number; pageSize?: number; status?: string },
): Promise<DataImportRunsResponse> {
  const searchParams = new URLSearchParams();
  if (params?.page) searchParams.set('page', String(params.page));
  if (params?.pageSize) searchParams.set('pageSize', String(params.pageSize));
  if (params?.status) searchParams.set('status', params.status);
  const query = searchParams.toString();
  return api.get<DataImportRunsResponse>(`/data-imports/${importId}/runs${query ? `?${query}` : ''}`);
}

export async function listAllDataImportRuns(opts?: {
  page?: number;
  pageSize?: number;
  status?: string;
}): Promise<DataImportRunsResponse> {
  const params = new URLSearchParams();
  if (opts?.page) params.set('page', String(opts.page));
  if (opts?.pageSize) params.set('pageSize', String(opts.pageSize));
  if (opts?.status) params.set('status', opts.status);
  const query = params.toString();
  return api.get<DataImportRunsResponse>(`/data-imports/runs${query ? `?${query}` : ''}`);
}

export async function getDataImportRun(runId: string): Promise<DataImportRun> {
  return api.get<DataImportRun>(`/data-imports/runs/${runId}`);
}

export async function cancelDataImportRun(runId: string): Promise<DataImportRun> {
  return api.post<DataImportRun>(`/data-imports/runs/${runId}/cancel`);
}

export async function deleteDataImportRun(runId: string): Promise<void> {
  await api.delete<void>(`/data-imports/runs/${runId}`);
}
