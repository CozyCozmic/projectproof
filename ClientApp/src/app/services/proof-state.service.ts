/**
 * ============================================================================
 * FILE: src/app/services/proof-state.service.ts
 * PURPOSE: Centralized reactive store for proof API data and local desk preferences
 *          Includes:
 *          - Role-based User Management & Daily Token Cap Enforcement
 *          - Sequential & Background Queue Processing + Stall Detection
 *          - Web Audio Chime & Desktop Browser Notifications on Job Completion
 *          - System-wide Changelog Auto-Popup & Admin Release Editor
 * ============================================================================
 */

import { Injectable, computed, inject, linkedSignal, signal } from '@angular/core';
import { Router } from '@angular/router';
import { finalize, firstValueFrom, lastValueFrom, map, Subscription } from 'rxjs';
import { ProofApiService } from './proof-api.service';
import { ProofSyncService } from './proof-sync.service';
import {
  AiConfigResponse,
  AiConnectionTestResult,
  AppUser,
  ChangelogCategory,
  ChangelogItem,
  ClaudeModelPricingTier,
  DashboardRange,
  DashboardTab,
  GitCommitSummary,
  IssueFilter,
  OpenRouterExchangeRequest,
  ProofFormat,
  ProofMode,
  ProofSummary,
  QueueJobItem,
  RemoteItemPatchEvent,
  ReviewItem,
  TestAiConnectionRequest,
  UpdateAiConfigRequest,
  UpsertConnectionProfileRequest,
  UpsertSchemaPresetRequest,
  UserRole,
  UserSettingsPayload,
  UserTelemetrySummary,
} from '../models/api-contracts';

export type HistorySort = 'newest' | 'completion-asc' | 'completion-desc' | 'remaining-desc' | 'remaining-asc';
type ProofTheme = 'platinum-feel' | 'platinum-dark' | 'claude-spired';

interface RecentProof {
  id: string;
  title: string;
  detail: string;
  views: number;
}

const DEFAULT_LOCAL_API = 'http://localhost:5102';
const DEFAULT_THEME: ProofTheme = 'platinum-feel';
const RECENT_PROOF_LIMIT = 5;
const defaultApiEndpoint = () => window.location.port === '4200' ? DEFAULT_LOCAL_API : window.location.origin;

function normalizeTheme(theme: string | undefined): ProofTheme {
  // Legacy "Dark" rows were seeded as the default, before users could choose a theme.
  const value = theme?.trim().toLowerCase();
  return value === 'platinum-dark' || value === 'claude-spired' ? value : DEFAULT_THEME;
}

function remainingFixes(proof: ProofSummary): number {
  return Math.max(0, (proof.totalCount ?? 0) - (proof.fixedCount ?? 0));
}

function completionRatio(proof: ProofSummary): number {
  const total = proof.totalCount ?? 0;
  return total > 0 ? Math.min(1, Math.max(0, (proof.fixedCount ?? 0) / total)) : 0;
}

export function completionBadge(proof: ProofSummary): 'done' | 'completion-low' | 'completion-mid' | 'completion-high' {
  const ratio = completionRatio(proof);
  if (ratio === 1) return 'done';
  if (ratio >= 0.67) return 'completion-high';
  if (ratio >= 0.34) return 'completion-mid';
  return 'completion-low';
}

@Injectable({ providedIn: 'root' })
export class ProofStateService {
  private api = inject(ProofApiService);
  private router = inject(Router, { optional: true });

  private sync = inject(ProofSyncService);
  private syncSubs = new Subscription();
  private telemetryLoad = new Subscription();

  // ==========================================================================
  // 1. NAVIGATION & VIEW STATE
  // ==========================================================================
  activeView = signal<'home' | 'workspace' | 'queue' | 'dashboard'>('home');
  sidebarCollapsed = signal<boolean>(false);
  dashboardTab = signal<DashboardTab>('analytics');
  selectedMode = signal<ProofMode>('standard');
  activeFilter = signal<IssueFilter>('all');
  openDropdownId = signal<string | null>(null);
  uploadModalOpen = signal<boolean>(false);
  shortcutsModalOpen = signal<boolean>(false);
  private readonly reducedMotionQuery = typeof window !== 'undefined' ? window.matchMedia?.('(prefers-reduced-motion: reduce)') : undefined;
  readonly prefersReducedMotion = signal(this.reducedMotionQuery?.matches ?? false);
  private readonly motionPreference = signal(localStorage.getItem('pd_animations_enabled') !== 'false');
  readonly animationsEnabled = computed(() => this.motionPreference() && !this.prefersReducedMotion());

  setAnimationsEnabled(enabled: boolean): void {
    this.motionPreference.set(enabled);
    localStorage.setItem('pd_animations_enabled', String(enabled));
  }

  constructor() {
    this.reducedMotionQuery?.addEventListener('change', (event: MediaQueryListEvent) => {
      this.prefersReducedMotion.set(event.matches);
    });
  }

  // ==========================================================================
  // 2. USER REGISTRY & ROLE-BASED ACCESS SIGNALS
  // ==========================================================================
  users = signal<AppUser[]>([]);
  selectedUserId = signal<string>(localStorage.getItem('pd_active_user_id') || '');
  newUserName = signal<string>('');
  newUserRole = signal<UserRole>('Admin');

  activeUsers = computed(() => this.users().filter((u) => u.active));

  currentUser = computed(() => {
    const id = this.selectedUserId();
    if (!id) return null;
    return this.activeUsers().find((u) => u.id === id) ?? null;
  });

  effectiveRole = computed<UserRole>(() => {
    const activeAdmins = this.activeUsers().filter((u) => u.role === 'Admin');
    if (this.users().length === 0 || activeAdmins.length === 0) return 'Admin';
    return this.currentUser()?.role ?? 'Viewer';
  });

  isAdmin = computed(() => this.effectiveRole() === 'Admin');
  isExecutive = computed(() => this.effectiveRole() === 'Executive');
  canViewDashboard = computed(() => ['Admin', 'Executive'].includes(this.effectiveRole()));
  canRunProofs = computed(() => ['Admin', 'Executive', 'Proofreader'].includes(this.effectiveRole()));
  canEditCheckboxes = computed(() => ['Admin', 'Executive', 'Proofreader', 'Designer'].includes(this.effectiveRole()));

  // ==========================================================================
  // 3. UPLOAD QUEUE, GUARDRAIL WARNINGS & LIVE STEPPER
  // ==========================================================================
  selectedFiles = signal<File[]>([]);
  isDragging = signal<boolean>(false);
  private proofLoading = signal<{ id: string; message: string; ready: boolean } | null>(null);
  private proofLoad = new Subscription();
  private dismissedUploadBatch = signal(0);
  private pendingWatchQueueIds = signal<ReadonlySet<string>>(new Set());
  private workspaceJob = computed(() => {
    const jobs = this.queueJobs();
    for (const id of this.pendingWatchQueueIds()) {
      const job = jobs.find((item) => item.id === id);
      if (job) return job;
    }
    return jobs.find((item) => {
      const batch = /^upload-q-(\d+)-/.exec(item.id);
      return batch && Number(batch[1]) > this.dismissedUploadBatch() && item.status === 'queued';
    });
  });
  readonly isLoading = computed(() => !!(this.workspaceJob() || this.proofLoading()));
  readonly loadingStageIndex = computed(() => {
    const job = this.workspaceJob();
    if (!job) return this.proofLoading()?.ready ? 4 : -1;
    if (job.id.startsWith('upload-q-')) return 0;
    return { queued: 1, splitting: 2, analyzing: 3, completed: 4, failed: -1 }[job.status];
  });
  readonly statusMessage = computed(() => {
    const job = this.workspaceJob();
    return job ? `${job.stageLabel}: ${job.fileName}` : this.proofLoading()?.message ?? '';
  });
  limitWarning = signal<string | null>(null);
  actionError = signal('');

  queueJobs = signal<QueueJobItem[]>([]);
  queueFilterStatus = signal<'all' | 'active' | 'completed' | 'failed'>('all');
  queueFilterUser = signal('');
  queueHistoryFilterUser = signal('');
  queueNow = signal(Date.now());
  retryingQueueIds = signal<ReadonlySet<string>>(new Set());

  editingQueueJob = signal<QueueJobItem | null>(null);
  reassignTargetUserId = signal<string>('');

  private queuePollTimer: ReturnType<typeof setInterval> | null = null;
  private queueRequest = 0;
  private appliedQueueRequest = 0;
  private uploadBatch = 0;

  // ==========================================================================
  // 4. ACTIVE PROOF & TEAM LIBRARY STATE
  // ==========================================================================
  activeProofId = signal<string | null>(null);
  activeProofMode = signal<ProofMode>('standard');
  activeProofTimestamp = signal<string>('');
  proofResult = signal<ProofFormat | null>(null);
  rawJsonDump = signal<string | null>(null);
  showRawOutput = signal<boolean>(false);

  searchQuery = signal<string>('');
  proofHistory = signal<ProofSummary[]>([]);
  historySort = signal<HistorySort>('newest');
  historyNeedsFixes = signal(false);
  private historyLoad = new Subscription();
  private deletingProofIds = new Set<string>();
  private pendingItemSaves = signal<ReadonlyMap<string, string>>(new Map());
  private resettingProofIds = signal<ReadonlySet<string>>(new Set());
  readonly hideResolved = signal(false);
  readonly isResettingCheckboxes = computed(() => this.resettingProofIds().has(this.activeProofId() ?? ''));
  readonly canResetCheckboxes = computed(() => {
    const id = this.activeProofId();
    const proof = this.proofResult();
    return !!id && !!proof && this.canEditCheckboxes() && !this.isResettingCheckboxes() &&
      !this.proofLoading() && ![...this.pendingItemSaves().values()].includes(id) &&
      [...proof.mustFix, ...proof.consistency].some((row) => row.check1 || row.check2 || row.check3);
  });

  // ==========================================================================
  // 5. DASHBOARD DATE FILTERS, PRICING TIER & DEVELOPER SETTINGS
  // ==========================================================================
  dashboardRange = signal<DashboardRange>('30d');
  dateFrom = signal<string>('');
  dateTo = signal<string>('');

  userSettingsModalOpen = signal<boolean>(false);
  notificationsEnabled = signal<boolean>(true);
  soundEnabled = signal<boolean>(true);
  // A different profile or backend uses the default until its saved preference arrives.
  private userSettingsKey = computed(() => {
    const user = this.currentUser();
    return user ? JSON.stringify([this.apiEndpoint(), user.id]) : null;
  });
  private savedTheme = linkedSignal({ source: this.userSettingsKey, computation: (): ProofTheme => DEFAULT_THEME });
  private themePreview = linkedSignal({ source: this.userSettingsKey, computation: (): ProofTheme | null => null });
  readonly theme = computed(() => this.themePreview() ?? this.savedTheme());
  private userSettingsReady = linkedSignal({ source: this.userSettingsKey, computation: () => false });
  readonly userSettingsSaving = linkedSignal({ source: this.userSettingsKey, computation: () => false });
  readonly userSettingsError = linkedSignal({ source: this.userSettingsKey, computation: () => '' });
  readonly canSaveUserSettings = computed(() => this.userSettingsReady() && !this.userSettingsSaving());
  private userSettingsLoad = new Subscription();
  private userSettingsSave = new Subscription();
  hideOtherUsersProofs = signal<boolean>(false);
  historyScope = signal<'team' | 'user'>('team');
  historyPageSize = signal<number>(20);
  selectedProofIds = signal<string[]>([]);
  timezoneId = signal<string>(
    Intl.DateTimeFormat().resolvedOptions().timeZone || 'America/New_York'
  );
  private dashboardDateFormatter = computed(() => {
    const options: Intl.DateTimeFormatOptions = { year: 'numeric', month: '2-digit', day: '2-digit' };
    try {
      return new Intl.DateTimeFormat('en-CA', { ...options, timeZone: this.timezoneId() });
    } catch {
      return new Intl.DateTimeFormat('en-CA', options);
    }
  });
  defaultProofMode = signal<ProofMode>('standard');

  analyticsAutoRefreshMinutes = signal<number>(5);
  analyticsLiveSync = signal<boolean>(true);
  lastAnalyticsRefreshUtc = signal<string>('');

  pipelinePhase = signal<1 | 2>(
    Number(localStorage.getItem('pd_pipeline_phase')) === 2 ? 2 : 1
  );
  enableRawDrawer = signal<boolean>(
    localStorage.getItem('pd_enable_raw_drawer') !== 'false'
  );
  autoFlagClientConfirm = signal<boolean>(
    localStorage.getItem('pd_auto_flag_client') !== 'false'
  );
  apiEndpoint = signal<string>(
    localStorage.getItem('pd_api_endpoint') || defaultApiEndpoint()
  );
  private recentProofsKey = computed(() => {
    const userId = this.currentUser()?.id;
    if (!userId) return null;
    const endpoint = this.apiEndpoint().replace(/\/+$/, '');
    return `pd_recent_proofs:${encodeURIComponent(endpoint)}:${encodeURIComponent(userId)}`;
  });
  private recentProofsList = linkedSignal(() => {
    const key = this.recentProofsKey();
    if (!key) return [];
    try {
      const rows: unknown = JSON.parse(localStorage.getItem(key) ?? '[]');
      if (!Array.isArray(rows)) return [];
      return rows.filter((row): row is Omit<RecentProof, 'views'> & { views?: number } =>
        typeof row?.id === 'string' && typeof row.title === 'string' && typeof row.detail === 'string'
      ).slice(0, RECENT_PROOF_LIMIT).map((row) => ({
        ...row, views: typeof row.views === 'number' && Number.isSafeInteger(row.views) && row.views > 0 ? row.views : 1,
      }));
    } catch {
      return [];
    }
  });
  readonly recentProofs = this.recentProofsList.asReadonly();
  pdfSizeMaxMb = signal<number>(Math.max(0, Number(localStorage.getItem('pd_pdf_size_max_mb')) || 0));
  pageCountMax = signal<number>(Math.max(0, Number(localStorage.getItem('pd_page_count_max')) || 0));

  maxPdfsPerBatch = signal<number>(
    Number(localStorage.getItem('pd_max_pdfs_batch')) || 5
  );
  maxTokensPerUser = signal<number>(
    localStorage.getItem('pd_max_tokens_user') !== null
      ? Number(localStorage.getItem('pd_max_tokens_user'))
      : 250000
  );
  stalledThresholdMinutes = signal<number>(
    localStorage.getItem('pd_stalled_threshold_min') !== null
      ? Number(localStorage.getItem('pd_stalled_threshold_min'))
      : 5
  );

  modelPricingTier = signal<ClaudeModelPricingTier>(
    (localStorage.getItem('pd_model_pricing_tier') as ClaudeModelPricingTier) || 'sonnet-4.6'
  );

  aiConfig = signal<AiConfigResponse | null>(null);
  aiConfigLoading = signal<boolean>(false);
  aiConfigSaving = signal<boolean>(false);
  aiConnectionTesting = signal<boolean>(false);
  aiPromptSaving = signal<boolean>(false);
  aiPresetSaving = signal<boolean>(false);
  aiStatusBanner = signal<{ kind: 'success' | 'error' | 'info'; message: string } | null>(null);
  aiLiveTestResult = signal<AiConnectionTestResult | null>(null);

  isAiReady = computed(() => {
    const cfg = this.aiConfig();
    if (!cfg) return true;
    return !cfg.requiresApiKey || cfg.hasApiKey;
  });

  activePricingRates = computed(() => {
    const cfg = this.aiConfig();
    if (cfg) {
      const inRate = Number(cfg.inputCostPerMillion ?? 0);
      const outRate = Number(cfg.outputCostPerMillion ?? 0);
      return {
        label: `${cfg.modelId} ($${inRate.toFixed(2)} / $${outRate.toFixed(2)} per 1M)`,
        inputPerM: inRate,
        outputPerM: outRate,
      };
    }

    const tier = this.modelPricingTier();
    if (tier === 'haiku-4.5') {
      return { label: 'Claude Haiku ($0.80 / $4.00 per 1M)', inputPerM: 0.8, outputPerM: 4.0 };
    }
    if (tier === 'opus-4.6') {
      return { label: 'Claude Opus ($15.00 / $75.00 per 1M)', inputPerM: 15.0, outputPerM: 75.0 };
    }
    return { label: 'Claude Sonnet ($3.00 / $15.00 per 1M)', inputPerM: 3.0, outputPerM: 15.0 };
  });

  estimateTokensCostUsd(inputTokens: number, outputTokens: number): number {
    const rates = this.activePricingRates();
    return (inputTokens / 1_000_000) * rates.inputPerM + (outputTokens / 1_000_000) * rates.outputPerM;
  }

  estimateProofCostUsd(proof: ProofSummary): number {
    const inTok = proof.inputTokens ?? 0;
    const outTok = proof.outputTokens ?? 0;
    if (proof.inputCostPerMillion != null && proof.outputCostPerMillion != null) {
      return (inTok / 1_000_000) * proof.inputCostPerMillion + (outTok / 1_000_000) * proof.outputCostPerMillion;
    }
    return this.estimateTokensCostUsd(inTok, outTok);
  }

  /** Ensures MySQL DATETIME strings without a timezone suffix are parsed as UTC. */
  private ensureUtcIso(ts?: string | null): string {
    if (!ts) return '';
    const trimmed = ts.trim();
    if (!trimmed) return '';
    return /([zZ]|[+-]\d{2}:?\d{2})$/.test(trimmed) ? trimmed : `${trimmed}Z`;
  }

  // ==========================================================================
  // 6. COMPUTED SELECTORS (QUEUE, DAILY TOKEN CAP, ANALYTICS)
  // ==========================================================================
  activeQueueCount = computed(
    () =>
      this.queueJobs().filter((j) =>
        ['queued', 'splitting', 'analyzing'].includes(j.status)
      ).length
  );

  queueUserFilterOptions = computed(() => {
    const knownNames = new Set(this.users().map((u) => u.name));
    const options: { value: string; label: string; removed: boolean }[] = this.users().map((u) => ({
      value: u.name,
      label: u.active ? `${u.name} (${u.role})` : `${u.name} (Suspended)`,
      removed: false,
    }));

    const legacyNames = new Set<string>();
    for (const job of this.queueJobs()) {
      if (job.submittedBy && !knownNames.has(job.submittedBy)) {
        legacyNames.add(job.submittedBy);
      }
    }
    for (const legacy of legacyNames) {
      options.push({
        value: legacy,
        label: `${legacy} (Removed)`,
        removed: true,
      });
    }

    return options;
  });

  isRemovedOrInactiveUser(userName: string): boolean {
    if (!userName || userName === 'Team' || userName === 'Unassigned') return false;
    const match = this.users().find((u) => u.name === userName);
    return !match || !match.active;
  }

  private currentLocalDay = computed(() => this.toLocalDateString(new Date(this.queueNow())));

  /** Sums tokens consumed by the active user during today's local calendar day. */
  currentUserTokensUsed = computed(() => {
    const u = this.currentUser();
    if (!u) return 0;

    const todayStr = this.currentLocalDay();
    // Older servers only return a display name; don't attribute ambiguous rows to either user.
    const uniqueDisplayName = this.users().filter((user) => user.name === u.name).length === 1;
    return this.proofHistory()
      .filter(
        (p) =>
          (p.submittingUserId ? p.submittingUserId === u.id : uniqueDisplayName && p.createdByUser === u.name) &&
          p.createdAtUtc &&
          this.toLocalDateString(new Date(p.createdAtUtc)) === todayStr
      )
      .reduce((sum, p) => sum + (p.inputTokens ?? 0) + (p.outputTokens ?? 0), 0);
  });

  isCurrentUserOverTokenLimit = computed(() => {
    const cap = this.maxTokensPerUser();
    if (cap <= 0 || this.isAdmin()) return false;
    return this.currentUserTokensUsed() >= cap;
  });

  filteredQueueJobs = computed(() => {
    const statusFilter = this.queueFilterStatus();
    const userFilter = this.queueFilterUser();
    const q = this.searchQuery().trim().toLowerCase();

    return this.queueJobs().filter((job) => {
      if (statusFilter === 'active' && !['queued', 'splitting', 'analyzing'].includes(job.status))
        return false;
      if (statusFilter === 'completed' && job.status !== 'completed') return false;
      if (statusFilter === 'failed' && job.status !== 'failed') return false;
      if (userFilter && job.submittedBy !== userFilter) return false;
      if (!q) return true;
      return (
        job.fileName.toLowerCase().includes(q) ||
        (job.jobNumber ?? '').toLowerCase().includes(q) ||
        (job.clientName ?? '').toLowerCase().includes(q) ||
        (job.projectName ?? '').toLowerCase().includes(q) ||
        job.submittedBy.toLowerCase().includes(q)
      );
    });
  });

  private resolveCreatorName(r: any): string {
    const rawUserId = String(r?.submittingUserId ?? r?.SubmittingUserId ?? r?.userId ?? r?.UserId ?? '');
    const matchedUser = rawUserId ? this.users().find((usr) => usr.id === rawUserId) : undefined;
    return typeof r?.createdByUser === 'string' && r.createdByUser.trim()
      ? r.createdByUser
      : r?.createdByUser?.displayName ?? r?.createdByUser?.DisplayName ?? r?.submittingUser?.displayName ?? r?.SubmittingUser?.DisplayName ?? matchedUser?.name ?? (rawUserId || 'Unassigned');
  }

  private normalizeProofRows(rows: any[]): ProofSummary[] {
    const existingById = new Map(this.proofHistory().map((item) => [String(item.id), item]));
    const pendingProofIds = new Set(this.pendingItemSaves().values());
    const queueByProofId = new Map(
      this.queueJobs()
        .filter((j) => j.proofId)
        .map((j) => [String(j.proofId), j])
    );

    return (Array.isArray(rows) ? rows : []).map((r) => {
      const id = String(r?.id ?? r?.runId ?? r?.RunId ?? '');
      const prev = existingById.get(id);
      const qJob = queueByProofId.get(id);
      const rawJobNumber =
        r?.jobNumber ??
        r?.JobNumber ??
        r?.job_number ??
        prev?.jobNumber ??
        qJob?.jobNumber ??
        '';
      const rawFileSizeMb =
        r?.fileSizeMb ??
        r?.FileSizeMb ??
        r?.file_size_mb ??
        prev?.fileSizeMb ??
        qJob?.fileSizeMb ??
        null;
      const pending = prev && pendingProofIds.has(id);

      return {
        ...r,
        id,
        jobNumber: String(rawJobNumber ?? '').trim(),
        fileSizeMb: rawFileSizeMb !== null && rawFileSizeMb !== undefined && String(rawFileSizeMb).trim() !== ''
          ? String(rawFileSizeMb).trim()
          : null,
        submittingUserId: String(r?.submittingUserId ?? r?.SubmittingUserId ?? '').trim() || undefined,
        createdByUser: this.resolveCreatorName(r),
        createdAtUtc: this.ensureUtcIso(r?.createdAtUtc ?? r?.CreatedAtUtc ?? ''),
        ...(pending ? {
          fixedCount: prev.fixedCount,
          hallucinatedCount: prev.hallucinatedCount,
          clientEscalationCount: prev.clientEscalationCount,
          status: prev.status,
        } : {}),
      };
    });
  }

  private matchesCurrentUser(creator: string | undefined): boolean {
    const u = this.currentUser();
    if (!u) return true;
    const val = (creator ?? '').trim();
    return val === u.name || val === u.id || val === u.email;
  }

  isCurrentUserProof(proof: ProofSummary): boolean {
    const u = this.currentUser();
    if (!u) return false;
    if (proof.submittingUserId) {
      return proof.submittingUserId === u.id;
    }
    return this.matchesCurrentUser(proof.createdByUser);
  }

  userTelemetry = signal<UserTelemetrySummary | null>(null);
  userTelemetryRange = signal<'7d' | '30d' | 'all'>('30d');

  myProofs = computed(() => {
    const u = this.currentUser();
    if (!u) return [];
    return this.proofHistory()
      .filter((p) => this.isCurrentUserProof(p))
      .sort((a, b) => b.createdAtUtc.localeCompare(a.createdAtUtc));
  });

  myDashboardStats = computed(() => {
    const u = this.currentUser();
    const myList = this.myProofs();
    const allList = this.proofHistory();
    const server = this.userTelemetry();
    const matchesServer = !!u && server?.userId === u.id;

    const proofsCount = myList.length > 0 ? myList.length : (matchesServer ? server.userProofsCount : 0);
    const totalItems = myList.length > 0
      ? myList.reduce((sum, p) => sum + (p.totalCount ?? 0), 0)
      : (matchesServer ? server.userTotalItems : 0);
    const fixedItems = myList.length > 0
      ? myList.reduce((sum, p) => sum + (p.fixedCount ?? 0), 0)
      : (matchesServer ? server.userFixedItems : 0);
    const fixCompletionPct = totalItems > 0
      ? Math.round((fixedItems / totalItems) * 100)
      : (matchesServer ? Math.round(server.userFixCompletionPct) : 0);

    const userTokensFromHistory = myList.reduce((sum, p) => sum + (p.inputTokens ?? 0) + (p.outputTokens ?? 0), 0);
    const companyTokensFromHistory = allList.reduce((sum, p) => sum + (p.inputTokens ?? 0) + (p.outputTokens ?? 0), 0);

    const userTokens = myList.length > 0 || !matchesServer ? userTokensFromHistory : server.userTotalTokens;
    const companyTokens = companyTokensFromHistory > 0 || !matchesServer ? companyTokensFromHistory : server.companyTotalTokens;
    const tokenSharePct = companyTokens > 0
      ? Number(((userTokens * 100) / companyTokens).toFixed(1))
      : (matchesServer ? server.userTokenSharePct : 0);

    const hasSectionCounts = myList.some((p) => p.mustFixCount !== undefined || p.consistencyCount !== undefined);
    const mustFixCount = hasSectionCounts
      ? myList.reduce((sum, p) => sum + (p.mustFixCount ?? 0), 0)
      : (matchesServer ? server.mustFixCount : 0);
    const consistencyCount = hasSectionCounts
      ? myList.reduce((sum, p) => sum + (p.consistencyCount ?? 0), 0)
      : (matchesServer ? server.consistencyCount : 0);
    const sendToClientCount = myList.length > 0
      ? myList.reduce((sum, p) => sum + (p.clientEscalationCount ?? 0), 0)
      : (matchesServer ? server.sendToClientCount : 0);
    const hallucinatedCount = myList.length > 0
      ? myList.reduce((sum, p) => sum + (p.hallucinatedCount ?? 0), 0)
      : (matchesServer ? server.hallucinatedCount : 0);

    const range = this.userTelemetryRange();
    let cutoffDay = '';
    if (range !== 'all') {
      const today = this.dashboardCalendarDay(new Date(this.queueNow()));
      const d = new Date(`${today}T00:00:00Z`);
      d.setUTCDate(d.getUTCDate() - (range === '7d' ? 6 : 29));
      cutoffDay = d.toISOString().slice(0, 10);
    }

    const dailyMap = new Map<string, { day: string; proofsCount: number; tokensUsed: number }>();
    if (myList.length > 0) {
      for (const p of myList) {
        const day = this.dashboardCalendarDay(new Date(p.createdAtUtc));
        if (!day || (cutoffDay && day < cutoffDay)) continue;
        const prev = dailyMap.get(day) ?? { day, proofsCount: 0, tokensUsed: 0 };
        prev.proofsCount += 1;
        prev.tokensUsed += (p.inputTokens ?? 0) + (p.outputTokens ?? 0);
        dailyMap.set(day, prev);
      }
    } else if (matchesServer && server.dailyActivity.length > 0) {
      for (const pt of server.dailyActivity) {
        if (cutoffDay && pt.day < cutoffDay) continue;
        dailyMap.set(pt.day, { day: pt.day, proofsCount: pt.proofsCount, tokensUsed: pt.tokensUsed });
      }
    }

    const dailyActivity = [...dailyMap.values()].sort((a, b) => a.day.localeCompare(b.day));

    return {
      proofsCount,
      companyProofsCount: allList.length > 0 ? allList.length : (matchesServer ? server.companyProofsCount : 0),
      totalItems,
      fixedItems,
      fixCompletionPct,
      userTokens,
      companyTokens,
      tokenSharePct,
      mustFixCount,
      consistencyCount,
      sendToClientCount,
      hallucinatedCount,
      dailyActivity,
    };
  });

  private searchHistory(restrictToSelf: boolean, userFilter = ''): ProofSummary[] {
    const q = this.searchQuery().trim().toLowerCase();
    const needsFixes = this.historyNeedsFixes();
    const matches = this.proofHistory().filter((p) => {
      if (restrictToSelf && !this.matchesCurrentUser(p.createdByUser)) return false;
      if (userFilter && p.createdByUser !== userFilter) return false;
      if (needsFixes && remainingFixes(p) === 0) return false;
      if (!q) return true;
      return (
        p.jobNumber?.toLowerCase().includes(q) ||
        p.clientName?.toLowerCase().includes(q) ||
        p.projectName?.toLowerCase().includes(q) ||
        p.createdByUser?.toLowerCase().includes(q)
      );
    });
    const sort = this.historySort();
    return matches.sort((a, b) => {
      const newestFirst = b.createdAtUtc.localeCompare(a.createdAtUtc);
      if (sort === 'newest') return newestFirst;
      if (sort === 'remaining-desc' || sort === 'remaining-asc') {
        const difference = remainingFixes(a) - remainingFixes(b);
        return (sort === 'remaining-asc' ? difference : -difference) || newestFirst;
      }
      const difference = completionRatio(a) - completionRatio(b);
      return (sort === 'completion-asc' ? difference : -difference) || newestFirst;
    });
  }

  filteredHistory = computed(() => {
    const list = this.searchHistory(this.hideOtherUsersProofs() || this.historyScope() === 'user');
    const size = this.historyPageSize();
    return size > 0 ? list.slice(0, size) : list;
  });

  filteredHistoryEntries = computed(() => {
    const userFilter = this.queueHistoryFilterUser();
    // An explicit queue user takes precedence over the default My Proofs scope.
    const restrictToSelf = !userFilter && (this.hideOtherUsersProofs() || this.historyScope() === 'user');
    return this.searchHistory(restrictToSelf, userFilter);
  });

  activeQueueJobs = computed(() => {
    const restrictToSelf = !this.queueFilterUser() && this.hideOtherUsersProofs();
    const showCompleted = this.queueFilterStatus() === 'completed';
    return this.filteredQueueJobs().filter((job) =>
      !job.id.startsWith('hist-') &&
      (showCompleted || job.status !== 'completed') &&
      (!restrictToSelf || this.matchesCurrentUser(job.submittedBy))
    );
  });

  totalIssuesCount = computed(() => {
    const res = this.proofResult();
    if (!res) return 0;
    return res.mustFix.length + res.consistency.length;
  });

  fixedIssuesCount = computed(() => {
    const res = this.proofResult();
    if (!res) return 0;
    return (
      res.mustFix.filter((i) => i.check1).length +
      res.consistency.filter((i) => i.check1).length
    );
  });

  hallucinatedIssuesCount = computed(() => {
    const res = this.proofResult();
    if (!res) return 0;
    return (
      res.mustFix.filter((i) => i.check2).length +
      res.consistency.filter((i) => i.check2).length
    );
  });

  needClientOkCount = computed(() => {
    const res = this.proofResult();
    if (!res) return 0;
    return (
      res.mustFix.filter((i) => i.confirm || i.check3).length +
      res.consistency.filter((i) => i.confirm || i.check3).length
    );
  });

  private dashboardCalendarDay(date: Date): string {
    if (!Number.isFinite(date.getTime())) return '';
    const parts = this.dashboardDateFormatter().formatToParts(date);
    const getPart = (type: Intl.DateTimeFormatPartTypes) => parts.find((part) => part.type === type)?.value;
    return `${getPart('year')}-${getPart('month')}-${getPart('day')}`;
  }

  dashboardFilteredProofs = computed(() => {
    const from = this.dateFrom();
    const to = this.dateTo();
    const proofs = this.proofHistory();
    if (!from && !to) return proofs;
    return proofs.filter((proof) => {
      const day = this.dashboardCalendarDay(new Date(proof.createdAtUtc));
      return day && (!from || day >= from) && (!to || day <= to);
    });
  });

  dashboardDailyProofs = computed(() => {
    const counts = new Map<string, number>();
    for (const proof of this.dashboardFilteredProofs()) {
      const day = this.dashboardCalendarDay(new Date(proof.createdAtUtc));
      if (day) counts.set(day, (counts.get(day) ?? 0) + 1);
    }
    return [...counts].sort(([left], [right]) => left.localeCompare(right))
      .map(([day, count]) => ({ day, count }));
  });

  dashboardIssueCategories = computed(() => {
    const counts = new Map<string, number>();
    for (const proof of this.dashboardFilteredProofs()) {
      for (const [label, count] of Object.entries(proof.issueCategories ?? {})) {
        const category = label === 'Other' ? 'Other corrections' : label;
        counts.set(category, (counts.get(category) ?? 0) + count);
      }
    }
    return [...counts].map(([label, count]) => ({ label, count }))
      .sort((left, right) => right.count - left.count || left.label.localeCompare(right.label));
  });

  dashboardAttention = computed(() => {
    const proofs = [...this.proofHistory()].sort((a, b) => a.createdAtUtc.localeCompare(b.createdAtUtc));
    return {
      openProofs: proofs.filter((proof) => (proof.totalCount ?? 0) > (proof.fixedCount ?? 0)),
      escalatedProofs: proofs.filter((proof) => (proof.clientEscalationCount ?? 0) > 0),
      queueJobs: this.queueJobs().filter((job) => job.id.startsWith('db-q-') &&
        (this.isQueueJobRetryable(job) || this.getJobStalledMinutes(job) !== null)),
    };
  });

  dashboardCostSummary = computed(() => {
    const models = new Set<string>();
    for (const proof of this.dashboardFilteredProofs()) {
      const m = proof.modelId?.trim();
      if (m) models.add(m);
    }
    const distinctModels = [...models];
    const isMultiModel = distinctModels.length > 1;
    const activeName = this.activePricingRates().label.split(' (')[0];
    return {
      distinctModels,
      isMultiModel,
      label: isMultiModel
        ? 'Factoring tokens & models used'
        : (distinctModels[0] ?? activeName),
      tooltip: isMultiModel
        ? `Models used: ${distinctModels.join(', ')}`
        : this.activePricingRates().label,
    };
  });

  dashboardStats = computed(() => {
    const list = this.dashboardFilteredProofs();
    const totalProofs = list.length;
    const peopleCount = this.users().length;
    const totalIssues = list.reduce((sum, p) => sum + (p.totalCount ?? 0), 0);
    const totalFixed = list.reduce((sum, p) => sum + (p.fixedCount ?? 0), 0);
    const hallucinatedCount = list.reduce((sum, p) => sum + (p.hallucinatedCount ?? 0), 0);

    const inputTokens = list.reduce((sum, p) => sum + (p.inputTokens ?? 0), 0);
    const outputTokens = list.reduce((sum, p) => sum + (p.outputTokens ?? 0), 0);
    const totalTokens = inputTokens + outputTokens;
    const estimatedCostUsd = list.reduce((sum, p) => sum + this.estimateProofCostUsd(p), 0);
    const timedProofs = list.filter((proof) => proof.timeElapsedMs > 0);
    const costedProofs = list.filter((proof) => proof.inputTokens != null && proof.outputTokens != null);

    const tickedPct = totalIssues > 0 ? Math.round((totalFixed / totalIssues) * 100) : 0;
    const hallucinatedPct =
      totalIssues > 0 ? ((hallucinatedCount / totalIssues) * 100).toFixed(1) : '0.0';

    return {
      totalProofs,
      avgIssues: totalProofs > 0 ? (totalIssues / totalProofs).toFixed(1) : '0.0',
      peopleCount,
      totalIssues,
      totalFixed,
      tickedPct,
      hallucinatedCount,
      hallucinatedPct,
      totalTokens,
      estimatedCostUsd,
      averageProcessingSeconds: timedProofs.length
        ? timedProofs.reduce((sum, proof) => sum + proof.timeElapsedMs, 0) / timedProofs.length / 1000
        : null,
      averageCostUsd: costedProofs.length
        ? costedProofs.reduce((sum, proof) => sum + this.estimateProofCostUsd(proof), 0) / costedProofs.length
        : null,
    };
  });

  personLeaderboard = computed(() => {
    const list = this.dashboardFilteredProofs();
    const registeredUsers = this.users();

    const historyByPerson = new Map<
      string,
      {
        proofs: number;
        issues: number;
        fixed: number;
        inputTokens: number;
        outputTokens: number;
        estimatedCostUsd: number;
        lastUpload: string;
      }
    >();

    for (const item of list) {
      const person = item.createdByUser || 'Unassigned';
      const inTok = item.inputTokens ?? 0;
      const outTok = item.outputTokens ?? 0;
      const itemCost = this.estimateProofCostUsd(item);
      const prev = historyByPerson.get(person);
      if (!prev) {
        historyByPerson.set(person, {
          proofs: 1,
          issues: item.totalCount ?? 0,
          fixed: item.fixedCount ?? 0,
          inputTokens: inTok,
          outputTokens: outTok,
          estimatedCostUsd: itemCost,
          lastUpload: item.createdAtUtc,
        });
      } else {
        prev.proofs += 1;
        prev.issues += item.totalCount ?? 0;
        prev.fixed += item.fixedCount ?? 0;
        prev.inputTokens += inTok;
        prev.outputTokens += outTok;
        prev.estimatedCostUsd += itemCost;
        if (new Date(item.createdAtUtc) > new Date(prev.lastUpload)) {
          prev.lastUpload = item.createdAtUtc;
        }
      }
    }

    const grouped = new Map<
      string,
      {
        person: string;
        role: string;
        proofs: number;
        issues: number;
        fixed: number;
        inputTokens: number;
        outputTokens: number;
        tokens: number;
        estimatedCostUsd: number;
        lastUpload: string;
      }
    >();

    for (const u of registeredUsers) {
      const hist = historyByPerson.get(u.name);
      const inputTokens = hist?.inputTokens ?? 0;
      const outputTokens = hist?.outputTokens ?? 0;
      grouped.set(u.name, {
        person: u.name,
        role: u.role,
        proofs: hist?.proofs ?? 0,
        issues: hist?.issues ?? 0,
        fixed: hist?.fixed ?? 0,
        inputTokens,
        outputTokens,
        tokens: inputTokens + outputTokens,
        estimatedCostUsd: hist?.estimatedCostUsd ?? 0,
        lastUpload: hist?.lastUpload ?? u.lastActiveUtc ?? '',
      });
    }

    for (const [person, hist] of historyByPerson.entries()) {
      if (!grouped.has(person)) {
        grouped.set(person, {
          person,
          role: 'Removed',
          proofs: hist.proofs,
          issues: hist.issues,
          fixed: hist.fixed,
          inputTokens: hist.inputTokens,
          outputTokens: hist.outputTokens,
          tokens: hist.inputTokens + hist.outputTokens,
          estimatedCostUsd: hist.estimatedCostUsd,
          lastUpload: hist.lastUpload,
        });
      }
    }

    const rows = Array.from(grouped.values()).sort((a, b) => b.proofs - a.proofs);
    const maxProofs = rows.length > 0 ? Math.max(1, ...rows.map((r) => r.proofs)) : 1;

    return rows.map((r) => ({
      ...r,
      barPct: Math.round((r.proofs / maxProofs) * 100),
      tickedPct: r.issues > 0 ? Math.round((r.fixed / r.issues) * 100) : 0,
    }));
  });

  // ==========================================================================
  // 7. INITIALIZATION, WEB AUDIO CHIME & DESKTOP NOTIFICATIONS
  // ==========================================================================
  init(): void {
    localStorage.removeItem('pd_users');
    if (typeof Notification !== 'undefined' && Notification.permission === 'default') {
      Notification.requestPermission().catch(() => {});
    }
    this.loadSettingsFromBackend();
    this.loadAiConfig();
    this.loadUsersFromBackend();
    this.setDashboardRange('30d');
    this.loadHistory();
    this.fetchBackendQueue();
    this.loadChangelog();
    this.bindRealtimeSync();
  }

  destroy(): void {
    this.telemetryLoad.unsubscribe();
    this.userSettingsLoad.unsubscribe();
    this.userSettingsSave.unsubscribe();
    this.proofLoad.unsubscribe();
    this.proofLoading.set(null);
    this.appliedQueueRequest = this.queueRequest;
    this.stopQueuePolling();
    this.historyLoad.unsubscribe();
    this.syncSubs.unsubscribe();
    this.syncSubs = new Subscription();
    void this.sync.disconnect();
  }

  private bindRealtimeSync(): void {
    this.syncSubs.unsubscribe();
    this.syncSubs = new Subscription();

    this.syncSubs.add(
      this.sync.itemPatched$.subscribe((evt) => {
        if (this.activeProofId() !== evt.proofId) return;
        this.applyRemoteItemPatch({
          proofId: evt.proofId,
          section: evt.section === 'consistency' ? 'consistency' : 'mustFix',
          index: evt.index,
          itemId: evt.itemId,
          check1: evt.changes ? evt.changes.check1 : evt.check1,
          check2: evt.changes ? evt.changes.check2 : evt.check2,
          check3: evt.changes ? evt.changes.check3 : evt.check3,
        });
      })
    );

    this.syncSubs.add(
      this.sync.queueUpdated$.subscribe((evt: any) => {
        // In-flight GETs started before this event may contain an older queue state.
        this.appliedQueueRequest = this.queueRequest;
        const targetId =
          evt?.id || (evt?.queueId !== undefined && evt?.queueId !== null ? `db-q-${evt.queueId}` : '');

        if (evt?.status === 'cleared' || evt?.status === 'deleted') {
          if (evt.status === 'cleared') this.removeClearedQueueJobs();
          else if (targetId) this.removeQueueJob(targetId);
          this.fetchBackendQueue();
          return;
        }

        if (targetId && evt?.status) {
          const existing = this.queueJobs().find((job) => job.id === targetId);
          if (existing) {
            const updated = {
              ...existing,
              status: evt.status,
              stageLabel: evt.stageLabel ?? existing.stageLabel,
              progressPct: evt.status === 'completed' ? 100 : evt.status === 'analyzing' ? 65
                : evt.status === 'queued' ? 15 : existing.progressPct,
              proofId: evt.proofId ?? existing.proofId,
              errorMessage: evt.status === 'queued' ? undefined : evt.errorMessage ?? existing.errorMessage,
            };
            this.updateQueueJob(targetId, updated);
            if (updated.status === 'failed' || (updated.status === 'completed' && updated.proofId)) {
              this.handleWatchedJobs([updated]);
            }
          }
        }

        this.fetchBackendQueue();
      })
    );

    this.syncSubs.add(
      this.sync.proofCompleted$.subscribe((evt) => {
        this.loadHistory();
        this.loadUserTelemetry();
        this.fetchBackendQueue();
        this.notifyJobCompleted(evt.projectName || evt.clientName || 'Proof', evt.jobNumber);
      })
    );

    this.syncSubs.add(this.sync.proofDeleted$.subscribe((id) => this.removeDeletedProof(id)));
    this.syncSubs.add(this.sync.connected$.subscribe((connected) => {
      if (connected) this.checkOpenProofStillExists();
    }));

    this.syncSubs.add(
      this.sync.analyticsUpdated$.subscribe(() => {
        if (!this.analyticsLiveSync()) return;
        this.loadHistory();
        this.loadUserTelemetry();
      })
    );
    void this.sync.connect(this.apiEndpoint());
  }

  /** Synthesizes a clean D5 -> A5 two-tone completion chime via Web Audio API. */
  private playCompletionChime(): void {
    if (!this.soundEnabled()) return;
    try {
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      if (!AudioCtx) return;

      const ctx = new AudioCtx();
      const notes = [587.33, 880];
      notes.forEach((freq, idx) => {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = 'sine';
        osc.frequency.setValueAtTime(freq, ctx.currentTime + idx * 0.14);
        gain.gain.setValueAtTime(0.001, ctx.currentTime + idx * 0.14);
        gain.gain.exponentialRampToValueAtTime(0.14, ctx.currentTime + idx * 0.14 + 0.02);
        gain.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + idx * 0.14 + 0.45);
        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start(ctx.currentTime + idx * 0.14);
        osc.stop(ctx.currentTime + idx * 0.14 + 0.46);
      });
    } catch {
      // Ignore if browser blocks audio before user interaction
    }
  }

  private notifyJobCompleted(title: string, jobNumber?: string): void {
    this.playCompletionChime();
    if (!this.notificationsEnabled()) return;

    if (typeof Notification === 'undefined') return;
    const send = () => {
      new Notification('Proof Desk — Corrections Ready', {
        body: `${title}${jobNumber && jobNumber !== 'N/A' ? ` (Job #${jobNumber})` : ''} has finished proofing.`,
      });
    };

    if (Notification.permission === 'granted') {
      send();
    } else if (Notification.permission === 'default') {
      Notification.requestPermission().then((perm) => {
        if (perm === 'granted') send();
      });
    }
  }

  // ==========================================================================
  // 8. USER MANAGEMENT (100% MYSQL BACKED) & ADMIN JOB SETTINGS / STALL CHECK
  // ==========================================================================
  loadUserSettings(): void {
    if (this.userSettingsSaving()) return;
    this.userSettingsLoad.unsubscribe();
    this.userSettingsSave.unsubscribe();
    const targetId = this.currentUser()?.id;
    const key = this.userSettingsKey();
    if (!targetId || !key || typeof this.api.getUserSettings !== 'function') return;

    this.userSettingsReady.set(false);
    this.userSettingsError.set('');
    this.userSettingsLoad = this.api.getUserSettings(this.apiEndpoint(), targetId).subscribe({
      next: (settings) => {
        if (this.userSettingsKey() !== key) return;
        this.notificationsEnabled.set(settings.notificationsEnabled ?? true);
        this.soundEnabled.set(settings.soundEnabled ?? true);
        this.savedTheme.set(normalizeTheme(settings.theme));
        this.hideOtherUsersProofs.set(settings.hideOtherUsersProofs ?? false);
        if (settings.timezoneId) this.setDashboardTimezone(settings.timezoneId);
        if (settings.defaultProofMode) {
          const resolved = settings.defaultProofMode === 'prepress' || settings.defaultProofMode === 'initial'
            ? settings.defaultProofMode
            : 'standard';
          this.defaultProofMode.set(resolved);
          this.selectedMode.set(resolved);
        }
        this.userSettingsReady.set(true);
      },
      error: () => {
        if (this.userSettingsKey() === key) {
          this.userSettingsError.set('Could not load personal settings. Close and reopen Settings to retry.');
        }
      },
    });
  }

  previewTheme(theme: string): void {
    if (!this.userSettingsSaving()) this.themePreview.set(normalizeTheme(theme));
  }

  closeUserSettings(): void {
    if (this.userSettingsSaving()) return;
    this.themePreview.set(null);
    this.userSettingsModalOpen.set(false);
  }

  saveUserSettings(): void {
    const targetId = this.currentUser()?.id;
    const key = this.userSettingsKey();
    if (!targetId || !key || !this.canSaveUserSettings()) return;

    const payload: UserSettingsPayload = {
      userId: targetId,
      notificationsEnabled: this.notificationsEnabled(),
      soundEnabled: this.soundEnabled(),
      theme: this.theme(),
      hideOtherUsersProofs: this.hideOtherUsersProofs(),
      timezoneId: this.timezoneId(),
      defaultProofMode: this.defaultProofMode(),
    };

    this.userSettingsSaving.set(true);
    this.userSettingsError.set('');
    this.userSettingsSave = this.api.saveUserSettings(this.apiEndpoint(), targetId, payload).subscribe({
      next: () => {
        if (this.userSettingsKey() !== key) return;
        this.savedTheme.set(normalizeTheme(payload.theme));
        this.userSettingsSaving.set(false);
        this.closeUserSettings();
      },
      error: () => {
        if (this.userSettingsKey() !== key) return;
        this.userSettingsSaving.set(false);
        this.userSettingsError.set('Could not save personal settings. Try again.');
      },
    });
  }
  
  loadUsersFromBackend(): void {
    this.api.getUsers(this.apiEndpoint()).subscribe({
      next: (serverUsers) => {
        const list = (Array.isArray(serverUsers) ? serverUsers : []).map((u) => ({
          ...u,
          createdAtUtc: this.ensureUtcIso(u.createdAtUtc),
          lastActiveUtc: u.lastActiveUtc ? this.ensureUtcIso(u.lastActiveUtc) : undefined,
        }));
        this.users.set(list);

        if (list.length > 0) {
          const validSaved = list.find((u) => u.active && u.id === this.selectedUserId());
          if (!validSaved) {
            const firstActive = list.find((u) => u.active);
            if (firstActive) {
              this.selectedUserId.set(firstActive.id);
              localStorage.setItem('pd_active_user_id', firstActive.id);
            }
          }
        } else {
          this.selectedUserId.set('');
          localStorage.removeItem('pd_active_user_id');
        }
        if (!this.userSettingsReady()) this.loadUserSettings();
        this.loadUserTelemetry();
      },
      error: (err) => {
        console.error('Failed to load users from backend:', err);
        this.users.set([]);
      },
    });
  }

  loadUserTelemetry(userId = this.currentUser()?.id): void {
    this.telemetryLoad.unsubscribe();
    this.telemetryLoad = new Subscription();
    if (!userId || typeof this.api.getUserTelemetry !== 'function') {
      if (!userId) this.userTelemetry.set(null);
      return;
    }
    const endpoint = this.apiEndpoint();
    this.telemetryLoad.add(
      this.api.getUserTelemetry(endpoint, userId).subscribe({
        next: (summary) => {
          if (this.apiEndpoint() === endpoint && this.currentUser()?.id === userId) {
            this.userTelemetry.set(summary);
          }
        },
        error: () => {
          // Keep reactive history-derived stats if telemetry endpoint is unavailable.
        },
      })
    );
  }

  selectUser(userId: string): void {
    const profileChanged = this.selectedUserId() !== userId;
    this.selectedUserId.set(userId);
    this.limitWarning.set(null);
    localStorage.setItem('pd_active_user_id', userId);
    if (profileChanged) {
      this.closeUserSettings();
      this.loadUserSettings();
      this.loadUserTelemetry(userId);
    }

    if (!this.canViewDashboard() && this.activeView() === 'dashboard') {
      this.setView('home');
    }

    // Pop up release notes once if the newly selected user hasn't seen the latest version
    if (this.hasUnreadChangelog()) {
      this.isChangelogModalOpen.set(true);
    }
  }

  addUser(): void {
    if (!this.isAdmin()) return;
    const name = this.newUserName().trim();
    if (!name) return;

    const isFirstUser = this.users().length === 0;
    const assignedRole: UserRole = isFirstUser ? 'Admin' : this.newUserRole();

    this.api.createUser(this.apiEndpoint(), { name, role: assignedRole }).subscribe({
      next: (created) => {
        this.users.update((prev) => [...prev, created]);
        this.newUserName.set('');
        this.newUserRole.set('Proofreader');
        if (!this.currentUser()) {
          this.selectUser(created.id);
        }
      },
      error: () => this.actionError.set('Could not create the user.'),
    });
  }

  toggleUserAccess(userId: string): void {
    if (!this.isAdmin()) return;
    const updated = this.users().map((u) =>
      u.id === userId ? { ...u, active: !u.active } : u
    );
    this.users.set(updated);

    if (this.selectedUserId() === userId) {
      const nextActive = updated.find((u) => u.active);
      this.selectUser(nextActive ? nextActive.id : '');
    }
  }

  updateUserRole(userId: string, role: UserRole): void {
    if (!this.isAdmin()) return;
    this.api.updateUser(this.apiEndpoint(), userId, { role }).subscribe({
      next: () => {
        this.users.update((prev) =>
          prev.map((u) => (u.id === userId ? { ...u, role } : u))
        );
        if (!this.canViewDashboard() && this.activeView() === 'dashboard') {
          this.activeView.set('workspace');
        }
      },
      error: () => this.actionError.set('Could not update the user role.'),
    });
  }

  deleteUser(userId: string): void {
    if (!this.isAdmin()) return;
    this.api.deleteUser(this.apiEndpoint(), userId).subscribe({
      next: () => {
        const updated = this.users().filter((u) => u.id !== userId);
        this.users.set(updated);
        if (this.selectedUserId() === userId) {
          const nextActive = updated.find((u) => u.active);
          this.selectUser(nextActive ? nextActive.id : '');
        }
        this.loadHistory();
      },
      error: () => this.actionError.set('Could not delete the user.'),
    });
  }

  getJobStalledMinutes(job: QueueJobItem): number | null {
    if (!['queued', 'splitting', 'analyzing'].includes(job.status)) return null;
    const thresholdMin = this.stalledThresholdMinutes();
    if (thresholdMin <= 0) return null;

    const start = Date.parse(job.startedAtUtc ?? job.createdAtUtc);
    if (!Number.isFinite(start)) return null;

    const elapsedMin = Math.floor((this.queueNow() - start) / 60_000);
    return elapsedMin >= thresholdMin ? elapsedMin : null;
  }

  isQueueJobRetryable(job: QueueJobItem): boolean {
    return job.status === 'failed' ||
      (job.status === 'analyzing' && !!job.retryAtUtc && Date.parse(job.retryAtUtc) <= this.queueNow());
  }

  getAttentionAge(createdAtUtc: string): string {
    const created = Date.parse(createdAtUtc);
    if (!Number.isFinite(created)) return 'Unknown age';
    const minutes = Math.max(0, Math.floor((this.queueNow() - created) / 60_000));
    if (minutes < 1) return 'Just now';
    if (minutes < 60) return `${minutes}m ago`;
    if (minutes < 1440) return `${Math.floor(minutes / 60)}h ago`;
    return `${Math.floor(minutes / 1440)}d ago`;
  }

  getJobElapsedLabel(job: QueueJobItem): string {
    const createdMs = new Date(this.ensureUtcIso(job.createdAtUtc)).getTime();
    if (Number.isNaN(createdMs)) return 'Unknown';
    const diffSec = Math.max(0, Math.floor((Date.now() - createdMs) / 1000));
    if (diffSec < 60) return `${diffSec}s ago`;
    const diffMin = Math.floor(diffSec / 60);
    if (diffMin < 60) return `${diffMin}m ago`;
    const diffHr = Math.floor(diffMin / 60);
    return `${diffHr}h ${diffMin % 60}m ago`;
  }

  openJobSettingsModal(job: QueueJobItem): void {
    if (!this.isAdmin()) return;
    this.editingQueueJob.set(job);
    const matchingActive = this.activeUsers().find((u) => u.name === job.submittedBy);
    this.reassignTargetUserId.set(
      matchingActive?.id ?? this.activeUsers()[0]?.id ?? ''
    );
  }

  closeJobSettingsModal(): void {
    this.editingQueueJob.set(null);
  }

  confirmJobOwnerReassignment(): void {
    if (!this.isAdmin()) return;
    const job = this.editingQueueJob();
    const targetUser = this.activeUsers().find((u) => u.id === this.reassignTargetUserId());
    if (!job || !targetUser) return;

    if (job.proofId) {
      this.api
        .reassignProofOwner(this.apiEndpoint(), job.proofId, {
          proofId: job.proofId,
          jobId: job.id,
          newOwnerUserId: targetUser.id,
          newOwnerName: targetUser.name,
          reassignedByAdmin: this.currentUser()?.name || 'Admin',
        })
        .subscribe({
          next: () => {
            this.queueJobs.update((list) =>
              list.map((j) =>
                j.id === job.id || j.proofId === job.proofId
                  ? { ...j, submittedBy: targetUser.name }
                  : j
              )
            );
            this.loadHistory();
          },
          error: () => this.actionError.set('Could not reassign the proof.'),
        });
    }

    this.closeJobSettingsModal();
  }

  deleteEditingQueueJob(): void {
    const job = this.editingQueueJob();
    if (!this.isAdmin() || !job) return;

    if (job.id.startsWith('db-q-')) {
      const numericId = Number(job.id.replace('db-q-', ''));
      this.api.deleteQueueJob(this.apiEndpoint(), numericId).subscribe({
        next: () => {
          this.appliedQueueRequest = this.queueRequest;
          this.removeQueueJob(job.id);
          if (this.editingQueueJob() === job) this.closeJobSettingsModal();
        },
        error: () => this.actionError.set('Could not delete the queue job.'),
      });
      return;
    }

    if (job.proofId) this.deleteSavedProof(job.proofId);
  }

  clearAllQueueJobs(): void {
    if (!this.isAdmin()) return;

    this.api.clearQueue(this.apiEndpoint()).subscribe({
      next: () => {
        this.appliedQueueRequest = this.queueRequest;
        this.removeClearedQueueJobs();
        this.fetchBackendQueue();
      },
      error: () => this.actionError.set('Could not clear the queue.'),
    });
  }

  // ==========================================================================
  // 9. NAVIGATION & FILTER ACTIONS
  // ==========================================================================
  toggleSidebar(): void {
    this.sidebarCollapsed.update((v) => !v);
  }

  setView(view: 'home' | 'workspace' | 'queue' | 'dashboard', navigate = true): void {
    if (view === 'dashboard' && !this.canViewDashboard()) {
      this.setView('home', navigate);
      return;
    }
    if (view === 'workspace' && this.activeView() !== view) this.checkOpenProofStillExists();
    this.activeView.set(view);
    if (navigate && this.router && this.router.config.length > 0) {
      const targetUrl =
        view === 'home'
          ? '/'
          : view === 'workspace'
            ? (this.activeProofId() ? `/proof-desk/${this.activeProofId()}` : '/proof-desk')
            : view === 'queue'
              ? '/proof-queue'
              : '/admin';
      if (this.router.url !== targetUrl) {
        void this.router.navigateByUrl(targetUrl);
      }
    }
    if (view === 'home' || view === 'dashboard') {
      this.loadHistory();
      this.loadUserTelemetry();
    }
    if (view === 'queue' || view === 'dashboard' || view === 'home') {
      this.fetchBackendQueue();
    }
  }

  syncViewFromUrl(url: string): void {
    const path = (url || '/').split('?')[0];
    if (path.startsWith('/admin')) {
      if (!this.canViewDashboard()) {
        this.setView('home');
        return;
      }
      this.activeView.set('dashboard');
      return;
    }
    if (path.startsWith('/proof-queue')) {
      this.activeView.set('queue');
      return;
    }
    if (path.startsWith('/proof-desk')) {
      this.activeView.set('workspace');
      return;
    }
    this.activeView.set('home');
  }

  setMode(mode: ProofMode): void {
    if (mode !== 'standard' && mode !== 'prepress' && mode !== 'initial') return;
    this.selectedMode.set(mode);
  }

  toggleFilter(filter: IssueFilter): void {
    if (filter === 'done') this.hideResolved.set(false);
    this.activeFilter.set(this.activeFilter() === filter ? 'all' : filter);
  }

  toggleHideResolved(): void {
    this.hideResolved.update((hidden) => !hidden);
    if (this.hideResolved() && this.activeFilter() === 'done') this.activeFilter.set('all');
  }

  matchesRowFilter(item: ReviewItem): boolean {
    if (this.hideResolved() && item.check1) return false;
    const f = this.activeFilter();
    if (f === 'confirm') return item.confirm || item.check3;
    if (f === 'done') return item.check1;
    if (f === 'hallucinated') return item.check2;
    return true;
  }

  toLocalDateString(date: Date): string {
    return date.toLocaleDateString('en-CA');
  }

  setDashboardTimezone(timezone: string): void {
    if (this.timezoneId() === timezone) return;
    this.timezoneId.set(timezone);
    this.setDashboardRange(this.dashboardRange());
  }

  setDashboardRange(range: DashboardRange): void {
    this.dashboardRange.set(range);
    if (range === 'custom') return;
    if (range === 'all') {
      this.dateFrom.set('');
      this.dateTo.set('');
      return;
    }

    const today = this.dashboardCalendarDay(new Date());
    const start = new Date(`${today}T00:00:00Z`);
    const day = start.getUTCDate();
    if (range === 'week') start.setUTCDate(day - start.getUTCDay());
    if (range === '7d') start.setUTCDate(day - 6);
    if (range === 'month') start.setUTCDate(1);
    if (range === '30d') start.setUTCDate(day - 29);
    this.dateFrom.set(start.toISOString().slice(0, 10));
    this.dateTo.set(today);
  }

  // ==========================================================================
  // 10. LIVE LOADING STEPPER & SEQUENTIAL / BACKEND QUEUE ENGINE
  // ==========================================================================
  setSelectedFilesWithBatchCheck(files: File[]): void {
    this.limitWarning.set(null);
    const maxBatch = this.maxPdfsPerBatch();
    if (!this.isAdmin() && maxBatch > 0 && files.length > maxBatch) {
      this.limitWarning.set(
        `Batch limit reached: maximum ${maxBatch} PDFs allowed at once (you selected ${files.length}). Trimmed to first ${maxBatch} files.`
      );
      this.selectedFiles.set(files.slice(0, maxBatch));
      return;
    }
    this.selectedFiles.set(files);
  }

  private updateQueueJob(jobId: string, patch: Partial<QueueJobItem>): void {
    this.queueJobs.update((list) =>
      list.map((item) => (item.id === jobId ? { ...item, ...patch } : item))
    );
  }

  private removeQueueJob(jobId: string): void {
    const watched = new Set(this.pendingWatchQueueIds());
    if (watched.delete(jobId)) this.pendingWatchQueueIds.set(watched);
    this.queueJobs.update((list) => list.filter((job) => job.id !== jobId));
  }

  private removeClearedQueueJobs(): void {
    this.pendingWatchQueueIds.set(new Set());
    this.queueJobs.update((list) => list.filter((job) => !job.id.startsWith('db-q-')));
    this.stopQueuePolling();
  }

  private startQueuePolling(): void {
    if (this.queuePollTimer) return;
    this.queuePollTimer = setInterval(() => {
      this.fetchBackendQueue();
    }, 3000);
  }

  private stopQueuePolling(): void {
    if (this.queuePollTimer) {
      clearInterval(this.queuePollTimer);
      this.queuePollTimer = null;
    }
  }

  /** Advances the workspace through the watched jobs in a batch, ignoring other users' jobs. */
  private handleWatchedJobs(jobs: QueueJobItem[]): void {
    const pending = this.pendingWatchQueueIds();
    if (!pending.size) return;
    const watched = new Set(pending);
    let completed: QueueJobItem | undefined;
    for (const job of jobs) {
      if (job.status !== 'completed' && job.status !== 'failed') continue;
      if (!watched.delete(job.id)) continue;
      if (job.status === 'failed') {
        this.actionError.set(job.errorMessage || `${job.fileName}: ${job.stageLabel}. Open Proof Queue to retry.`);
      } else if (job.proofId) {
        completed = job;
      } else {
        this.actionError.set(`${job.fileName} is ready. Open Proof History to find its corrections.`);
      }
    }
    if (watched.size !== pending.size) this.pendingWatchQueueIds.set(watched);
    if (completed?.proofId) {
      if (!this.workspaceJob()) {
        this.activeView.set('workspace');
        if (this.router && this.router.config.length > 0) {
          void this.router.navigate(['/proof-desk', completed.proofId]);
        }
      }
      this.loadWorkspaceProof(completed.proofId, `Ready — loading ${completed.projectName || completed.fileName}…`, '', true);
      this.loadHistory();
      this.loadUserTelemetry();
      this.loadUsersFromBackend();
    }
  }

  fetchBackendQueue(): void {
    const request = ++this.queueRequest;
    this.queueNow.set(Date.now());
    this.api.getQueue(this.apiEndpoint()).subscribe({
      next: (serverItems) => {
        if (request <= this.appliedQueueRequest) return;
        this.appliedQueueRequest = request;
        const incoming = (Array.isArray(serverItems) ? serverItems : []).map((item, idx) => ({
          ...item,
          id: item.id || `srv-q-${idx}`,
          createdAtUtc: this.ensureUtcIso(item.createdAtUtc),
        }));

        const incomingIds = new Set(incoming.map((job) => job.id));
        if ([...this.pendingWatchQueueIds()].some((id) => !incomingIds.has(id))) {
          this.pendingWatchQueueIds.update((ids) => new Set([...ids].filter((id) => incomingIds.has(id))));
          this.actionError.set('A watched job is no longer in the queue. Check Proof History for its result.');
        }

        const prevMap = new Map(this.queueJobs().map((j) => [j.id, j.status]));
        for (const item of incoming) {
          const prevStatus = prevMap.get(item.id);
          if (prevStatus && prevStatus !== 'completed' && item.status === 'completed') {
            this.notifyJobCompleted(item.projectName || item.fileName, item.jobNumber);
          }
        }

        const localUploads = this.queueJobs().filter((job) => job.id.startsWith('upload-q-'));
        const merged = [...localUploads, ...incoming];
        this.queueJobs.set(merged);
        this.syncHistoryIntoQueueLibrary(this.proofHistory());
        this.handleWatchedJobs(incoming);

        const anyActive = merged.some((j) => ['queued', 'splitting', 'analyzing'].includes(j.status));
        if (!anyActive && this.pendingWatchQueueIds().size === 0) {
          this.stopQueuePolling();
        }
      },
      error: (err) => console.error('Failed to fetch queue:', err),
    });
  }

  enqueueSelectedFiles(): void {
    const files = this.selectedFiles();
    if (files.length === 0 || !this.canRunProofs()) return;

    this.limitWarning.set(null);
    this.actionError.set('');

    if (!this.isAdmin()) {
      const maxBatch = this.maxPdfsPerBatch();
      const activeInQueue = this.activeQueueCount();
      if (maxBatch > 0 && activeInQueue + files.length > maxBatch) {
        this.limitWarning.set(
          `Queue overload protection: at most ${maxBatch} active PDFs can be queued at once (${activeInQueue} currently running).`
        );
        return;
      }

      const tokenCap = this.maxTokensPerUser();
      if (tokenCap > 0 && this.currentUserTokensUsed() >= tokenCap) {
        this.limitWarning.set(
          `Daily token limit reached (${this.currentUserTokensUsed().toLocaleString()} / ${tokenCap.toLocaleString()} tokens today). Resets at midnight, or ask an Admin to raise the limit in Dev Settings.`
        );
        return;
      }
    }

    const activeUser = this.currentUser();
    const phase = this.pipelinePhase();
    const now = new Date().toISOString();
    const batch = ++this.uploadBatch;

    const tempJobs: QueueJobItem[] = files.map((file, idx) => ({
      id: `upload-q-${batch}-${idx}`,
      fileName: file.name,
      fileSizeMb: (file.size / 1024 / 1024).toFixed(2),
      mode: this.selectedMode(),
      status: 'queued',
      stageLabel: 'Uploading to queue...',
      progressPct: 10,
      submittedBy: activeUser?.name || 'Team',
      createdAtUtc: now,
    }));

    this.queueJobs.update((existing) => [...tempJobs, ...existing]);
    this.selectedFiles.set([]);
    this.activeFilter.set('all');

    if (files.length > 1) {
      this.setView('queue');
    }

    const mode = this.selectedMode();
    files.forEach((file, idx) => {
      const tempId = tempJobs[idx].id;
      this.api
        .enqueueProof(this.apiEndpoint(), {
          file,
          phase,
          mode,
          user: activeUser,
        })
        .subscribe({
          next: (created) => {
            const backendId = created.id || `db-q-${created.queueId}`;
            this.appliedQueueRequest = this.queueRequest;
            this.queueJobs.update((list) => {
              if (list.some((item) => item.id === backendId)) return list.filter((item) => item.id !== tempId);
              return list.map((item) => item.id === tempId ? {
                ...item,
                id: backendId,
                stageLabel: created.stageLabel || 'Waiting',
                progressPct: 15,
                fileSizeMb: created.fileSizeMb ?? item.fileSizeMb,
              } : item);
            });
            if (batch > this.dismissedUploadBatch()) {
              this.pendingWatchQueueIds.update((ids) => new Set(ids).add(backendId));
            }
            this.startQueuePolling();
            this.fetchBackendQueue();
          },
          error: (err) => {
            console.error('Failed to enqueue proof:', err);
            this.removeQueueJob(tempId);
            const reason = typeof err?.error === 'string' ? err.error
              : err?.error?.detail || err?.message || 'Failed to enqueue proof.';
            this.actionError.set(`${file.name}: ${reason}`);
          },
        });
    });
  }

  /** Retries an eligible server job; queue users can still opt into opening the completed proof. */
  retryQueueJob(jobId: string, watchCompletion = true): void {
    const job = this.queueJobs().find((item) => item.id === jobId);
    if (!job || !jobId.startsWith('db-q-') || !this.canRunProofs() ||
        !this.isQueueJobRetryable(job) || this.retryingQueueIds().has(jobId)) return;

    const numericId = Number(jobId.slice('db-q-'.length));
    this.actionError.set('');
    this.retryingQueueIds.update((ids) => new Set(ids).add(jobId));
    this.api.retryQueueJob(this.apiEndpoint(), numericId).subscribe({
      next: () => {
        this.appliedQueueRequest = this.queueRequest;
        this.queueJobs.update((jobs) => jobs.map((item) => item === job
          ? { ...item, status: 'queued', stageLabel: 'Waiting', errorMessage: null, startedAtUtc: null, retryAtUtc: null,
              createdAtUtc: new Date().toISOString() }
          : item));
        if (watchCompletion) {
          this.pendingWatchQueueIds.update((ids) => new Set(ids).add(jobId));
          this.startQueuePolling();
        }
        this.fetchBackendQueue();
      },
      error: (err) => {
        this.actionError.set(err.status === 409 ? 'This job is no longer eligible for retry.' : 'Could not retry this queue job.');
        this.fetchBackendQueue();
      },
    }).add(() => {
      const ids = new Set(this.retryingQueueIds());
      ids.delete(jobId);
      this.retryingQueueIds.set(ids);
    });
  }

  openCompletedQueueProof(job: QueueJobItem): void {
    if (!job.proofId) return;
    this.activeView.set('workspace');
    const summary = this.proofHistory().find((p) => p.id === job.proofId);
    if (summary) {
      this.selectHistoryItem(summary);
    } else {
      this.selectHistoryItem({
        id: job.proofId,
        jobNumber: job.jobNumber || 'N/A',
        clientName: job.clientName || 'Client',
        projectName: job.projectName || job.fileName,
        createdAtUtc: job.createdAtUtc,
        timeElapsedMs: 0,
        status: 'In Progress',
      });
    }
  }
  // ==========================================================================
  // 11. PROOF HISTORY & ITEM CHECKBOXES (100% MYSQL PERSISTENCE)
  // ==========================================================================
  /** Keeps a previous scope's response from replacing a newer history load. */
  private beginHistoryLoad(): Subscription {
    this.historyLoad.unsubscribe();
    this.historyLoad = new Subscription();
    return this.historyLoad;
  }

  loadHistory(): void {
    const request = this.beginHistoryLoad();
    request.add(this.api.getProofs(this.apiEndpoint()).subscribe({
      next: (rows) => {
        const list = this.normalizeProofRows(rows);
        this.proofHistory.set(list);
        this.syncHistoryIntoQueueLibrary(list);
        this.lastAnalyticsRefreshUtc.set(new Date().toISOString());
        this.loadUserTelemetry();
      },
      error: (err) => {
        console.error('Failed to load proof history from MySQL:', err);
      },
    }));
  }

  loadTeamHistory(): void {
    this.historyScope.set('team');
    const group = this.currentUser()?.groupType;
    const req$ = group ? this.api.getProofsByGroup(this.apiEndpoint(), group) : this.api.getProofs(this.apiEndpoint());
    const request = this.beginHistoryLoad();
    request.add(req$.subscribe({
      next: (rows) => {
        const list = this.normalizeProofRows(rows);
        if (list.length === 0 && group) {
          this.loadHistory();
          return;
        }
        this.proofHistory.set(list);
      },
      error: () => this.loadHistory(),
    }));
  }

  loadUserHistory(): void {
    this.historyScope.set('user');
    const userId = this.currentUser()?.id;
    if (!userId) return;
    const request = this.beginHistoryLoad();
    request.add(this.api.getProofsByUser(this.apiEndpoint(), userId).subscribe({
      next: (rows) => {
        const normalized = this.normalizeProofRows(rows);
        if (normalized.length > 0) {
          this.proofHistory.set(normalized);
          return;
        }
        request.add(this.api.getProofs(this.apiEndpoint()).subscribe({
          next: (allRows) => this.proofHistory.set(this.normalizeProofRows(allRows)),
          error: () => this.proofHistory.set([]),
        }));
      },
      error: () => this.loadHistory(),
    }));
  }

  toggleProofSelection(id: string): void {
    this.selectedProofIds.update((ids) => ids.includes(id) ? ids.filter((x) => x !== id) : [...ids, id]);
  }

  deleteSelectedProofs(): void {
    if (!this.isAdmin()) return;
    this.actionError.set('');
    for (const id of this.selectedProofIds()) this.deleteSavedProof(id);
  }

  private deleteSavedProof(id: string): void {
    if (this.deletingProofIds.has(id)) return;
    const endpoint = this.apiEndpoint();
    this.deletingProofIds.add(id);
    this.api.deleteProof(endpoint, id)
      .pipe(finalize(() => this.deletingProofIds.delete(id)))
      .subscribe({
        next: () => {
          if (this.apiEndpoint() === endpoint) this.removeDeletedProof(id);
        },
        error: (err) => {
          if (this.apiEndpoint() !== endpoint) return;
          if (err.status === 404) this.removeDeletedProof(id);
          else this.actionError.set('Could not delete a saved proof. Failed deletions remain in History.');
        },
      });
  }

  private removeDeletedProof(id: string): void {
    const recent = this.recentProofs();
    const remaining = recent.filter((proof) => proof.id !== id);
    if (remaining.length !== recent.length) this.saveRecentProofs(remaining);
    const pendingId = this.proofLoading()?.id;
    if (pendingId === id) this.cancelProofLoad();
    if (this.activeProofId() === id) this.resetSheet();
    if (this.editingQueueJob()?.proofId === id) this.closeJobSettingsModal();
    this.selectedProofIds.update((ids) => ids.filter((selected) => selected !== id));
    this.proofHistory.update((rows) => rows.filter((row) => row.id !== id));
    this.appliedQueueRequest = this.queueRequest;
    this.queueJobs.update((jobs) => jobs.filter((job) => job.proofId !== id));
    this.loadHistory();
  }

  private checkOpenProofStillExists(): void {
    const id = this.activeProofId();
    if (!id) return;
    const endpoint = this.apiEndpoint();
    this.api.getProofById(endpoint, id).subscribe({
      error: (err) => {
        if (err.status === 404 && this.apiEndpoint() === endpoint) this.removeDeletedProof(id);
      },
    });
  }

  openHistorySettings(proof: ProofSummary): void {
    this.openJobSettingsModal(this.historyQueueJob(proof));
  }

  private historyQueueJob(proof: ProofSummary): QueueJobItem {
    const rawMode = (proof.mode || proof.proofMode || 'standard').trim().toLowerCase();
    const mode: ProofMode = rawMode === 'prepress' || rawMode === 'initial' || rawMode === 'compare' ? rawMode : 'standard';
    return {
      id: `hist-${proof.id}`,
      fileName: `${proof.projectName || 'Menu Proof'} (Job #${proof.jobNumber})`,
      fileSizeMb: proof.fileSizeMb,
      mode,
      status: 'completed',
      stageLabel: proof.status === 'Done' ? 'All fixes done' : `${proof.fixedCount ?? 0}/${proof.totalCount ?? 0} fixed`,
      progressPct: 100,
      submittedBy: proof.createdByUser || 'Unassigned',
      createdAtUtc: this.ensureUtcIso(proof.createdAtUtc),
      proofId: proof.id,
      jobNumber: proof.jobNumber,
      clientName: proof.clientName,
      projectName: proof.projectName,
    };
  }

  private syncHistoryIntoQueueLibrary(rows: ProofSummary[]): void {
    this.queueJobs.update((curr) => {
      const byId = new Map<string, QueueJobItem>();
      const existingProofIds = new Set<string>();

      for (const item of curr) {
        byId.set(item.id, item);
        if (item.proofId) existingProofIds.add(item.proofId);
      }

      for (const r of rows) {
        const histId = `hist-${r.id}`;
        if (!byId.has(histId) && !existingProofIds.has(r.id)) {
          byId.set(histId, this.historyQueueJob(r));
        }
      }

      return Array.from(byId.values());
    });
  }

  selectHistoryItem(item: ProofSummary): void {
    this.activeView.set('workspace');
    if (this.router && this.router.config.length > 0 && this.router.url !== `/proof-desk/${item.id}`) {
      void this.router.navigate(['/proof-desk', item.id]);
    }
    this.loadWorkspaceProof(item.id, `Loading saved proof — ${item.projectName || `Job #${item.jobNumber}`}…`, item.createdAtUtc);
  }

  openRecentProof(proof: RecentProof): void {
    this.activeView.set('workspace');
    if (this.router && this.router.config.length > 0 && this.router.url !== `/proof-desk/${proof.id}`) {
      void this.router.navigate(['/proof-desk', proof.id]);
    }
    if (this.activeProofId() === proof.id && !this.proofLoading()) return;
    this.loadWorkspaceProof(proof.id, `Loading saved proof — ${proof.title}…`);
  }

  openProofById(proofId: string): void {
    if (!proofId) return;
    if (this.activeProofId() === proofId && this.proofResult() && !this.proofLoading()) return;
    if (this.proofLoading()?.id === proofId) return;
    const summary = this.proofHistory().find((p) => p.id === proofId);
    const label = summary ? (summary.projectName || `Job #${summary.jobNumber}`) : `Proof #${proofId}`;
    this.loadWorkspaceProof(proofId, `Loading saved proof — ${label}…`, summary?.createdAtUtc ?? '');
  }

  private saveRecentProofs(proofs: RecentProof[]): void {
    const key = this.recentProofsKey();
    if (!key) return;
    this.recentProofsList.set(proofs);
    try {
      localStorage.setItem(key, JSON.stringify(proofs));
    } catch {
      // Quick jumps still work for the current session if browser storage is unavailable.
    }
  }

  /** Reopens keep their slots; a new proof replaces the least-opened card, oldest on ties. */
  private recordRecentProof(id: string, result: ProofFormat): void {
    const { project, job, proof } = result;
    const jobLabel = job && job !== 'N/A' ? `Job #${job}` : '';
    const detail = [jobLabel, proof ? `Proof ${proof}` : ''].filter(Boolean).join(' · ');
    const entry = { id, title: project || 'Untitled Proof', detail, views: 1 };
    const recent = this.recentProofs();
    if (recent.some((row) => row.id === id)) {
      this.saveRecentProofs(recent.map((row) => row.id === id ? { ...entry, views: row.views + 1 } : row));
      return;
    }

    const evictionIndex = recent.length === RECENT_PROOF_LIMIT
      ? recent.reduce((leastViewed, row, index) => row.views <= recent[leastViewed].views ? index : leastViewed, 0)
      : -1;
    this.saveRecentProofs([entry, ...recent.filter((_, index) => index !== evictionIndex)]);
  }

  /** Dismisses the workspace sheet and stops following queued jobs in the workspace. */
  clearSheet(): void {
    this.dismissedUploadBatch.set(this.uploadBatch);
    this.pendingWatchQueueIds.set(new Set());
    this.cancelProofLoad();
    this.resetSheet();
    if (this.router && this.router.config.length > 0 && this.router.url.startsWith('/proof-desk/')) {
      void this.router.navigate(['/proof-desk']);
    }
  }

  private cancelProofLoad(): void {
    this.proofLoad.unsubscribe();
    this.proofLoading.set(null);
  }

  private resetSheet(): void {
    this.activeProofId.set(null);
    this.activeProofMode.set('standard');
    this.activeProofTimestamp.set('');
    this.proofResult.set(null);
    this.rawJsonDump.set(null);
    this.showRawOutput.set(false);
    this.activeFilter.set('all');
    this.hideResolved.set(false);
  }

  /** Reads a specific saved proof without changing the current workspace selection. */
  readSavedProof(proofId: string, fallbackTimestamp = '') {
    return this.api.getProofById(this.apiEndpoint(), proofId).pipe(map((data) => {
      if (String(data.id) !== proofId) throw new Error('Unexpected saved proof ID');
      const summary = this.proofHistory().find((p) => p.id === proofId);
      const rawMode = String(data.mode ?? summary?.mode ?? summary?.proofMode ?? 'standard').trim().toLowerCase();
      const mode: ProofMode = rawMode === 'prepress' || rawMode === 'initial' || rawMode === 'compare' ? rawMode : 'standard';
      return {
        mode,
        result: this.normalizeProofResult(data.result),
        timestamp: this.ensureUtcIso(data.createdAtUtc || fallbackTimestamp),
        raw: JSON.stringify(data.result, null, 2),
      };
    }));
  }

  private loadWorkspaceProof(proofId: string, message: string, fallbackTimestamp = '', ready = false): void {
    if (this.resettingProofIds().has(proofId)) {
      this.actionError.set('This proof’s checkboxes are being reset. Reopen it when the reset finishes.');
      return;
    }
    this.proofLoad.unsubscribe();
    const endpoint = this.apiEndpoint();
    const recentKey = this.recentProofsKey();
    this.activeFilter.set('all');
    this.proofLoading.set({ id: proofId, message, ready });
    this.proofLoad = this.readSavedProof(proofId, fallbackTimestamp).subscribe({
      next: (data) => {
        this.proofLoading.set(null);
        if (this.apiEndpoint() !== endpoint) return;
        this.activeProofId.set(proofId);
        this.activeProofMode.set(data.mode);
        this.activeProofTimestamp.set(data.timestamp);
        this.proofResult.set(data.result);
        this.rawJsonDump.set(data.raw);
        if (recentKey && recentKey === this.recentProofsKey()) {
          this.recordRecentProof(proofId, data.result);
        }
      },
      error: (err) => {
        this.proofLoading.set(null);
        if (this.apiEndpoint() !== endpoint) return;
        if (err.status === 404) {
          this.removeDeletedProof(proofId);
          this.actionError.set('This saved proof is no longer in History.');
          return;
        }
        console.error('Error loading saved proof from MySQL:', err);
        this.actionError.set('Could not load the saved proof. Try opening it from Proof History.');
      },
    });
  }

  /** Clears checked rows in both sections, including rows hidden by the current filters. */
  async resetCheckboxes(): Promise<void> {
    const proofId = this.activeProofId();
    const proof = this.proofResult();
    if (!proofId || !proof || !this.canResetCheckboxes()) return;

    const endpoint = this.apiEndpoint();
    const user = this.currentUser();
    const rows = (['mustFix', 'consistency'] as const).flatMap((section) =>
      proof[section].map((item, index) => ({ section, item, index }))
        .filter(({ item }) => item.check1 || item.check2 || item.check3)
    );
    const cleared = { check1: false, check2: false, check3: false };
    this.actionError.set('');
    this.resettingProofIds.update((ids) => new Set(ids).add(proofId));
    try {
      let failures = 0;
      // Save one row at a time so a reset doesn't flood the item endpoint or its broadcasts.
      for (const { section, item, index } of rows) {
        const patch = { section, index, itemId: item.id, ...cleared };
        try {
          await lastValueFrom(this.api.patchProofItem(endpoint, proofId, {
            ...patch, updatedByUser: user?.name, updatedByRole: user?.role,
          }), { defaultValue: undefined });
          this.applyRemoteItemPatch({ proofId, ...patch });
        } catch {
          failures++;
        }
      }
      if (failures) {
        const message = `Could not reset ${failures} of ${rows.length} correction rows.`;
        try {
          if (this.activeProofId() === proofId) {
            const saved = await firstValueFrom(this.readSavedProof(proofId));
            if (this.activeProofId() === proofId) {
              this.proofResult.set(saved.result);
              this.rawJsonDump.set(saved.raw);
              this.syncSummaryCounts(proofId, saved.result);
            }
          }
          this.actionError.set(message);
        } catch {
          this.actionError.set(`${message} Reopen the proof to check the saved state.`);
        }
      }
    } finally {
      this.resettingProofIds.update((ids) => {
        const next = new Set(ids);
        next.delete(proofId);
        return next;
      });
      this.loadHistory();
    }
  }

  private normalizeProofResult(raw: any): ProofFormat {
    const mapItems = (items: any[] = []): ReviewItem[] =>
      items.map((item) => {
        const confirm = Boolean(item.confirm);
        return {
          id: item.id,
          where: item.where ?? '',
          problem: item.problem ?? '',
          correction: item.correction ?? '',
          why: item.why ?? '',
          confirm,
          check1: Boolean(item.check1),
          check2: Boolean(item.check2),
          check3:
            item.check3 !== undefined
              ? Boolean(item.check3)
              : this.autoFlagClientConfirm() && confirm,
        };
      });

    return {
      job: raw?.job ?? 'N/A',
      client: raw?.client ?? 'Unknown Client',
      project: raw?.project ?? 'Untitled Project',
      proof: raw?.proof ?? '1',
      mustFix: mapItems(raw?.mustFix),
      consistency: mapItems(raw?.consistency),
      clientReview: raw?.clientReview ?? [],
      coverPage: raw?.coverPage ?? [],
      checked: raw?.checked ?? '',
    };
  }

  toggleCheckbox(
    section: 'mustFix' | 'consistency',
    index: number,
    box: 'check1' | 'check2' | 'check3'
  ): void {
    if (!this.canEditCheckboxes()) return;
    const current = this.proofResult();
    const original = current?.[section][index];
    if (!current || !original || this.isItemSaving(section, index)) return;

    const updatedList = [...current[section]];
    const nextVal = !original[box];
    const target: ReviewItem = {
      ...original,
      [box]: nextVal,
      confirm: box === 'check3' ? nextVal : original.confirm,
    };
    updatedList[index] = target;

    const updatedResult: ProofFormat = { ...current, [section]: updatedList };
    this.proofResult.set(updatedResult);

    const proofId = this.activeProofId();
    if (proofId) {
      const key = this.itemSaveKey(proofId, section, index);
      this.pendingItemSaves.update((saves) => new Map(saves).set(key, proofId));
      this.actionError.set('');
      this.syncSummaryCounts(proofId, updatedResult);

      this.api
        .patchProofItem(this.apiEndpoint(), proofId, {
          section,
          index,
          itemId: target.id,
          [box]: nextVal,
          updatedByUser: this.currentUser()?.name,
          updatedByRole: this.currentUser()?.role,
        })
        .subscribe({
          error: (err) => {
            if (err.status === 404) {
              this.checkOpenProofStillExists();
            }
            if (this.activeProofId() === proofId) {
              this.applyRemoteItemPatch({ proofId, section, index, itemId: target.id, [box]: original[box] });
            } else {
              this.rollbackSummaryTick(proofId, box, nextVal);
            }
            this.actionError.set('Could not save the checkbox change. Please try again.');
            console.error('Failed to save checkbox state to MySQL:', err);
          },
        }).add(() => {
          const saves = new Map(this.pendingItemSaves());
          saves.delete(key);
          this.pendingItemSaves.set(saves);
          if (saves.size === 0) this.loadHistory();
        });
    }
  }

  private itemSaveKey(proofId: string, section: string, index: number): string {
    return `${proofId}:${section}:${index}`;
  }

  isItemSaving(section: string, index: number): boolean {
    const proofId = this.activeProofId();
    return !!proofId && (!!this.proofLoading() ||
      this.isResettingCheckboxes() || this.pendingItemSaves().has(this.itemSaveKey(proofId, section, index)));
  }

  private rollbackSummaryTick(proofId: string, box: 'check1' | 'check2' | 'check3', optimisticValue: boolean): void {
    const countKey = { check1: 'fixedCount', check2: 'hallucinatedCount', check3: 'clientEscalationCount' } as const;
    const field = countKey[box];
    this.proofHistory.update((proofs) => proofs.map((proof) => {
      if (proof.id !== proofId) return proof;
      const count = Math.max(0, (proof[field] ?? 0) + (optimisticValue ? -1 : 1));
      const status = box === 'check1' ? (count > 0 && count === proof.totalCount ? 'Done' : 'In Progress') : proof.status;
      return { ...proof, [field]: count, status };
    }));
  }

  applyRemoteItemPatch(event: RemoteItemPatchEvent): void {
    if (this.activeProofId() !== event.proofId) return;
    const current = this.proofResult();
    if (!current) return;

    const updatedList = current[event.section].map((item, idx) => {
      const matchById = event.itemId !== undefined && item.id === event.itemId;
      const matchByIndex = event.itemId === undefined && idx === event.index;
      return matchById || matchByIndex
        ? {
            ...item,
            check1: event.check1 ?? item.check1,
            check2: event.check2 ?? item.check2,
            check3: event.check3 ?? item.check3,
            confirm: event.check3 ?? item.confirm,
          }
        : item;
    });

    const updatedResult: ProofFormat = { ...current, [event.section]: updatedList };
    this.proofResult.set(updatedResult);
    this.syncSummaryCounts(event.proofId, updatedResult);
  }

  private syncSummaryCounts(proofId: string, updatedResult: ProofFormat): void {
    const items = [...updatedResult.mustFix, ...updatedResult.consistency];
    const total = items.length;
    const fixed = items.filter((item) => item.check1).length;

    this.proofHistory.update((list) =>
      list.map((p) =>
        p.id === proofId
          ? {
              ...p,
              fixedCount: fixed,
              hallucinatedCount: items.filter((item) => item.check2).length,
              clientEscalationCount: items.filter((item) => item.check3).length,
              totalCount: total,
              status: total > 0 && fixed === total ? 'Done' : 'In Progress',
            }
          : p
      )
    );
  }

  deleteCurrentProof(): void {
    const id = this.activeProofId();
    if (!this.isAdmin() || !id) return;
    this.actionError.set('');
    this.deleteSavedProof(id);
  }

  // ==========================================================================
  // 12. DEVELOPER SETTINGS, PRICING MODEL & OVERLOAD LIMITERS (MYSQL SYNCED)
  // ==========================================================================
  loadSettingsFromBackend(): void {
    this.api.getSettings(this.apiEndpoint()).subscribe({
      next: (s) => {
        if (!s) return;
        this.pipelinePhase.set(s.pipelinePhase === 2 ? 2 : 1);
        this.modelPricingTier.set(s.modelPricingTier || 'sonnet-4.6');
        this.maxPdfsPerBatch.set(s.maxPdfsPerBatch ?? 5);
        this.maxTokensPerUser.set(s.maxTokensPerUser ?? 250000);
        this.enableRawDrawer.set(Boolean(s.enableRawDrawer));
        this.autoFlagClientConfirm.set(Boolean(s.autoFlagClientConfirm));
        if (s.apiEndpoint && s.apiEndpoint !== DEFAULT_LOCAL_API && !localStorage.getItem('pd_api_endpoint')
          && s.apiEndpoint !== this.apiEndpoint()) {
          this.apiEndpoint.set(s.apiEndpoint);
          this.loadUserSettings();
        }
      },
      error: (err) => console.error('Failed to load APP_SETTINGS from MySQL:', err),
    });
  }

  private persistSettingsToBackend(): void {
    if (!this.isAdmin()) return;
    this.api
      .saveSettings(this.apiEndpoint(), {
        pipelinePhase: this.pipelinePhase(),
        modelPricingTier: this.modelPricingTier(),
        maxPdfsPerBatch: this.maxPdfsPerBatch(),
        maxTokensPerUser: this.maxTokensPerUser(),
        enableRawDrawer: this.enableRawDrawer(),
        autoFlagClientConfirm: this.autoFlagClientConfirm(),
        apiEndpoint: this.apiEndpoint(),
      })
      .subscribe({
        error: (err) => console.error('Failed to save APP_SETTINGS to MySQL:', err),
      });
  }

  setPipelinePhase(phase: 1 | 2): void {
    if (!this.isAdmin()) return;
    this.pipelinePhase.set(phase);
    localStorage.setItem('pd_pipeline_phase', String(phase));
    this.persistSettingsToBackend();
  }

  setModelPricingTier(tier: ClaudeModelPricingTier): void {
    if (!this.isAdmin()) return;
    this.modelPricingTier.set(tier);
    localStorage.setItem('pd_model_pricing_tier', tier);
    this.persistSettingsToBackend();
  }

  toggleRawDrawerSetting(): void {
    if (!this.isAdmin()) return;
    const next = !this.enableRawDrawer();
    this.enableRawDrawer.set(next);
    localStorage.setItem('pd_enable_raw_drawer', String(next));
    this.persistSettingsToBackend();
  }

  toggleAutoFlagClient(): void {
    if (!this.isAdmin()) return;
    const next = !this.autoFlagClientConfirm();
    this.autoFlagClientConfirm.set(next);
    localStorage.setItem('pd_auto_flag_client', String(next));
    this.persistSettingsToBackend();
  }

  updateMaxPdfsPerBatch(val: number): void {
    if (!this.isAdmin()) return;
    const clean = Math.max(0, Math.floor(Number(val) || 0));
    this.maxPdfsPerBatch.set(clean);
    localStorage.setItem('pd_max_pdfs_batch', String(clean));
    this.persistSettingsToBackend();
  }

  updateMaxTokensPerUser(val: number): void {
    if (!this.isAdmin()) return;
    const clean = Math.max(0, Math.floor(Number(val) || 0));
    this.maxTokensPerUser.set(clean);
    localStorage.setItem('pd_max_tokens_user', String(clean));
    this.persistSettingsToBackend();
  }

  updateStalledThresholdMinutes(val: number): void {
    if (!this.isAdmin()) return;
    const clean = Math.max(0, Math.floor(Number(val) || 0));
    this.stalledThresholdMinutes.set(clean);
    localStorage.setItem('pd_stalled_threshold_min', String(clean));
  }

  updatePdfSizeMaxMb(val: number): void {
    if (!this.isAdmin()) return;
    const clean = Math.max(0, Math.floor(Number(val) || 0));
    this.pdfSizeMaxMb.set(clean);
    localStorage.setItem('pd_pdf_size_max_mb', String(clean));
    this.persistSettingsToBackend();
  }

  updatePageCountMax(val: number): void {
    if (!this.isAdmin()) return;
    const clean = Math.max(0, Math.floor(Number(val) || 0));
    this.pageCountMax.set(clean);
    localStorage.setItem('pd_page_count_max', String(clean));
    this.persistSettingsToBackend();
  }

  updateApiEndpoint(url: string): void {
    if (!this.isAdmin()) return;
    const trimmed = url.trim() || defaultApiEndpoint();
    this.apiEndpoint.set(trimmed);
    this.loadUserSettings();
    this.loadAiConfig();
    localStorage.setItem('pd_api_endpoint', trimmed);
    this.persistSettingsToBackend();
  }

  // ==========================================================================
  // 12B. MULTI-MODEL AI CONFIGURATION, KEY VERIFICATION, PROMPTS & PRESETS
  // ==========================================================================
  loadAiConfig(): void {
    if (typeof this.api.getAiConfig !== 'function') return;
    this.aiConfigLoading.set(true);
    this.api.getAiConfig(this.apiEndpoint()).subscribe({
      next: (cfg) => {
        this.aiConfig.set({
          ...cfg,
          lastVerifiedAtUtc: cfg.lastVerifiedAtUtc ? this.ensureUtcIso(cfg.lastVerifiedAtUtc) : null,
        });
        this.aiConfigLoading.set(false);
      },
      error: (err) => {
        this.aiConfigLoading.set(false);
        console.error('Failed to load AI configuration:', err);
      },
    });
  }

  saveAiConfig(payload: UpdateAiConfigRequest, verifyAfterSave = true): void {
    if (!this.isAdmin() || typeof this.api.saveAiConfig !== 'function') return;
    this.aiConfigSaving.set(true);
    this.aiStatusBanner.set(null);

    this.api.saveAiConfig(this.apiEndpoint(), payload).subscribe({
      next: (cfg) => {
        this.aiConfig.set({
          ...cfg,
          lastVerifiedAtUtc: cfg.lastVerifiedAtUtc ? this.ensureUtcIso(cfg.lastVerifiedAtUtc) : null,
        });
        this.aiConfigSaving.set(false);
        this.aiStatusBanner.set({
          kind: 'success',
          message: verifyAfterSave ? 'AI configuration saved. Verifying live connection…' : 'AI configuration saved on server.',
        });
        if (verifyAfterSave && (!cfg.requiresApiKey || cfg.hasApiKey)) {
          this.testAiConnection({ useSavedKey: true });
        }
      },
      error: (err) => {
        this.aiConfigSaving.set(false);
        this.aiStatusBanner.set({
          kind: 'error',
          message: err?.error?.error || 'Failed to save AI configuration.',
        });
      },
    });
  }

  testAiConnection(payload: TestAiConnectionRequest = { useSavedKey: true }): void {
    if (!this.isAdmin() || typeof this.api.testAiConnection !== 'function') return;
    this.aiConnectionTesting.set(true);

    this.api.testAiConnection(this.apiEndpoint(), payload).subscribe({
      next: (res) => {
        const normalized: AiConnectionTestResult = {
          ...res,
          checkedAtUtc: this.ensureUtcIso(res.checkedAtUtc),
        };
        this.aiLiveTestResult.set(normalized);
        this.aiConnectionTesting.set(false);
        this.aiStatusBanner.set({
          kind: normalized.valid ? 'success' : 'error',
          message: normalized.message,
        });
        if (payload.useSavedKey !== false) {
          this.aiConfig.update((prev) =>
            prev
              ? {
                  ...prev,
                  lastVerifiedAtUtc: normalized.checkedAtUtc,
                  lastVerifyStatus: normalized.status,
                  lastVerifyMessage: normalized.message,
                  availableModels: normalized.models.length > 0 ? normalized.models : prev.availableModels,
                }
              : prev
          );
        }
      },
      error: (err) => {
        this.aiConnectionTesting.set(false);
        this.aiStatusBanner.set({
          kind: 'error',
          message: err?.error?.error || 'Could not reach AI verification endpoint.',
        });
      },
    });
  }

  saveAiPrompt(mode: string, promptText: string, resetToDefault = false): void {
    if (!this.isAdmin() || typeof this.api.saveAiPrompt !== 'function') return;
    this.aiPromptSaving.set(true);
    this.aiStatusBanner.set(null);

    this.api.saveAiPrompt(this.apiEndpoint(), mode, { promptText, resetToDefault }).subscribe({
      next: (prompts) => {
        this.aiConfig.update((prev) => (prev ? { ...prev, prompts } : prev));
        this.aiPromptSaving.set(false);
        this.aiStatusBanner.set({
          kind: 'success',
          message: resetToDefault
            ? `Reset ${mode} prompt back to built-in default on server.`
            : `Saved custom ${mode} prompt on server.`,
        });
      },
      error: (err) => {
        this.aiPromptSaving.set(false);
        this.aiStatusBanner.set({
          kind: 'error',
          message: err?.error?.error || 'Failed to save prompt on server.',
        });
      },
    });
  }

  upsertSchemaPreset(payload: UpsertSchemaPresetRequest): void {
    if (!this.isAdmin() || typeof this.api.upsertSchemaPreset !== 'function') return;
    this.aiPresetSaving.set(true);
    this.aiStatusBanner.set(null);

    this.api.upsertSchemaPreset(this.apiEndpoint(), payload).subscribe({
      next: (cfg) => {
        this.aiConfig.set({
          ...cfg,
          lastVerifiedAtUtc: cfg.lastVerifiedAtUtc ? this.ensureUtcIso(cfg.lastVerifiedAtUtc) : null,
        });
        this.aiPresetSaving.set(false);
        this.aiStatusBanner.set({
          kind: 'success',
          message: `Saved schema preset "${payload.name}" on server and set it active.`,
        });
      },
      error: (err) => {
        this.aiPresetSaving.set(false);
        this.aiStatusBanner.set({
          kind: 'error',
          message: err?.error?.error || 'Failed to save schema preset.',
        });
      },
    });
  }

  private applyAiConfigResponse(cfg: AiConfigResponse): AiConfigResponse {
    const normalized: AiConfigResponse = {
      ...cfg,
      lastVerifiedAtUtc: cfg.lastVerifiedAtUtc ? this.ensureUtcIso(cfg.lastVerifiedAtUtc) : null,
      connections: (cfg.connections ?? []).map((conn) => ({
        ...conn,
        lastVerifiedAtUtc: conn.lastVerifiedAtUtc ? this.ensureUtcIso(conn.lastVerifiedAtUtc) : null,
      })),
    };
    this.aiConfig.set(normalized);
    return normalized;
  }

  deleteSchemaPreset(id: string): void {
    if (!this.isAdmin() || typeof this.api.deleteSchemaPreset !== 'function') return;
    this.aiPresetSaving.set(true);
    this.aiStatusBanner.set(null);

    this.api.deleteSchemaPreset(this.apiEndpoint(), id).subscribe({
      next: (cfg) => {
        this.applyAiConfigResponse(cfg);
        this.aiPresetSaving.set(false);
        this.aiStatusBanner.set({
          kind: 'info',
          message: 'Deleted custom schema preset.',
        });
      },
      error: (err) => {
        this.aiPresetSaving.set(false);
        this.aiStatusBanner.set({
          kind: 'error',
          message: err?.error?.error || 'Could not delete schema preset.',
        });
      },
    });
  }

  upsertAiConnection(payload: UpsertConnectionProfileRequest): void {
    if (!this.isAdmin() || typeof this.api.upsertAiConnection !== 'function') return;
    this.aiConfigSaving.set(true);
    this.aiStatusBanner.set(null);

    this.api.upsertAiConnection(this.apiEndpoint(), payload).subscribe({
      next: (cfg) => {
        const applied = this.applyAiConfigResponse(cfg);
        this.aiConfigSaving.set(false);
        this.aiStatusBanner.set({
          kind: 'success',
          message: `Saved connection profile "${payload.name}".`,
        });
        if (payload.activate !== false && (!applied.requiresApiKey || applied.hasApiKey)) {
          this.testAiConnection({ useSavedKey: true });
        }
      },
      error: (err) => {
        this.aiConfigSaving.set(false);
        this.aiStatusBanner.set({
          kind: 'error',
          message: err?.error?.error || 'Failed to save connection profile.',
        });
      },
    });
  }

  activateAiConnection(id: string): void {
    if (!this.isAdmin() || typeof this.api.activateAiConnection !== 'function') return;
    this.aiConfigSaving.set(true);
    this.aiStatusBanner.set(null);

    this.api.activateAiConnection(this.apiEndpoint(), id).subscribe({
      next: (cfg) => {
        this.applyAiConfigResponse(cfg);
        this.aiConfigSaving.set(false);
        const activeName = cfg.connections?.find((c) => c.isActive)?.name || cfg.modelId;
        this.aiStatusBanner.set({
          kind: 'info',
          message: `Switched active AI connection to "${activeName}".`,
        });
      },
      error: (err) => {
        this.aiConfigSaving.set(false);
        this.aiStatusBanner.set({
          kind: 'error',
          message: err?.error?.error || 'Failed to switch connection profile.',
        });
      },
    });
  }

  deleteAiConnection(id: string): void {
    if (!this.isAdmin() || typeof this.api.deleteAiConnection !== 'function') return;
    this.aiConfigSaving.set(true);
    this.aiStatusBanner.set(null);

    this.api.deleteAiConnection(this.apiEndpoint(), id).subscribe({
      next: (cfg) => {
        this.applyAiConfigResponse(cfg);
        this.aiConfigSaving.set(false);
        this.aiStatusBanner.set({
          kind: 'info',
          message: 'Removed saved connection profile.',
        });
      },
      error: (err) => {
        this.aiConfigSaving.set(false);
        this.aiStatusBanner.set({
          kind: 'error',
          message: err?.error?.error || 'Failed to delete connection profile.',
        });
      },
    });
  }

  exchangeOpenRouterOAuth(payload: OpenRouterExchangeRequest): void {
    if (!this.isAdmin() || typeof this.api.exchangeOpenRouterOAuthCode !== 'function') return;
    this.aiConfigSaving.set(true);
    this.aiStatusBanner.set({
      kind: 'info',
      message: 'Exchanging OpenRouter OAuth code for encrypted API key…',
    });

    this.api.exchangeOpenRouterOAuthCode(this.apiEndpoint(), payload).subscribe({
      next: (cfg) => {
        this.applyAiConfigResponse(cfg);
        this.aiConfigSaving.set(false);
        this.aiStatusBanner.set({
          kind: 'success',
          message: 'Linked OpenRouter via OAuth! Discovered models are ready to test.',
        });
      },
      error: (err) => {
        this.aiConfigSaving.set(false);
        this.aiStatusBanner.set({
          kind: 'error',
          message: err?.error?.error || 'OpenRouter OAuth linking failed.',
        });
      },
    });
  }

  resetAiConfiguration(): void {
    if (!this.isAdmin() || typeof this.api.resetAiConfig !== 'function') return;
    this.aiConfigSaving.set(true);
    this.aiStatusBanner.set(null);

    this.api.resetAiConfig(this.apiEndpoint()).subscribe({
      next: (cfg) => {
        this.applyAiConfigResponse(cfg);
        this.pipelinePhase.set(1);
        this.maxTokensPerUser.set(250000);
        localStorage.setItem('pd_pipeline_phase', '1');
        localStorage.setItem('pd_max_tokens_user', '250000');
        this.persistSettingsToBackend();
        this.aiConfigSaving.set(false);
        this.aiStatusBanner.set({
          kind: 'info',
          message: 'Reset active connection, prompts, limits, and active schema to defaults.',
        });
      },
      error: (err) => {
        this.aiConfigSaving.set(false);
        this.aiStatusBanner.set({
          kind: 'error',
          message: err?.error?.error || 'Failed to reset AI configuration.',
        });
      },
    });
  }

  resetLocalDevSettings(): void {
    if (!this.isAdmin()) return;
    localStorage.removeItem('pd_pipeline_phase');
    localStorage.removeItem('pd_enable_raw_drawer');
    localStorage.removeItem('pd_auto_flag_client');
    localStorage.removeItem('pd_api_endpoint');
    localStorage.removeItem('pd_max_pdfs_batch');
    localStorage.removeItem('pd_max_tokens_user');
    localStorage.removeItem('pd_stalled_threshold_min');
    localStorage.removeItem('pd_model_pricing_tier');
    this.pipelinePhase.set(1);
    this.enableRawDrawer.set(true);
    this.autoFlagClientConfirm.set(true);
    this.apiEndpoint.set(defaultApiEndpoint());
    this.loadUserSettings();
    this.maxPdfsPerBatch.set(5);
    this.maxTokensPerUser.set(250000);
    this.pdfSizeMaxMb.set(0);
    this.pageCountMax.set(0);
    this.stalledThresholdMinutes.set(5);
    this.modelPricingTier.set('sonnet-4.6');
    this.limitWarning.set(null);
    this.persistSettingsToBackend();
    this.loadHistory();
  }

  // ==========================================================================
  // 13. SYSTEM CHANGELOG, AUTO-POPUP TRACKER & ADMIN RELEASE EDITOR
  // ==========================================================================
  changelogEntries = signal<ChangelogItem[]>([]);
  gitCommits = signal<GitCommitSummary[]>([]);
  isChangelogModalOpen = signal<boolean>(false);

  editingChangelogId = signal<number | null>(null);
  changelogVersionInput = signal<string>('v1.0.1');
  changelogTitleInput = signal<string>('');
  changelogCategoryInput = signal<ChangelogCategory>('Feature');
  changelogNotesInput = signal<string>('');

  latestChangelogId = computed(() =>
    this.changelogEntries().length > 0 ? Math.max(...this.changelogEntries().map((c) => c.id)) : 0
  );

  private changelogSeenKey = computed(() => `pd_seen_changelog_${this.selectedUserId() || 'guest'}`);
  private lastSeenChangelogId = linkedSignal(
    () => Number(localStorage.getItem(this.changelogSeenKey())) || 0
  );

  hasUnreadChangelog = computed(() => this.latestChangelogId() > this.lastSeenChangelogId());

  loadChangelog(): void {
    this.api.getChangelog(this.apiEndpoint()).subscribe({
      next: (items) => {
        const list = (Array.isArray(items) ? items : []).map((c) => ({
          ...c,
          createdAtUtc: this.ensureUtcIso(c.createdAtUtc),
        }));
        this.changelogEntries.set(list);

        if (this.hasUnreadChangelog()) {
          this.isChangelogModalOpen.set(true);
        }
      },
      error: (err) => console.error('Failed to load changelog from MySQL:', err),
    });
  }

  openChangelogModal(): void {
    this.isChangelogModalOpen.set(true);
  }

  closeChangelogModal(): void {
    this.isChangelogModalOpen.set(false);
    this.markChangelogSeen();
  }

  private markChangelogSeen(): void {
    const latestId = this.latestChangelogId();
    if (latestId === 0) return;

    const seenKey = this.changelogSeenKey();
    const seenId = Math.max(latestId, Number(localStorage.getItem(seenKey)) || 0);
    localStorage.setItem(seenKey, String(seenId));
    this.lastSeenChangelogId.set(seenId);
  }

  loadGitCommitsForDraft(): void {
    if (!this.isAdmin()) return;
    this.api.getRecentGitCommits(this.apiEndpoint()).subscribe({
      next: (commits) => this.gitCommits.set(Array.isArray(commits) ? commits : []),
      error: () => this.gitCommits.set([]),
    });
  }

  appendGitCommitToDraft(commit: GitCommitSummary): void {
    const bullet = `- ${commit.subject} (${commit.hash})`;
    const current = this.changelogNotesInput().trim();
    this.changelogNotesInput.set(current ? `${current}\n${bullet}` : bullet);
    if (!this.changelogTitleInput().trim()) {
      this.changelogTitleInput.set(commit.subject);
    }
  }

  startEditChangelog(entry: ChangelogItem): void {
    this.editingChangelogId.set(entry.id);
    this.changelogVersionInput.set(entry.versionTag);
    this.changelogTitleInput.set(entry.title);
    this.changelogCategoryInput.set(entry.category);
    this.changelogNotesInput.set(entry.summaryNotes);
  }

  resetChangelogForm(): void {
    this.editingChangelogId.set(null);
    this.changelogVersionInput.set('v1.0.1');
    this.changelogTitleInput.set('');
    this.changelogCategoryInput.set('Feature');
    this.changelogNotesInput.set('');
  }

  saveChangelogEntry(): void {
    if (!this.isAdmin()) return;
    const title = this.changelogTitleInput().trim();
    const notes = this.changelogNotesInput().trim();
    if (!title || !notes) return;

    const payload = {
      versionTag: this.changelogVersionInput().trim() || 'v1.0.1',
      title,
      category: this.changelogCategoryInput(),
      summaryNotes: notes,
      createdBy: this.currentUser()?.name || 'Admin',
    };

    const editId = this.editingChangelogId();
    if (editId !== null) {
      this.api.updateChangelog(this.apiEndpoint(), editId, payload).subscribe({
        next: () => {
          this.resetChangelogForm();
          this.loadChangelog();
        },
        error: (err) => console.error('Failed to update changelog entry:', err),
      });
    } else {
      this.api.createChangelog(this.apiEndpoint(), payload).subscribe({
        next: () => {
          this.resetChangelogForm();
          this.loadChangelog();
        },
        error: (err) => console.error('Failed to publish changelog entry:', err),
      });
    }
  }

  deleteChangelogEntry(id: number): void {
    if (!this.isAdmin()) return;
    this.api.deleteChangelog(this.apiEndpoint(), id).subscribe({
      next: () => {
        if (this.editingChangelogId() === id) this.resetChangelogForm();
        this.loadChangelog();
      },
      error: (err) => console.error('Failed to delete changelog entry:', err),
    });
  }
}
