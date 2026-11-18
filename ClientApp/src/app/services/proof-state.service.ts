/**
 * ============================================================================
 * FILE: src/app/services/proof-state.service.ts
 * PURPOSE: Centralized Reactive Signal Store, Role Guard, Queue Engine & Cache
 * ============================================================================
 *
 * WHAT THIS SCRIPT DOES:
 *   Holds all reactive application state using Angular Signals:
 *     1. User Registry & Zero-Login Role Permissions (Admin lockout protected)
 *     2. Sequential Upload Queue + Backend Queue Merging (GET /api/queue)
 *     3. Queue User Filter (handles removed/legacy users) + Admin Job Reassignment
 *     4. Admin Guardrails: Max PDFs per Batch & Per-User Token Usage Limiter
 *     5. Live Multi-Stage Loading Stepper & In-Memory Session Cache
 *     6. SignalR-Ready Remote Patch Receivers (applyRemoteItemPatch)
 * ============================================================================
 */

import { Injectable, computed, inject, signal } from '@angular/core';
import { ProofApiService } from './proof-api.service';
import {
  AppUser,
  DashboardRange,
  DashboardTab,
  IssueFilter,
  ProofFormat,
  ProofMode,
  ProofSummary,
  QueueJobItem,
  QueueJobStatus,
  RemoteItemPatchEvent,
  ReviewItem,
  UserRole,
} from '../models/api-contracts';

@Injectable({ providedIn: 'root' })
export class ProofStateService {
  private api = inject(ProofApiService);

  // ==========================================================================
  // 1. NAVIGATION & VIEW STATE
  // ==========================================================================
  activeView = signal<'workspace' | 'queue' | 'dashboard'>('workspace');
  dashboardTab = signal<DashboardTab>('analytics');
  selectedMode = signal<ProofMode>('standard');
  activeFilter = signal<IssueFilter>('all');

  // ==========================================================================
  // 2. USER REGISTRY & ROLE-BASED ACCESS SIGNALS
  // ==========================================================================
  users = signal<AppUser[]>([]);
  selectedUserId = signal<string>(localStorage.getItem('pd_active_user_id') || '');
  newUserName = signal<string>('');
  newUserRole = signal<UserRole>('Admin');

  activeUsers = computed(() => this.users().filter((u) => u.active));

  /** Strictly matches selectedUserId (no silent impersonation of activeUsers()[0]). */
  currentUser = computed(() => {
    const id = this.selectedUserId();
    if (!id) return null;
    return this.activeUsers().find((u) => u.id === id) ?? null;
  });

  /** Stays 'Admin' when 0 users or 0 active Admins exist so setup is never locked out. */
  effectiveRole = computed<UserRole>(() => {
    const activeAdmins = this.activeUsers().filter((u) => u.role === 'Admin');
    if (this.users().length === 0 || activeAdmins.length === 0) return 'Admin';
    return this.currentUser()?.role ?? 'Viewer';
  });

  isAdmin = computed(() => this.effectiveRole() === 'Admin');
  canRunProofs = computed(() => ['Admin', 'Proofreader'].includes(this.effectiveRole()));
  canEditCheckboxes = computed(() =>
    ['Admin', 'Proofreader', 'Designer'].includes(this.effectiveRole())
  );
  canDeleteProofs = computed(() => ['Admin', 'Proofreader'].includes(this.effectiveRole()));

  // ==========================================================================
  // 3. UPLOAD QUEUE, GUARDRAIL WARNINGS, LIVE STEPPER & CACHE
  // ==========================================================================
  selectedFiles = signal<File[]>([]);
  isDragging = signal<boolean>(false);
  isLoading = signal<boolean>(false);
  loadingStageIndex = signal<number>(0);
  statusMessage = signal<string>('Ready');
  limitWarning = signal<string | null>(null);

  queueJobs = signal<QueueJobItem[]>([]);
  queueFilterStatus = signal<'all' | 'active' | 'completed' | 'failed'>('all');
  queueFilterUser = signal<string>('all');

  // Admin Job Settings Modal State
  editingQueueJob = signal<QueueJobItem | null>(null);
  reassignTargetUserId = signal<string>('');

  private localProofCache = new Map<
    string,
    { result: ProofFormat; createdAtUtc: string; raw: string }
  >();
  private statusTimer: ReturnType<typeof setInterval> | null = null;

  // ==========================================================================
  // 4. ACTIVE PROOF & TEAM LIBRARY STATE
  // ==========================================================================
  activeProofId = signal<string | null>(null);
  activeProofTimestamp = signal<string>('');
  proofResult = signal<ProofFormat | null>(null);
  rawJsonDump = signal<string | null>(null);
  showRawOutput = signal<boolean>(false);

  searchQuery = signal<string>('');
  proofHistory = signal<ProofSummary[]>([]);

  // ==========================================================================
  // 5. DASHBOARD DATE FILTERS & DEVELOPER SETTINGS / LIMITERS
  // ==========================================================================
  dashboardRange = signal<DashboardRange>('30d');
  dateFrom = signal<string>('');
  dateTo = signal<string>('');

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
    localStorage.getItem('pd_api_endpoint') || 'http://localhost:5102'
  );

  // Admin Overload Guardrails (persisted in localStorage)
  maxPdfsPerBatch = signal<number>(
    Number(localStorage.getItem('pd_max_pdfs_batch')) || 5
  );
  maxTokensPerUser = signal<number>(
    localStorage.getItem('pd_max_tokens_user') !== null
      ? Number(localStorage.getItem('pd_max_tokens_user'))
      : 250000
  );

  // ==========================================================================
  // 6. COMPUTED SELECTORS (QUEUE, USER OPTIONS, TOKEN CAPS, KPIs)
  // ==========================================================================
  activeQueueCount = computed(
    () =>
      this.queueJobs().filter((j) =>
        ['queued', 'splitting', 'analyzing'].includes(j.status)
      ).length
  );

  /** Builds user filter options combining active/registered users + deleted legacy owners. */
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

  /** Checks whether a username still exists as an active account in the registry. */
  isRemovedOrInactiveUser(userName: string): boolean {
    if (!userName || userName === 'Team' || userName === 'Unassigned') return false;
    const match = this.users().find((u) => u.name === userName);
    return !match || !match.active;
  }

  /** Tracks current user's total consumed tokens against maxTokensPerUser(). */
  currentUserTokensUsed = computed(() => {
    const u = this.currentUser();
    if (!u) return 0;
    const fromUser = u.inputTokens + u.outputTokens;
    const fromHistory = this.proofHistory()
      .filter((p) => p.createdByUser === u.name)
      .reduce((sum, p) => sum + (p.inputTokens ?? 0) + (p.outputTokens ?? 0), 0);
    return Math.max(fromUser, fromHistory);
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
      if (userFilter !== 'all' && job.submittedBy !== userFilter) return false;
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

  filteredHistory = computed(() => {
    const q = this.searchQuery().trim().toLowerCase();
    const list = this.proofHistory();
    if (!q) return list;
    return list.filter(
      (p) =>
        p.jobNumber?.toLowerCase().includes(q) ||
        p.clientName?.toLowerCase().includes(q) ||
        p.projectName?.toLowerCase().includes(q) ||
        p.createdByUser?.toLowerCase().includes(q)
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

  dashboardFilteredProofs = computed(() => {
    const list = this.proofHistory();
    const range = this.dashboardRange();
    if (range === 'all') return list;

    const from = this.dateFrom() ? new Date(`${this.dateFrom()}T00:00:00`) : null;
    const to = this.dateTo() ? new Date(`${this.dateTo()}T23:59:59`) : null;

    return list.filter((item) => {
      const created = new Date(item.createdAtUtc);
      if (from && created < from) return false;
      if (to && created > to) return false;
      return true;
    });
  });

  dashboardStats = computed(() => {
    const list = this.dashboardFilteredProofs();
    const totalProofs = list.length;
    const peopleCount = this.users().length;
    const totalIssues = list.reduce((sum, p) => sum + (p.totalCount ?? 0), 0);
    const totalFixed = list.reduce((sum, p) => sum + (p.fixedCount ?? 0), 0);
    const hallucinatedCount = list.reduce((sum, p) => sum + (p.hallucinatedCount ?? 0), 0);
    const historyTokens = list.reduce(
      (sum, p) => sum + (p.inputTokens ?? 0) + (p.outputTokens ?? 0),
      0
    );
    const userTokens = this.users().reduce(
      (sum, u) => sum + u.inputTokens + u.outputTokens,
      0
    );
    const totalTokens = Math.max(historyTokens, userTokens);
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
    };
  });

  personLeaderboard = computed(() => {
    const list = this.dashboardFilteredProofs();
    const registeredUsers = this.users();

    const historyByPerson = new Map<
      string,
      { proofs: number; issues: number; fixed: number; tokens: number; lastUpload: string }
    >();

    for (const item of list) {
      const person = item.createdByUser || 'Unassigned';
      const itemTokens = (item.inputTokens ?? 0) + (item.outputTokens ?? 0);
      const prev = historyByPerson.get(person);
      if (!prev) {
        historyByPerson.set(person, {
          proofs: 1,
          issues: item.totalCount ?? 0,
          fixed: item.fixedCount ?? 0,
          tokens: itemTokens,
          lastUpload: item.createdAtUtc,
        });
      } else {
        prev.proofs += 1;
        prev.issues += item.totalCount ?? 0;
        prev.fixed += item.fixedCount ?? 0;
        prev.tokens += itemTokens;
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
        tokens: number;
        lastUpload: string;
      }
    >();

    for (const u of registeredUsers) {
      const hist = historyByPerson.get(u.name);
      const localTokens = u.inputTokens + u.outputTokens;
      grouped.set(u.name, {
        person: u.name,
        role: u.role,
        proofs: Math.max(hist?.proofs ?? 0, u.proofsRun),
        issues: hist?.issues ?? 0,
        fixed: Math.max(hist?.fixed ?? 0, u.itemsChecked),
        tokens: Math.max(hist?.tokens ?? 0, localTokens),
        lastUpload:
          hist && new Date(hist.lastUpload) > new Date(u.lastActiveUtc || u.createdAtUtc)
            ? hist.lastUpload
            : u.lastActiveUtc || u.createdAtUtc,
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
          tokens: hist.tokens,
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
  // 7. INITIALIZATION & CLEANUP
  // ==========================================================================
  init(): void {
    this.hydrateStoredUsers();
    this.setDashboardRange('30d');
    this.loadHistory();
    this.fetchBackendQueue();
  }

  destroy(): void {
    this.stopLoadingStages();
  }

  // ==========================================================================
  // 8. USER MANAGEMENT & ADMIN JOB OWNERSHIP REASSIGNMENT
  // ==========================================================================
  private hydrateStoredUsers(): void {
    try {
      const raw = localStorage.getItem('pd_users');
      const parsed: AppUser[] = raw ? JSON.parse(raw) : [];
      if (parsed.length > 0 && !parsed.some((u) => u.active && u.role === 'Admin')) {
        parsed[0] = { ...parsed[0], active: true, role: 'Admin' };
        localStorage.setItem('pd_users', JSON.stringify(parsed));
      }
      this.users.set(parsed);

      if (!this.selectedUserId() && parsed.some((u) => u.active)) {
        const firstActive = parsed.find((u) => u.active)!;
        this.selectedUserId.set(firstActive.id);
        localStorage.setItem('pd_active_user_id', firstActive.id);
      }
    } catch {
      this.users.set([]);
    }

    this.api.getUsers(this.apiEndpoint()).subscribe({
      next: (serverUsers) => {
        if (Array.isArray(serverUsers) && serverUsers.length > 0) {
          this.users.set(serverUsers);
          localStorage.setItem('pd_users', JSON.stringify(serverUsers));
        }
      },
      error: () => {},
    });
  }

  private saveUsers(next: AppUser[]): void {
    this.users.set(next);
    localStorage.setItem('pd_users', JSON.stringify(next));
    this.api.syncUsers(this.apiEndpoint(), next).subscribe({
      error: () => {},
    });
  }

  selectUser(userId: string): void {
    this.selectedUserId.set(userId);
    this.limitWarning.set(null);
    localStorage.setItem('pd_active_user_id', userId);
    this.touchUserActivity(userId, {});

    if (!this.isAdmin() && this.activeView() === 'dashboard') {
      this.activeView.set('workspace');
    }
  }

  addUser(): void {
    if (!this.isAdmin()) return;
    const name = this.newUserName().trim();
    if (!name) return;

    const isFirstUser = this.users().length === 0;
    const assignedRole: UserRole = isFirstUser ? 'Admin' : this.newUserRole();

    const newUser: AppUser = {
      id: `usr-${Date.now()}`,
      name,
      role: assignedRole,
      active: true,
      createdAtUtc: new Date().toISOString(),
      proofsRun: 0,
      inputTokens: 0,
      outputTokens: 0,
      itemsChecked: 0,
    };

    const updated = [...this.users(), newUser];
    this.saveUsers(updated);
    this.newUserName.set('');
    this.newUserRole.set('Proofreader');

    if (!this.currentUser()) {
      this.selectUser(newUser.id);
    }
  }

  toggleUserAccess(userId: string): void {
    if (!this.isAdmin()) return;
    const updated = this.users().map((u) =>
      u.id === userId ? { ...u, active: !u.active } : u
    );
    this.saveUsers(updated);

    if (this.selectedUserId() === userId) {
      const nextActive = updated.find((u) => u.active);
      this.selectUser(nextActive ? nextActive.id : '');
    }
  }

  updateUserRole(userId: string, role: UserRole): void {
    if (!this.isAdmin()) return;
    const updated = this.users().map((u) =>
      u.id === userId ? { ...u, role } : u
    );
    this.saveUsers(updated);

    if (!this.isAdmin() && this.activeView() === 'dashboard') {
      this.activeView.set('workspace');
    }
  }

  deleteUser(userId: string): void {
    if (!this.isAdmin()) return;
    const updated = this.users().filter((u) => u.id !== userId);
    this.saveUsers(updated);
    if (this.selectedUserId() === userId) {
      const nextActive = updated.find((u) => u.active);
      this.selectUser(nextActive ? nextActive.id : '');
    }
  }

  /** Opens the Admin Job Settings pop-up for a specific queue/history job. */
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

  /** Saves the Admin's owner reassignment across queueJobs, proofHistory & backend. */
  confirmJobOwnerReassignment(): void {
    if (!this.isAdmin()) return;
    const job = this.editingQueueJob();
    const targetUser = this.activeUsers().find((u) => u.id === this.reassignTargetUserId());
    if (!job || !targetUser) return;

    this.queueJobs.update((list) =>
      list.map((j) =>
        j.id === job.id || (job.proofId && j.proofId === job.proofId)
          ? { ...j, submittedBy: targetUser.name }
          : j
      )
    );

    if (job.proofId) {
      this.proofHistory.update((list) =>
        list.map((p) =>
          p.id === job.proofId ? { ...p, createdByUser: targetUser.name } : p
        )
      );

      if (!job.proofId.startsWith('mock-') && !job.proofId.startsWith('local-')) {
        this.api
          .reassignProofOwner(this.apiEndpoint(), job.proofId, {
            proofId: job.proofId,
            jobId: job.id,
            newOwnerUserId: targetUser.id,
            newOwnerName: targetUser.name,
            reassignedByAdmin: this.currentUser()?.name || 'Admin',
          })
          .subscribe({
            error: () => {
              /* Persisted locally until PATCH /api/proofs/{id}/owner is wired */
            },
          });
      }
    }

    // If user filter was pointing to the old removed user and has no more jobs, reset filter to 'all'
    const currentFilter = this.queueFilterUser();
    if (
      currentFilter !== 'all' &&
      !this.queueJobs().some((j) => j.submittedBy === currentFilter)
    ) {
      this.queueFilterUser.set('all');
    }

    this.closeJobSettingsModal();
  }

  private touchUserActivity(
    userId: string,
    delta: { proofsRun?: number; inputTokens?: number; outputTokens?: number; itemsChecked?: number }
  ): void {
    if (!userId) return;
    const now = new Date().toISOString();
    const updated = this.users().map((u) =>
      u.id === userId
        ? {
            ...u,
            lastActiveUtc: now,
            proofsRun: u.proofsRun + (delta.proofsRun ?? 0),
            inputTokens: u.inputTokens + (delta.inputTokens ?? 0),
            outputTokens: u.outputTokens + (delta.outputTokens ?? 0),
            itemsChecked: Math.max(0, u.itemsChecked + (delta.itemsChecked ?? 0)),
          }
        : u
    );
    this.saveUsers(updated);
  }

  // ==========================================================================
  // 9. NAVIGATION & FILTER ACTIONS
  // ==========================================================================
  setView(view: 'workspace' | 'queue' | 'dashboard'): void {
    if (view === 'dashboard' && !this.isAdmin()) {
      this.activeView.set('workspace');
      return;
    }
    this.activeView.set(view);
    if (view === 'queue') {
      this.fetchBackendQueue();
    }
  }

  setMode(mode: ProofMode): void {
    this.selectedMode.set(mode);
  }

  toggleFilter(filter: IssueFilter): void {
    this.activeFilter.set(this.activeFilter() === filter ? 'all' : filter);
  }

  matchesRowFilter(item: ReviewItem): boolean {
    const f = this.activeFilter();
    if (f === 'confirm') return item.confirm || item.check3;
    if (f === 'done') return item.check1;
    if (f === 'hallucinated') return item.check2;
    return true;
  }

  toLocalDateString(date: Date): string {
    return date.toLocaleDateString('en-CA');
  }

  setDashboardRange(range: DashboardRange): void {
    this.dashboardRange.set(range);
    const now = new Date();
    const toStr = this.toLocalDateString(now);
    const start = new Date(now);

    if (range === 'week') {
      start.setDate(now.getDate() - now.getDay());
    } else if (range === '7d') {
      start.setDate(now.getDate() - 7);
    } else if (range === 'month') {
      start.setDate(1);
    } else if (range === '30d') {
      start.setDate(now.getDate() - 30);
    } else {
      this.dateFrom.set('');
      this.dateTo.set('');
      return;
    }

    this.dateFrom.set(this.toLocalDateString(start));
    this.dateTo.set(toStr);
  }

  // ==========================================================================
  // 10. LIVE LOADING STEPPER & SEQUENTIAL / BACKEND QUEUE ENGINE (WITH LIMITS)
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

  private startLoadingStages(isPhase2: boolean, jobId?: string): void {
    const stages: { label: string; status: QueueJobStatus; pct: number }[] = isPhase2
      ? [
          { label: 'Uploading PDF & extracting layout via PdfPig...', status: 'splitting', pct: 22 },
          { label: 'Rendering high-DPI page spreads...', status: 'splitting', pct: 45 },
          { label: 'Sending compact payload to Claude...', status: 'analyzing', pct: 68 },
          { label: 'Validating accents, pricing & consistency...', status: 'analyzing', pct: 86 },
          { label: 'Finalizing numbered corrections sheet...', status: 'analyzing', pct: 95 },
        ]
      : [
          { label: 'Uploading proof PDF to server...', status: 'splitting', pct: 20 },
          { label: 'Splitting spreads into left & right pages...', status: 'splitting', pct: 42 },
          { label: 'Claude is reading dishes, wines & accents...', status: 'analyzing', pct: 68 },
          { label: 'Cross-checking section consistency & prices...', status: 'analyzing', pct: 85 },
          { label: 'Finalizing corrections sheet...', status: 'analyzing', pct: 95 },
        ];

    let idx = 0;
    this.loadingStageIndex.set(0);
    this.statusMessage.set(stages[0].label);
    if (jobId) {
      this.updateQueueJob(jobId, {
        status: stages[0].status,
        stageLabel: stages[0].label,
        progressPct: stages[0].pct,
      });
    }

    this.stopLoadingStages();
    this.statusTimer = setInterval(() => {
      idx = Math.min(idx + 1, stages.length - 1);
      this.loadingStageIndex.set(idx);
      this.statusMessage.set(stages[idx].label);
      if (jobId) {
        this.updateQueueJob(jobId, {
          status: stages[idx].status,
          stageLabel: stages[idx].label,
          progressPct: stages[idx].pct,
        });
      }
    }, 3000);
  }

  private stopLoadingStages(): void {
    if (this.statusTimer) {
      clearInterval(this.statusTimer);
      this.statusTimer = null;
    }
  }

  private updateQueueJob(jobId: string, patch: Partial<QueueJobItem>): void {
    this.queueJobs.update((list) =>
      list.map((item) => (item.id === jobId ? { ...item, ...patch } : item))
    );
  }

  fetchBackendQueue(): void {
    this.api.getQueue(this.apiEndpoint()).subscribe({
      next: (serverItems) => {
        if (!Array.isArray(serverItems)) return;
        const localOnly = this.queueJobs().filter((j) => j.id.startsWith('local-q-'));
        this.queueJobs.set([...serverItems, ...localOnly]);
      },
      error: () => {},
    });
  }

  enqueueSelectedFiles(): void {
    const files = this.selectedFiles();
    if (files.length === 0 || !this.canRunProofs()) return;

    this.limitWarning.set(null);

    // Enforce Admin Overload Guardrails (Non-Admin users)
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
          `Token limit reached (${this.currentUserTokensUsed().toLocaleString()} / ${tokenCap.toLocaleString()} tokens). Ask an Admin to raise the limit in Dev Settings.`
        );
        return;
      }
    }

    const activeUser = this.currentUser();
    const now = new Date().toISOString();

    const newJobs: QueueJobItem[] = files.map((file, idx) => ({
      id: `local-q-${Date.now()}-${idx}`,
      fileName: file.name,
      fileSizeMb: (file.size / 1024 / 1024).toFixed(2),
      mode: this.selectedMode(),
      status: 'queued',
      stageLabel: 'Waiting in queue...',
      progressPct: 8,
      submittedBy: activeUser?.name || 'Team',
      createdAtUtc: now,
      file,
    }));

    this.queueJobs.update((existing) => [...newJobs, ...existing]);
    this.selectedFiles.set([]);

    if (newJobs.length > 1) {
      this.activeView.set('queue');
    }

    if (!this.isLoading()) {
      this.processNextQueuedJob();
    }
  }

  retryQueueJob(jobId: string): void {
    const job = this.queueJobs().find((j) => j.id === jobId);
    if (!job || !job.file) return;

    this.updateQueueJob(jobId, {
      status: 'queued',
      stageLabel: 'Re-queued for processing...',
      progressPct: 8,
      errorMessage: undefined,
    });

    if (!this.isLoading()) {
      this.processNextQueuedJob();
    }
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

  private processNextQueuedJob(): void {
    const nextJob = [...this.queueJobs()]
      .reverse()
      .find((j) => j.status === 'queued' && j.file);
    if (!nextJob || !nextJob.file) {
      this.isLoading.set(false);
      this.stopLoadingStages();
      return;
    }

    const activeUser = this.currentUser();
    this.isLoading.set(true);
    this.activeFilter.set('all');
    this.startLoadingStages(this.pipelinePhase() === 2, nextJob.id);

    this.api
      .submitProof(this.apiEndpoint(), {
        file: nextJob.file,
        mode: nextJob.mode,
        phase: this.pipelinePhase(),
        user: activeUser,
      })
      .subscribe({
        next: (res) => {
          this.stopLoadingStages();
          const normalized = this.normalizeProofResult(res.result);
          const proofId = res.id || `local-${Date.now()}`;
          const createdAtUtc = new Date().toISOString();
          const rawDump = JSON.stringify(res, null, 2);

          this.updateQueueJob(nextJob.id, {
            status: 'completed',
            stageLabel: 'Proof complete',
            progressPct: 100,
            proofId,
            jobNumber: normalized.job,
            clientName: normalized.client,
            projectName: normalized.project,
          });

          this.activeProofId.set(proofId);
          this.activeProofTimestamp.set(createdAtUtc);
          this.proofResult.set(normalized);
          this.rawJsonDump.set(rawDump);

          this.localProofCache.set(proofId, {
            result: normalized,
            createdAtUtc,
            raw: rawDump,
          });

          const newSummary: ProofSummary = {
            id: proofId,
            jobNumber: normalized.job || 'N/A',
            clientName: normalized.client || 'Unknown Client',
            projectName: normalized.project || nextJob.fileName,
            proofNumber: normalized.proof || '1',
            createdAtUtc,
            createdByUser: activeUser?.name || 'Team',
            timeElapsedMs: res.timeElapsedMs ?? 0,
            status: 'In Progress',
            fixedCount: 0,
            hallucinatedCount: 0,
            totalCount: normalized.mustFix.length + normalized.consistency.length,
            inputTokens: res.inputTokens ?? 14000,
            outputTokens: res.outputTokens ?? 3500,
          };

          this.proofHistory.update((list) => [
            newSummary,
            ...list.filter((p) => p.id !== newSummary.id),
          ]);

          if (activeUser) {
            this.touchUserActivity(activeUser.id, {
              proofsRun: 1,
              inputTokens: res.inputTokens ?? 14000,
              outputTokens: res.outputTokens ?? 3500,
            });
          }

          this.loadHistory();
          this.processNextQueuedJob();
        },
        error: (err) => {
          console.error('Proof run failed:', err);
          this.stopLoadingStages();
          this.updateQueueJob(nextJob.id, {
            status: 'failed',
            stageLabel: 'Failed — check backend logs',
            progressPct: 100,
            errorMessage: err?.error?.detail || err?.message || 'Backend error',
          });
          this.statusMessage.set('Error processing proof. Check backend logs.');
          this.processNextQueuedJob();
        },
      });
  }

  // ==========================================================================
  // 11. PROOF HISTORY, ITEM CHECKBOXES & SIGNALR REAL-TIME RECEIVER
  // ==========================================================================
  loadHistory(): void {
    this.api.getProofs(this.apiEndpoint()).subscribe({
      next: (rows) => {
        if (rows && rows.length > 0) {
          const serverIds = new Set(rows.map((r) => r.id));
          const localUnsaved = this.proofHistory().filter((p) => !serverIds.has(p.id));
          this.proofHistory.set([...localUnsaved, ...rows]);
          this.syncHistoryIntoQueueLibrary(rows);
        } else if (this.proofHistory().length === 0) {
          this.seedMockHistory();
        }
      },
      error: () => {
        if (this.proofHistory().length === 0) {
          this.seedMockHistory();
        }
      },
    });
  }

  private syncHistoryIntoQueueLibrary(rows: ProofSummary[]): void {
    const existingProofIds = new Set(
      this.queueJobs()
        .map((j) => j.proofId)
        .filter((id): id is string => Boolean(id))
    );

    const historicalItems: QueueJobItem[] = rows
      .filter((r) => !existingProofIds.has(r.id))
      .map((r) => ({
        id: `hist-${r.id}`,
        fileName: `${r.projectName || 'Menu Proof'} (Job #${r.jobNumber})`,
        fileSizeMb: '—',
        mode: 'standard',
        status: 'completed',
        stageLabel:
          r.status === 'Done'
            ? 'All fixes done'
            : `${r.fixedCount ?? 0}/${r.totalCount ?? 0} fixed`,
        progressPct: 100,
        submittedBy: r.createdByUser || 'Team',
        createdAtUtc: r.createdAtUtc,
        proofId: r.id,
        jobNumber: r.jobNumber,
        clientName: r.clientName,
        projectName: r.projectName,
      }));

    if (historicalItems.length > 0) {
      this.queueJobs.update((curr) => [...curr, ...historicalItems]);
    }
  }

  private seedMockHistory(): void {
    const sample: ProofSummary[] = [
      {
        id: 'mock-1',
        jobNumber: '419193',
        clientName: 'Omni Scottsdale Resort',
        projectName: '2023 Brand Standard In-Room',
        createdAtUtc: new Date().toISOString(),
        createdByUser: this.currentUser()?.name || 'Unassigned',
        timeElapsedMs: 4200,
        status: 'In Progress',
        fixedCount: 0,
        hallucinatedCount: 0,
        totalCount: 3,
        inputTokens: 14200,
        outputTokens: 3850,
      },
    ];
    this.proofHistory.set(sample);
    this.syncHistoryIntoQueueLibrary(sample);
  }

  selectHistoryItem(item: ProofSummary): void {
    this.activeFilter.set('all');

    const cached = this.localProofCache.get(item.id);
    if (cached) {
      this.activeProofId.set(item.id);
      this.activeProofTimestamp.set(cached.createdAtUtc);
      this.proofResult.set(cached.result);
      this.rawJsonDump.set(cached.raw);
      return;
    }

    if (item.id.startsWith('mock-')) {
      this.activeProofId.set(item.id);
      this.activeProofTimestamp.set(item.createdAtUtc);
      const mockData: ProofFormat = {
        job: item.jobNumber,
        client: item.clientName,
        project: item.projectName,
        proof: '1',
        mustFix: [
          {
            where: 'p2 right – Dessert – Maple Crème Brûlée',
            problem: 'MAPLE CREME BRULEE _ gf 14',
            correction: 'MAPLE CRÈME BRÛLÉE _ gf 14',
            why: 'Missing grave and circumflex accents on Crème Brûlée.',
            confirm: false,
            check1: false,
            check2: false,
            check3: false,
          },
          {
            where: 'p2 right – Dessert – All the Chocolate',
            problem: 'ALL THE CHOCOLATE _ 16',
            correction: 'ALL THE CHOCOLATE _ gf 16',
            why: 'Confirm with client whether gluten-free tag applies here.',
            confirm: true,
            check1: false,
            check2: false,
            check3: this.autoFlagClientConfirm(),
          },
        ],
        consistency: [
          {
            where: 'p2 left – Soups & Salads – Butternut Sage Squash Soup',
            problem: 'spiced pecans, roast avocado y cantaloupe crema, chive',
            correction: 'spiced pecans, roasted avocado & cantaloupe crema, chive',
            why: 'Other descriptions in this section use "&" and past-participle "roasted".',
            confirm: false,
            check1: false,
            check2: false,
            check3: false,
          },
        ],
        clientReview: [
          'p2 left – Starters: Verify "lab-ground beef" is an intended supplier/brand term.',
          'p3 – Footer legend: Legend defines "vg" (vegan) but no items on the menu use the vg marker.',
        ],
        coverPage: ['Client name "Omni Scottsdale Resort & Spa at Montelucia" verified.'],
        checked:
          'Verified Espolòn, Château Ste. Michelle, crudité, and rémoulade spellings as accurate.',
      };

      const rawMock = JSON.stringify(mockData, null, 2);
      this.localProofCache.set(item.id, {
        result: mockData,
        createdAtUtc: item.createdAtUtc,
        raw: rawMock,
      });
      this.proofResult.set(mockData);
      this.rawJsonDump.set(rawMock);
      return;
    }

    this.isLoading.set(true);
    this.loadingStageIndex.set(0);
    this.statusMessage.set(`Loading Job #${item.jobNumber}...`);

    this.api.getProofById(this.apiEndpoint(), item.id).subscribe({
      next: (data) => {
        const ts = data.createdAtUtc || item.createdAtUtc;
        this.activeProofId.set(data.id);
        this.activeProofTimestamp.set(ts);
        const normalized = this.normalizeProofResult(data.result);
        const raw = JSON.stringify(data.result, null, 2);
        this.localProofCache.set(data.id, { result: normalized, createdAtUtc: ts, raw });
        this.proofResult.set(normalized);
        this.rawJsonDump.set(raw);
        this.isLoading.set(false);
      },
      error: (err) => {
        console.error('Error loading saved proof:', err);
        this.isLoading.set(false);
      },
    });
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
    if (!current) return;

    const updatedList = [...current[section]];
    const nextVal = !updatedList[index][box];
    const target: ReviewItem = {
      ...updatedList[index],
      [box]: nextVal,
      confirm: box === 'check3' ? nextVal : updatedList[index].confirm,
    };
    updatedList[index] = target;

    const updatedResult: ProofFormat = { ...current, [section]: updatedList };
    this.proofResult.set(updatedResult);

    const activeUser = this.currentUser();
    if (activeUser && box === 'check1') {
      this.touchUserActivity(activeUser.id, { itemsChecked: nextVal ? 1 : -1 });
    }

    const proofId = this.activeProofId();
    if (proofId) {
      this.syncCachedAndSummaryCounts(proofId, updatedResult);

      if (!proofId.startsWith('mock-') && !proofId.startsWith('local-')) {
        this.api
          .patchProofItem(this.apiEndpoint(), proofId, {
            section,
            index,
            itemId: target.id,
            check1: target.check1,
            check2: target.check2,
            check3: target.check3,
            updatedByUser: activeUser?.name,
            updatedByRole: activeUser?.role,
          })
          .subscribe({
            error: () => {},
          });
      }
    }
  }

  /** SignalR Hook: Call this when another workstation broadcasts an ItemUpdated event. */
  applyRemoteItemPatch(event: RemoteItemPatchEvent): void {
    if (this.activeProofId() !== event.proofId) return;
    const current = this.proofResult();
    if (!current) return;

    const updatedList = current[event.section].map((item, idx) => {
      const matchById = event.itemId !== undefined && item.id === event.itemId;
      const matchByIndex = event.itemId === undefined && idx === event.index;
      return matchById || matchByIndex
        ? { ...item, check1: event.check1, check2: event.check2, check3: event.check3 }
        : item;
    });

    const updatedResult: ProofFormat = { ...current, [event.section]: updatedList };
    this.proofResult.set(updatedResult);
    this.syncCachedAndSummaryCounts(event.proofId, updatedResult);
  }

  private syncCachedAndSummaryCounts(proofId: string, updatedResult: ProofFormat): void {
    const existingCache = this.localProofCache.get(proofId);
    if (existingCache) {
      this.localProofCache.set(proofId, { ...existingCache, result: updatedResult });
    }

    const total = updatedResult.mustFix.length + updatedResult.consistency.length;
    const fixed =
      updatedResult.mustFix.filter((i) => i.check1).length +
      updatedResult.consistency.filter((i) => i.check1).length;
    const hallucinated =
      updatedResult.mustFix.filter((i) => i.check2).length +
      updatedResult.consistency.filter((i) => i.check2).length;

    this.proofHistory.update((list) =>
      list.map((p) =>
        p.id === proofId
          ? {
              ...p,
              fixedCount: fixed,
              hallucinatedCount: hallucinated,
              totalCount: total,
              status: total > 0 && fixed === total ? 'Done' : 'In Progress',
            }
          : p
      )
    );
  }

  deleteCurrentProof(): void {
    if (!this.canDeleteProofs()) return;
    const id = this.activeProofId();
    if (!id) {
      this.proofResult.set(null);
      return;
    }

    const removeLocally = () => {
      this.localProofCache.delete(id);
      this.proofHistory.update((list) => list.filter((p) => p.id !== id));
      this.queueJobs.update((list) => list.filter((j) => j.proofId !== id));
      this.proofResult.set(null);
      this.activeProofId.set(null);
    };

    if (id.startsWith('mock-') || id.startsWith('local-')) {
      removeLocally();
      return;
    }

    this.api.deleteProof(this.apiEndpoint(), id).subscribe({
      next: () => removeLocally(),
      error: () => removeLocally(),
    });
  }

  // ==========================================================================
  // 12. DEVELOPER SETTINGS & OVERLOAD LIMITERS
  // ==========================================================================
  setPipelinePhase(phase: 1 | 2): void {
    if (!this.isAdmin()) return;
    this.pipelinePhase.set(phase);
    localStorage.setItem('pd_pipeline_phase', String(phase));
  }

  toggleRawDrawerSetting(): void {
    if (!this.isAdmin()) return;
    const next = !this.enableRawDrawer();
    this.enableRawDrawer.set(next);
    localStorage.setItem('pd_enable_raw_drawer', String(next));
  }

  toggleAutoFlagClient(): void {
    if (!this.isAdmin()) return;
    const next = !this.autoFlagClientConfirm();
    this.autoFlagClientConfirm.set(next);
    localStorage.setItem('pd_auto_flag_client', String(next));
  }

  updateMaxPdfsPerBatch(val: number): void {
    if (!this.isAdmin()) return;
    const clean = Math.max(0, Math.floor(Number(val) || 0));
    this.maxPdfsPerBatch.set(clean);
    localStorage.setItem('pd_max_pdfs_batch', String(clean));
  }

  updateMaxTokensPerUser(val: number): void {
    if (!this.isAdmin()) return;
    const clean = Math.max(0, Math.floor(Number(val) || 0));
    this.maxTokensPerUser.set(clean);
    localStorage.setItem('pd_max_tokens_user', String(clean));
  }

  updateApiEndpoint(url: string): void {
    if (!this.isAdmin()) return;
    const trimmed = url.trim() || 'http://localhost:5102';
    this.apiEndpoint.set(trimmed);
    localStorage.setItem('pd_api_endpoint', trimmed);
  }

  resetLocalDevSettings(): void {
    if (!this.isAdmin()) return;
    localStorage.removeItem('pd_pipeline_phase');
    localStorage.removeItem('pd_enable_raw_drawer');
    localStorage.removeItem('pd_auto_flag_client');
    localStorage.removeItem('pd_api_endpoint');
    localStorage.removeItem('pd_max_pdfs_batch');
    localStorage.removeItem('pd_max_tokens_user');
    this.pipelinePhase.set(1);
    this.enableRawDrawer.set(true);
    this.autoFlagClientConfirm.set(true);
    this.apiEndpoint.set('http://localhost:5102');
    this.maxPdfsPerBatch.set(5);
    this.maxTokensPerUser.set(250000);
    this.limitWarning.set(null);
    this.localProofCache.clear();
    this.seedMockHistory();
  }
}