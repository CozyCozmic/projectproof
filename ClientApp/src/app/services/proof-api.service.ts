/**
 * ============================================================================
 * FILE: src/app/services/proof-api.service.ts
 * PURPOSE: Centralized HTTP Gateway for All .NET 10 Backend API Endpoints
 * ============================================================================
 */

import { Injectable, inject } from '@angular/core';
import { HttpClient, HttpParams } from '@angular/common/http';
import { Observable } from 'rxjs';
import {
  AppUser,
  PatchItemRequest,
  ProofDetailResponse,
  ProofMode,
  ProofSummary,
  QueueJobItem,
  ReassignProofOwnerRequest,
} from '../models/api-contracts';

@Injectable({ providedIn: 'root' })
export class ProofApiService {
  private http = inject(HttpClient);

  private base(apiEndpoint: string): string {
    return (apiEndpoint || 'http://localhost:5102').replace(/\/+$/, '');
  }

  /** POST /api/proof — Uploads a menu proof PDF and metadata for Claude analysis. */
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

  /** GET /api/proofs — Retrieves proof summaries (supports optional YYYY-MM-DD range). */
  getProofs(apiEndpoint: string, from?: string, to?: string): Observable<ProofSummary[]> {
    let params = new HttpParams();
    if (from) params = params.set('from', from);
    if (to) params = params.set('to', to);
    return this.http.get<ProofSummary[]>(`${this.base(apiEndpoint)}/api/proofs`, { params });
  }

  /** GET /api/proofs/{id} — Loads full corrections sheet for a saved proof. */
  getProofById(apiEndpoint: string, id: string): Observable<ProofDetailResponse> {
    return this.http.get<ProofDetailResponse>(`${this.base(apiEndpoint)}/api/proofs/${id}`);
  }

  /** PATCH /api/proofs/{id}/items — Syncs team status checkboxes to MySQL PROOF_ITEM. */
  patchProofItem(
    apiEndpoint: string,
    proofId: string,
    payload: PatchItemRequest
  ): Observable<void> {
    return this.http.patch<void>(
      `${this.base(apiEndpoint)}/api/proofs/${proofId}/items`,
      payload
    );
  }

  /** PATCH /api/proofs/{id}/owner — Reassigns a proof/queue job to another user. */
  reassignProofOwner(
    apiEndpoint: string,
    proofId: string,
    payload: ReassignProofOwnerRequest
  ): Observable<void> {
    return this.http.patch<void>(
      `${this.base(apiEndpoint)}/api/proofs/${proofId}/owner`,
      payload
    );
  }

  /** DELETE /api/proofs/{id} — Removes a proof run from the backend database. */
  deleteProof(apiEndpoint: string, id: string): Observable<void> {
    return this.http.delete<void>(`${this.base(apiEndpoint)}/api/proofs/${id}`);
  }

  /** GET /api/queue — Fetches background queue job statuses from the .NET worker. */
  getQueue(apiEndpoint: string): Observable<QueueJobItem[]> {
    return this.http.get<QueueJobItem[]>(`${this.base(apiEndpoint)}/api/queue`);
  }

  /** GET /api/users — Loads registered users from the backend APP_USER table. */
  getUsers(apiEndpoint: string): Observable<AppUser[]> {
    return this.http.get<AppUser[]>(`${this.base(apiEndpoint)}/api/users`);
  }

  /** PUT /api/users — Upserts user roles, active flags, and telemetry to APP_USER. */
  syncUsers(apiEndpoint: string, users: AppUser[]): Observable<AppUser[]> {
    return this.http.put<AppUser[]>(`${this.base(apiEndpoint)}/api/users`, users);
  }
}