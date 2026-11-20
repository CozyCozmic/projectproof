/**
 * ============================================================================
 * FILE: src/app/services/proof-api.service.ts
 * PURPOSE: Centralized HTTP Gateway for .NET 10 + MySQL Backend API Endpoints
 * ============================================================================
 */

import { Injectable, inject } from '@angular/core';
import { HttpClient, HttpParams } from '@angular/common/http';
import { Observable } from 'rxjs';
import {
  AppSettingsPayload,
  AppUser,
  PatchItemRequest,
  ProofDetailResponse,
  ProofMode,
  ProofSummary,
  QueueJobItem,
  ReassignProofOwnerRequest,
  UserRole,
} from '../models/api-contracts';

@Injectable({ providedIn: 'root' })
export class ProofApiService {
  private http = inject(HttpClient);

  private base(apiEndpoint: string): string {
    return (apiEndpoint || 'http://localhost:5102').replace(/\/+$/, '');
  }

  /** POST /api/proof — Uploads PDF, runs Claude, and saves PROOF_RUN + PROOF_ITEM to MySQL. */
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

  /** GET /api/proofruns — Retrieves all saved proof summaries from MySQL. */
  getProofs(apiEndpoint: string, from?: string, to?: string): Observable<ProofSummary[]> {
    let params = new HttpParams();
    if (from) params = params.set('from', from);
    if (to) params = params.set('to', to);
    return this.http.get<ProofSummary[]>(`${this.base(apiEndpoint)}/api/proofruns`, { params });
  }

  /** GET /api/proofruns/{id} — Loads full corrections sheet + checkbox states from MySQL. */
  getProofById(apiEndpoint: string, id: string): Observable<ProofDetailResponse> {
    return this.http.get<ProofDetailResponse>(`${this.base(apiEndpoint)}/api/proofruns/${id}`);
  }

  /** PATCH /api/proofruns/{id}/items — Persists DONE / HALLUC. / CLIENT ticks in MySQL. */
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

  /** PATCH /api/proofruns/{id}/owner — Updates SUBMITTING_USER_ID in MySQL. */
  reassignProofOwner(
    apiEndpoint: string,
    proofId: string,
    payload: ReassignProofOwnerRequest
  ): Observable<void> {
    return this.http.patch<void>(
      `${this.base(apiEndpoint)}/api/proofruns/${proofId}/owner`,
      payload
    );
  }

  /** DELETE /api/proofruns/{id} — Deletes a proof run and its items from MySQL. */
  deleteProof(apiEndpoint: string, id: string): Observable<void> {
    return this.http.delete<void>(`${this.base(apiEndpoint)}/api/proofruns/${id}`);
  }

  /** GET /api/queue — Fetches background queue statuses from PROOF_QUEUE in MySQL. */
  getQueue(apiEndpoint: string): Observable<QueueJobItem[]> {
    return this.http.get<QueueJobItem[]>(`${this.base(apiEndpoint)}/api/queue`);
  }

  /** POST /api/queue/{id}/retry — Resets a Failed queue job back to Waiting in MySQL. */
  retryQueueJob(apiEndpoint: string, queueId: number): Observable<void> {
    return this.http.post<void>(`${this.base(apiEndpoint)}/api/queue/${queueId}/retry`, {});
  }

  /** DELETE /api/queue/{id} — Deletes a single queue entry from PROOF_QUEUE in MySQL. */
  deleteQueueJob(apiEndpoint: string, queueId: number): Observable<void> {
    return this.http.delete<void>(`${this.base(apiEndpoint)}/api/queue/${queueId}`);
  }

  /** DELETE /api/queue — Admin: Halts and removes all rows from PROOF_QUEUE in MySQL. */
  clearQueue(apiEndpoint: string): Observable<void> {
    return this.http.delete<void>(`${this.base(apiEndpoint)}/api/queue`);
  }

  /** GET /api/users — Loads registered users from APP_USER in MySQL. */
  getUsers(apiEndpoint: string): Observable<AppUser[]> {
    return this.http.get<AppUser[]>(`${this.base(apiEndpoint)}/api/users`);
  }

  /** POST /api/users — Creates a new user in APP_USER in MySQL. */
  createUser(apiEndpoint: string, payload: { name: string; role: UserRole }): Observable<AppUser> {
    return this.http.post<AppUser>(`${this.base(apiEndpoint)}/api/users`, payload);
  }

  /** PUT /api/users/{id} — Updates user name or role in APP_USER in MySQL. */
  updateUser(apiEndpoint: string, id: string, payload: { name?: string; role?: UserRole }): Observable<void> {
    return this.http.put<void>(`${this.base(apiEndpoint)}/api/users/${id}`, payload);
  }

  /** DELETE /api/users/{id} — Deletes a user from APP_USER in MySQL. */
  deleteUser(apiEndpoint: string, id: string): Observable<void> {
    return this.http.delete<void>(`${this.base(apiEndpoint)}/api/users/${id}`);
  }

  /** GET /api/settings — Loads global dev/admin settings from menuchecker.APP_SETTINGS. */
  getSettings(apiEndpoint: string): Observable<AppSettingsPayload> {
    return this.http.get<AppSettingsPayload>(`${this.base(apiEndpoint)}/api/settings`);
  }

  /** PUT /api/settings — Saves global dev/admin settings to menuchecker.APP_SETTINGS. */
  saveSettings(apiEndpoint: string, payload: AppSettingsPayload): Observable<void> {
    return this.http.put<void>(`${this.base(apiEndpoint)}/api/settings`, payload);
  }
}