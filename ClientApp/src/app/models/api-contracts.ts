/**
 * ============================================================================
 * FILE: src/app/models/api-contracts.ts
 * PURPOSE: Single Source of Truth for Frontend <-> Backend Data Contracts (DTOs)
 * ============================================================================
 *
 * WHAT THIS SCRIPT DOES:
 *   Defines every TypeScript union type and interface shared across the Angular
 *   application and the .NET 10 Minimal API backend.
 *
 * WHO SHOULD READ THIS:
 *   - Backend Developer: Look here to see the exact JSON property names and
 *     types expected from GET /api/proofs, POST /api/proof, GET /api/queue,
 *     and GET/PUT /api/users.
 *   - Frontend Developer: Import all models from this file so components and
 *     services stay strongly typed.
 * ============================================================================
 */

export type ProofMode = 'standard' | 'prepress' | 'compare' | 'initial';
export type DashboardRange = 'week' | '7d' | 'month' | '30d' | 'all';
export type DashboardTab = 'analytics' | 'users' | 'dev';
export type IssueFilter = 'all' | 'mustFix' | 'consistency' | 'confirm' | 'done' | 'hallucinated';
export type UserRole = 'Admin' | 'Proofreader' | 'Designer' | 'Viewer';
export type QueueJobStatus = 'queued' | 'splitting' | 'analyzing' | 'completed' | 'failed';
export type ClaudeModelPricingTier = 'sonnet-4.6' | 'haiku-4.5' | 'opus-4.6';
export type ChangelogCategory = 'Feature' | 'Improvement' | 'Bug Fix' | 'Infrastructure';

/** Represents a team member in the zero-login header dropdown and APP_USER table. */
export interface AppUser {
  id: string;
  name: string;
  role: UserRole;
  active: boolean;
  createdAtUtc: string;
  lastActiveUtc?: string;
  proofsRun: number;
  inputTokens: number;
  outputTokens: number;
  itemsChecked: number;
}

/** Represents a single queued, processing, completed, or failed menu proof job. */
export interface QueueJobItem {
  id: string;
  fileName: string;
  fileSizeMb: string;
  mode: ProofMode;
  status: QueueJobStatus;
  stageLabel: string;
  progressPct: number;
  submittedBy: string;
  createdAtUtc: string;
  proofId?: string;
  jobNumber?: string;
  clientName?: string;
  projectName?: string;
  errorMessage?: string;
  /** Client-only File handle used for sequential local uploads & retries; never serialized to JSON. */
  file?: File;
}

/** Single numbered correction row inside Must Fix or Consistency tables. */
export interface ReviewItem {
  id?: number;
  where: string;
  problem: string;
  correction: string;
  why: string;
  confirm: boolean;
  check1: boolean; // DONE (Designer marked complete)
  check2: boolean; // HALLUCINATED (AI false positive)
  check3: boolean; // SEND TO CLIENT (Include in client approval sheet)
}

/** Full structured corrections sheet returned by Claude & GET /api/proofs/{id}. */
export interface ProofFormat {
  job: string;
  client: string;
  project: string;
  proof: string;
  mustFix: ReviewItem[];
  consistency: ReviewItem[];
  clientReview: string[];
  coverPage: string[];
  checked: string;
}

/** Lightweight proof metadata row returned by GET /api/proofs for sidebar & analytics. */
export interface ProofSummary {
  id: string;
  jobNumber: string;
  clientName: string;
  projectName: string;
  proofNumber?: string;
  createdAtUtc: string;
  createdByUser?: string;
  timeElapsedMs: number;
  status: string;
  fixedCount?: number;
  hallucinatedCount?: number;
  totalCount?: number;
  inputTokens?: number;
  outputTokens?: number;
}

/** Response payload returned by POST /api/proof and GET /api/proofs/{id}. */
export interface ProofDetailResponse {
  id: string;
  createdAtUtc?: string;
  timeElapsedMs?: number;
  inputTokens?: number;
  outputTokens?: number;
  result: ProofFormat;
}

/** Request body sent to PATCH /api/proofs/{id}/items when a team checkbox toggles. */
export interface PatchItemRequest {
  section: 'mustFix' | 'consistency';
  index: number;
  itemId?: number;
  check1: boolean;
  check2: boolean;
  check3: boolean;
  updatedByUser?: string;
  updatedByRole?: string;
}

/** Future SignalR broadcast payload when another workstation ticks a checkbox live. */
export interface RemoteItemPatchEvent {
  proofId: string;
  section: 'mustFix' | 'consistency';
  itemId?: number;
  index?: number;
  check1: boolean;
  check2: boolean;
  check3: boolean;
}

/** Request body sent to PATCH /api/proofs/{id}/owner when an Admin reassigns a job. */
export interface ReassignProofOwnerRequest {
  proofId: string;
  jobId?: string;
  newOwnerUserId: string;
  newOwnerName: string;
  reassignedByAdmin: string;
}


export interface AppSettingsPayload {
  pipelinePhase: 1 | 2;
  modelPricingTier: ClaudeModelPricingTier;
  maxPdfsPerBatch: number;
  maxTokensPerUser: number;
  enableRawDrawer: boolean;
  autoFlagClientConfirm: boolean;
  apiEndpoint: string;
}

export interface ChangelogItem {
  id: number;
  versionTag: string;
  title: string;
  category: ChangelogCategory;
  summaryNotes: string;
  createdBy: string;
  createdAtUtc: string;
}

export interface ChangelogUpsertPayload {
  versionTag: string;
  title: string;
  category: ChangelogCategory;
  summaryNotes: string;
  createdBy?: string;
}

export interface GitCommitSummary {
  hash: string;
  subject: string;
  author: string;
  date: string;
}