/**
 * ============================================================================
 * FILE: src/app/models/api-contracts.ts
 * PURPOSE: TypeScript Data Contracts & DTOs for Proof Desk (.NET 10 + MySQL)
 * ============================================================================
 */

export type ProofMode = 'standard' | 'prepress' | 'compare' | 'initial';
export type IssueFilter = 'all' | 'mustFix' | 'consistency' | 'confirm' | 'done' | 'hallucinated';
export type DashboardRange = 'week' | '7d' | 'month' | '30d' | 'all' | 'custom';
export type DashboardTab = 'analytics' | 'users' | 'dev' | 'changelog';
export type UserRole = 'Admin' | 'Executive' | 'Proofreader' | 'Designer' | 'Viewer';
export type QueueJobStatus = 'queued' | 'splitting' | 'analyzing' | 'completed' | 'failed';
export type ClaudeModelPricingTier = 'haiku-4.5' | 'sonnet-4.6' | 'opus-4.6';
export type ChangelogCategory = 'Feature' | 'Improvement' | 'Bug Fix' | 'Infrastructure';

export interface AppUser {
  id: string;
  name: string;
  email?: string;
  role: UserRole;
  groupType?: UserRole;
  active: boolean;
  createdAtUtc: string;
  lastActiveUtc?: string;
  proofsRun: number;
  inputTokens: number;
  outputTokens: number;
  itemsChecked: number;
}

export interface ReviewItem {
  id?: number;
  where: string;
  problem: string;
  correction: string;
  why: string;
  confirm: boolean;
  check1: boolean; // DONE
  check2: boolean; // HALLUCINATED
  check3: boolean; // SEND TO CLIENT
}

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

export interface ProofSummary {
  id: string;
  jobNumber: string;
  clientName: string;
  projectName: string;
  proofNumber?: string;
  mode?: ProofMode | string;
  proofMode?: ProofMode | string;
  createdAtUtc: string;
  submittingUserId?: string;
  createdByUser?: string;
  timeElapsedMs: number;
  status: 'Done' | 'In Progress';
  fixedCount?: number;
  mustFixCount?: number;
  consistencyCount?: number;
  hallucinatedCount?: number;
  clientEscalationCount?: number;
  totalCount?: number;
  issueCategories?: Record<string, number>;
  inputTokens?: number | null;
  outputTokens?: number | null;
  fileSizeMb?: string | null;
}

export interface UserDailyActivityPoint {
  day: string;
  proofsCount: number;
  tokensUsed: number;
  mustFixCount: number;
  consistencyCount: number;
  sendToClientCount: number;
}

export interface UserTelemetrySummary {
  userId: string;
  userProofsCount: number;
  companyProofsCount: number;
  userTotalItems: number;
  userFixedItems: number;
  userFixCompletionPct: number;
  userInputTokens: number;
  userOutputTokens: number;
  userTotalTokens: number;
  companyInputTokens: number;
  companyOutputTokens: number;
  companyTotalTokens: number;
  userTokenSharePct: number;
  mustFixCount: number;
  consistencyCount: number;
  sendToClientCount: number;
  hallucinatedCount: number;
  dailyActivity: UserDailyActivityPoint[];
}

export interface ProofDetailResponse {
  id: string;
  mode?: ProofMode | string;
  createdAtUtc: string;
  timeElapsedMs: number;
  inputTokens: number;
  outputTokens: number;
  result: ProofFormat;
  fileSizeMb?: string | null;
}

export interface QueueJobItem {
  id: string;
  fileName: string;
  fileSizeMb?: string | null;
  mode: ProofMode;
  status: QueueJobStatus;
  stageLabel: string;
  progressPct: number;
  submittedBy: string;
  createdAtUtc: string;
  startedAtUtc?: string | null;
  retryAtUtc?: string | null;
  proofId?: string;
  jobNumber?: string;
  clientName?: string;
  projectName?: string;
  errorMessage?: string | null;
  file?: File;
}

export interface PatchItemRequest {
  section: 'mustFix' | 'consistency';
  index: number;
  itemId?: number;
  check1?: boolean;
  check2?: boolean;
  check3?: boolean;
  updatedByUser?: string;
  updatedByRole?: UserRole;
}

export interface ReassignProofOwnerRequest {
  proofId: string;
  jobId?: string;
  newOwnerUserId: string;
  newOwnerName: string;
  reassignedByAdmin?: string;
}

export interface RemoteItemPatchEvent {
  proofId: string;
  section: 'mustFix' | 'consistency';
  index: number;
  itemId?: number;
  check1?: boolean | null;
  check2?: boolean | null;
  check3?: boolean | null;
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

export interface UserSettingsPayload {
  userId?: string;
  notificationsEnabled: boolean;
  soundEnabled: boolean;
  theme: string;
  hideOtherUsersProofs: boolean;
  timezoneId: string;
  defaultProofMode: ProofMode;
}
