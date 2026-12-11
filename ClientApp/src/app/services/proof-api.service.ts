/**
 * ============================================================================
 * FILE: src/app/services/proof-api.service.ts
 * PURPOSE: Centralized HTTP Gateway for .NET 10 + MySQL Backend API Endpoints
 *          (Proofs, Queue, Users, Global Settings, and System Changelog)
 * ============================================================================
 */

import { Injectable, inject } from '@angular/core';
import { HttpClient, HttpParams } from '@angular/common/http';
import { Observable } from 'rxjs';
import {
  AiConfigResponse,
  AiConnectionTestResult,
  AppSettingsPayload,
  AppUser,
  ChangelogItem,
  ChangelogUpsertPayload,
  GitCommitSummary,
  OpenRouterExchangeRequest,
  PatchItemRequest,
  ProofDetailResponse,
  ProofMode,
  ProofSummary,
  PromptModeInfo,
  QueueJobItem,
  ReassignProofOwnerRequest,
  TestAiConnectionRequest,
  UpdateAiConfigRequest,
  UpdatePromptRequest,
  UpsertConnectionProfileRequest,
  UpsertSchemaPresetRequest,
  UserRole,
  UserSettingsPayload,
  UserTelemetrySummary,
} from '../models/api-contracts';

@Injectable({ providedIn: 'root' })
export class ProofApiService {
  private http = inject(HttpClient);

  private base(apiEndpoint: string): string {
    return (apiEndpoint || 'http://localhost:5102').replace(/\/+$/, '');
  }

  // ==========================================================================
  // 1. PROOF RUNS & CORRECTIONS SHEET ENDPOINTS
  // ==========================================================================

  /** POST /api/proof â€” Uploads PDF, runs Claude, and saves PROOF_RUN + PROOF_ITEM to MySQL. */
  submitProof(
    apiEndpoint: string,
    payload: {
      file: File;
      mode: ProofMode;
      phase: 1 | 2;
      user?: AppUser | null;
    }
  ): Observable<ProofDetailResponse> {
    const formData = new FormData();
    formData.append('file', payload.file);
    formData.append('mode', payload.mode);
    formData.append('phase', String(payload.phase));
    if (payload.user) {
      formData.append('userId', payload.user.id);
      formData.append('userName', payload.user.name);
      formData.append('userRole', payload.user.role);
    }
    return this.http.post<ProofDetailResponse>(`${this.base(apiEndpoint)}/api/proof`, formData);
  }

  /** GET /api/proofruns â€” Retrieves all saved proof summaries from MySQL. */
  getProofs(apiEndpoint: string, from?: string, to?: string): Observable<ProofSummary[]> {
    let params = new HttpParams();
    if (from) params = params.set('from', from);
    if (to) params = params.set('to', to);
    return this.http.get<ProofSummary[]>(`${this.base(apiEndpoint)}/api/proofruns`, { params });
  }

  /** GET /api/proofruns/{id} â€” Loads full corrections sheet + checkbox states from MySQL. */
  getProofById(apiEndpoint: string, id: string): Observable<ProofDetailResponse> {
    return this.http.get<ProofDetailResponse>(`${this.base(apiEndpoint)}/api/proofruns/${id}`);
  }

  getProofsByGroup(apiEndpoint: string, group: string): Observable<ProofSummary[]> {
    return this.http.get<ProofSummary[]>(`${this.base(apiEndpoint)}/api/proofruns/${encodeURIComponent(group)}`);
  }

  getProofsByUser(apiEndpoint: string, userId: string): Observable<ProofSummary[]> {
    return this.http.get<ProofSummary[]>(`${this.base(apiEndpoint)}/api/proofruns/user_${encodeURIComponent(userId)}`);
  }

  /** PATCH /api/proofruns/{id}/items â€” Persists DONE / HALLUC. / CLIENT ticks in MySQL. */
  patchProofItem(
    apiEndpoint: string,
    proofId: string,
    payload: PatchItemRequest
  ): Observable<void> {
    return this.http.patch<void>(
      `${this.base(apiEndpoint)}/api/proofruns/${proofId}/items`,
      payload
    );
  }

  /** PATCH /api/proofruns/{id}/owner â€” Updates SUBMITTING_USER_ID in MySQL. */
  reassignProofOwner(
    apiEndpoint: string,
    proofId: string,
    payload: ReassignProofOwnerRequest,
  ): Observable<void> {
    return this.http.patch<void>(
      `${this.base(apiEndpoint)}/api/proofruns/${proofId}/owner`,
      payload
    );
  }

  /** DELETE /api/proofruns/{id} â€” Deletes a proof run and its items from MySQL. */
  deleteProof(apiEndpoint: string, id: string): Observable<void> {
    return this.http.delete<void>(`${this.base(apiEndpoint)}/api/proofruns/${id}`);
  }

  // ==========================================================================
  // 2. BACKGROUND QUEUE ENDPOINTS (PROOF_QUEUE)
  // ==========================================================================
  /** POST /api/queue - Uploads PDF to disk and creates a Waiting row in PROOF_QUEUE. */
  enqueueProof(
    apiEndpoint: string,
    payload: {
      file: File;
      phase: 1 | 2;
      mode?: ProofMode;
      user?: AppUser | null;
    }
  ): Observable<{ id: string; queueId: number; status: string; stageLabel: string; mode?: ProofMode; fileSizeMb?: string | null }> {
    const formData = new FormData();
    formData.append('file', payload.file);
    formData.append('phase', String(payload.phase));
    formData.append('mode', payload.mode ?? 'standard');
    if (payload.user?.id) {
      formData.append('userId', payload.user.id);
    }
    return this.http.post<{ id: string; queueId: number; status: string; stageLabel: string; mode?: ProofMode; fileSizeMb?: string | null }>(
      `${this.base(apiEndpoint)}/api/queue`,
      formData
    );
  }
  /** GET /api/queue — Fetches background queue statuses from PROOF_QUEUE in MySQL. */
  getQueue(apiEndpoint: string): Observable<QueueJobItem[]> {
    return this.http.get<QueueJobItem[]>(`${this.base(apiEndpoint)}/api/queue`);
  }

  /** POST /api/queue/{id}/retry â€” Resets a Failed queue job back to Waiting in MySQL. */
  retryQueueJob(apiEndpoint: string, queueId: number): Observable<void> {
    return this.http.post<void>(`${this.base(apiEndpoint)}/api/queue/${queueId}/retry`, {});
  }

  /** DELETE /api/queue/{id} â€” Deletes a single queue entry from PROOF_QUEUE in MySQL. */
  deleteQueueJob(apiEndpoint: string, queueId: number): Observable<void> {
    return this.http.delete<void>(`${this.base(apiEndpoint)}/api/queue/${queueId}`);
  }

  /** DELETE /api/queue â€” Admin: Halts and removes all rows from PROOF_QUEUE in MySQL. */
  clearQueue(apiEndpoint: string): Observable<void> {
    return this.http.delete<void>(`${this.base(apiEndpoint)}/api/queue`);
  }

  // ==========================================================================
  // 3. USER REGISTRY ENDPOINTS (APP_USER)
  // ==========================================================================

  /** GET /api/users â€” Loads registered users from APP_USER in MySQL. */
  getUsers(apiEndpoint: string): Observable<AppUser[]> {
    return this.http.get<AppUser[]>(`${this.base(apiEndpoint)}/api/users`);
  }

  /** POST /api/users â€” Creates a new user in APP_USER in MySQL. */
  createUser(apiEndpoint: string, payload: { name: string; role: UserRole }): Observable<AppUser> {
    return this.http.post<AppUser>(`${this.base(apiEndpoint)}/api/users`, payload);
  }

  /** PUT /api/users/{id} â€” Updates user name or role in APP_USER in MySQL. */
  updateUser(apiEndpoint: string, id: string, payload: { name?: string; role?: UserRole }): Observable<void> {
    return this.http.put<void>(`${this.base(apiEndpoint)}/api/users/${id}`, payload);
  }

  /** DELETE /api/users/{id} â€” Deletes a user from APP_USER in MySQL. */
  deleteUser(apiEndpoint: string, id: string): Observable<void> {
    return this.http.delete<void>(`${this.base(apiEndpoint)}/api/users/${id}`);
  }

  // ==========================================================================
  // 4. GLOBAL SETTINGS ENDPOINTS (APP_SETTINGS)
  // ==========================================================================

  /** GET /api/settings â€” Loads global dev/admin settings from menuchecker.APP_SETTINGS. */
  getSettings(apiEndpoint: string): Observable<AppSettingsPayload> {
    return this.http.get<AppSettingsPayload>(`${this.base(apiEndpoint)}/api/settings`);
  }

  /** PUT /api/settings â€” Saves global dev/admin settings to menuchecker.APP_SETTINGS. */
  saveSettings(apiEndpoint: string, payload: AppSettingsPayload): Observable<void> {
    return this.http.put<void>(`${this.base(apiEndpoint)}/api/settings`, payload);
  }

  // ==========================================================================
  // 5. SYSTEM CHANGELOG & GIT COMMIT ENDPOINTS (menuchecker.CHANGELOG)
  // ==========================================================================

  /** GET /api/changelog â€” Loads release history from menuchecker.CHANGELOG. */
  getChangelog(apiEndpoint: string): Observable<ChangelogItem[]> {
    return this.http.get<ChangelogItem[]>(`${this.base(apiEndpoint)}/api/changelog`);
  }

  /** POST /api/changelog â€” Admin: Publishes a new release note entry in MySQL. */
  createChangelog(apiEndpoint: string, payload: ChangelogUpsertPayload): Observable<ChangelogItem> {
    return this.http.post<ChangelogItem>(`${this.base(apiEndpoint)}/api/changelog`, payload);
  }

  /** PUT /api/changelog/{id} â€” Admin: Updates an existing release note in MySQL. */
  updateChangelog(apiEndpoint: string, id: number, payload: ChangelogUpsertPayload): Observable<void> {
    return this.http.put<void>(`${this.base(apiEndpoint)}/api/changelog/${id}`, payload);
  }

  /** DELETE /api/changelog/{id} â€” Admin: Deletes a release note entry from MySQL. */
  deleteChangelog(apiEndpoint: string, id: number): Observable<void> {
    return this.http.delete<void>(`${this.base(apiEndpoint)}/api/changelog/${id}`);
  }

  /** GET /api/changelog/git-commits â€” Fetches recent git commits for 1-click release drafting. */
  getRecentGitCommits(apiEndpoint: string): Observable<GitCommitSummary[]> {
    return this.http.get<GitCommitSummary[]>(`${this.base(apiEndpoint)}/api/changelog/git-commits`);
  }

    /** GET /api/users/{id}/settings â€” Loads per-user settings from USER_SETTINGS. */
  getUserSettings(apiEndpoint: string, userId: string): Observable<UserSettingsPayload> {
    return this.http.get<UserSettingsPayload>(`${this.base(apiEndpoint)}/api/users/${userId}/settings`);
  }

  /** PUT /api/users/{id}/settings — Saves per-user settings to USER_SETTINGS. */
  saveUserSettings(apiEndpoint: string, userId: string, payload: UserSettingsPayload): Observable<void> {
    return this.http.put<void>(`${this.base(apiEndpoint)}/api/users/${userId}/settings`, payload);
  }

  /** GET /api/users/{id}/telemetry — Loads user-scoped metrics and company token totals. */
  getUserTelemetry(apiEndpoint: string, userId: string, from?: string, to?: string): Observable<UserTelemetrySummary> {
    let params = new HttpParams();
    if (from) params = params.set('from', from);
    if (to) params = params.set('to', to);
    return this.http.get<UserTelemetrySummary>(`${this.base(apiEndpoint)}/api/users/${encodeURIComponent(userId)}/telemetry`, { params });
  }

  // ==========================================================================
  // 6. AI CONFIGURATION, KEY VERIFICATION, PROMPTS & SCHEMA PRESETS
  // ==========================================================================

  /** GET /api/ai-config — Loads provider, masked key status, prompts, and schema presets. */
  getAiConfig(apiEndpoint: string): Observable<AiConfigResponse> {
    return this.http.get<AiConfigResponse>(`${this.base(apiEndpoint)}/api/ai-config`);
  }

  /** PUT /api/ai-config — Saves model API connection, encrypted key, pricing, and active schema. */
  saveAiConfig(apiEndpoint: string, payload: UpdateAiConfigRequest): Observable<AiConfigResponse> {
    return this.http.put<AiConfigResponse>(`${this.base(apiEndpoint)}/api/ai-config`, payload);
  }

  /** POST /api/ai-config/test — Verifies live connection and API key validity. */
  testAiConnection(apiEndpoint: string, payload: TestAiConnectionRequest): Observable<AiConnectionTestResult> {
    return this.http.post<AiConnectionTestResult>(`${this.base(apiEndpoint)}/api/ai-config/test`, payload);
  }

  /** PUT /api/ai-config/prompts/{mode} — Saves or resets a mode's system prompt on the server. */
  saveAiPrompt(apiEndpoint: string, mode: string, payload: UpdatePromptRequest): Observable<PromptModeInfo[]> {
    return this.http.put<PromptModeInfo[]>(`${this.base(apiEndpoint)}/api/ai-config/prompts/${encodeURIComponent(mode)}`, payload);
  }

  /** POST /api/ai-config/presets — Creates or updates a custom JSON schema preset on the server. */
  upsertSchemaPreset(apiEndpoint: string, payload: UpsertSchemaPresetRequest): Observable<AiConfigResponse> {
    return this.http.post<AiConfigResponse>(`${this.base(apiEndpoint)}/api/ai-config/presets`, payload);
  }

  /** DELETE /api/ai-config/presets/{id} — Deletes a custom JSON schema preset from the server. */
  deleteSchemaPreset(apiEndpoint: string, id: string): Observable<AiConfigResponse> {
    return this.http.delete<AiConfigResponse>(`${this.base(apiEndpoint)}/api/ai-config/presets/${encodeURIComponent(id)}`);
  }

  /** POST /api/ai-config/connections — Creates or updates a saved connection profile. */
  upsertAiConnection(apiEndpoint: string, payload: UpsertConnectionProfileRequest): Observable<AiConfigResponse> {
    return this.http.post<AiConfigResponse>(`${this.base(apiEndpoint)}/api/ai-config/connections`, payload);
  }

  /** POST /api/ai-config/connections/{id}/activate — Switches the active AI connection profile. */
  activateAiConnection(apiEndpoint: string, id: string): Observable<AiConfigResponse> {
    return this.http.post<AiConfigResponse>(`${this.base(apiEndpoint)}/api/ai-config/connections/${encodeURIComponent(id)}/activate`, {});
  }

  /** DELETE /api/ai-config/connections/{id} — Deletes a saved connection profile. */
  deleteAiConnection(apiEndpoint: string, id: string): Observable<AiConfigResponse> {
    return this.http.delete<AiConfigResponse>(`${this.base(apiEndpoint)}/api/ai-config/connections/${encodeURIComponent(id)}`);
  }

  /** POST /api/ai-config/oauth/openrouter/exchange — Exchanges an OpenRouter OAuth PKCE code for a stored key. */
  exchangeOpenRouterOAuthCode(apiEndpoint: string, payload: OpenRouterExchangeRequest): Observable<AiConfigResponse> {
    return this.http.post<AiConfigResponse>(`${this.base(apiEndpoint)}/api/ai-config/oauth/openrouter/exchange`, payload);
  }

  /** POST /api/ai-config/reset — Resets active connection, prompts, limits, and active schema to defaults. */
  resetAiConfig(apiEndpoint: string): Observable<AiConfigResponse> {
    return this.http.post<AiConfigResponse>(`${this.base(apiEndpoint)}/api/ai-config/reset`, {});
  }
}
