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
  AppSettingsPayload,
  AppUser,
  ChangelogItem,
  ChangelogUpsertPayload,
  GitCommitSummary,
  PatchItemRequest,
  ProofDetailResponse,
  ProofMode,
  ProofSession,
  ProofSummary,
  QueueJobItem,
  ReassignProofOwnerRequest,
  UserRole,
  UserSettingsPayload,
} from '../models/api-contracts';

@Injectable({ providedIn: 'root' })
export class ProofApiService {
  private http = inject(HttpClient);

  private base(apiEndpoint: string): string {
    return (apiEndpoint || 'http://localhost:5102').replace(/\/+$/, '');
  }

  getSession(apiEndpoint: string): Observable<ProofSession> {
    return this.http.get<ProofSession>(`${this.base(apiEndpoint)}/api/session`, { withCredentials: true });
  }

  signOut(apiEndpoint: string, requestToken: string): Observable<void> {
    return this.http.post<void>(`${this.base(apiEndpoint)}/api/session/sign-out`, {}, this.adminRequest(requestToken));
  }

  private adminRequest(requestToken: string) {
    return { withCredentials: true, headers: { 'X-ProofDesk-CSRF': requestToken } };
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
    requestToken: string,
  ): Observable<void> {
    return this.http.patch<void>(
      `${this.base(apiEndpoint)}/api/proofruns/${proofId}/owner`,
      payload,
      this.adminRequest(requestToken)
    );
  }

  /** DELETE /api/proofruns/{id} â€” Deletes a proof run and its items from MySQL. */
  deleteProof(apiEndpoint: string, id: string, requestToken: string): Observable<void> {
    return this.http.delete<void>(`${this.base(apiEndpoint)}/api/proofruns/${id}`, this.adminRequest(requestToken));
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
      user?: AppUser | null;
    }
  ): Observable<{ id: string; queueId: number; status: string; stageLabel: string; fileSizeMb?: string | null }> {
    const formData = new FormData();
    formData.append('file', payload.file);
    formData.append('phase', String(payload.phase));
    if (payload.user?.id) {
      formData.append('userId', payload.user.id);
    }
    return this.http.post<{ id: string; queueId: number; status: string; stageLabel: string; fileSizeMb?: string | null }>(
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
  deleteQueueJob(apiEndpoint: string, queueId: number, requestToken: string): Observable<void> {
    return this.http.delete<void>(`${this.base(apiEndpoint)}/api/queue/${queueId}`, this.adminRequest(requestToken));
  }

  /** DELETE /api/queue â€” Admin: Halts and removes all rows from PROOF_QUEUE in MySQL. */
  clearQueue(apiEndpoint: string, requestToken: string): Observable<void> {
    return this.http.delete<void>(`${this.base(apiEndpoint)}/api/queue`, this.adminRequest(requestToken));
  }

  // ==========================================================================
  // 3. USER REGISTRY ENDPOINTS (APP_USER)
  // ==========================================================================

  /** GET /api/users â€” Loads registered users from APP_USER in MySQL. */
  getUsers(apiEndpoint: string): Observable<AppUser[]> {
    return this.http.get<AppUser[]>(`${this.base(apiEndpoint)}/api/users`);
  }

  /** POST /api/users â€” Creates a new user in APP_USER in MySQL. */
  createUser(apiEndpoint: string, payload: { name: string; role: UserRole }, requestToken: string): Observable<AppUser> {
    return this.http.post<AppUser>(`${this.base(apiEndpoint)}/api/users`, payload, this.adminRequest(requestToken));
  }

  /** PUT /api/users/{id} â€” Updates user name or role in APP_USER in MySQL. */
  updateUser(apiEndpoint: string, id: string, payload: { name?: string; role?: UserRole }, requestToken: string): Observable<void> {
    return this.http.put<void>(`${this.base(apiEndpoint)}/api/users/${id}`, payload, this.adminRequest(requestToken));
  }

  /** DELETE /api/users/{id} â€” Deletes a user from APP_USER in MySQL. */
  deleteUser(apiEndpoint: string, id: string, requestToken: string): Observable<void> {
    return this.http.delete<void>(`${this.base(apiEndpoint)}/api/users/${id}`, this.adminRequest(requestToken));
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

  /** PUT /api/users/{id}/settings â€” Saves per-user settings to USER_SETTINGS. */
  saveUserSettings(apiEndpoint: string, userId: string, payload: UserSettingsPayload): Observable<void> {
    return this.http.put<void>(`${this.base(apiEndpoint)}/api/users/${userId}/settings`, payload);
  }
}
