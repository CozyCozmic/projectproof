import { Component, OnDestroy, OnInit, computed, inject, signal } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { HttpClient } from '@angular/common/http';

export type ProofMode = 'standard' | 'prepress' | 'compare' | 'initial';
export type DashboardRange = 'week' | '7d' | 'month' | '30d' | 'all';
export type DashboardTab = 'analytics' | 'users' | 'dev';
export type IssueFilter = 'all' | 'mustFix' | 'consistency' | 'confirm' | 'done' | 'hallucinated';
export type UserRole = 'Admin' | 'Proofreader' | 'Designer' | 'Viewer';
export type QueueJobStatus = 'queued' | 'splitting' | 'analyzing' | 'completed' | 'failed';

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
  file?: File;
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

@Component({
  selector: 'app-proof-desk',
  standalone: true,
  imports: [CommonModule, FormsModule],
  templateUrl: './proof-desk.component.html',
  styleUrl: './proof-desk.component.css',
})
export class ProofDeskComponent implements OnInit, OnDestroy {
  private http = inject(HttpClient);
  readonly Math = Math;

  // Navigation & View State ('workspace' | 'queue' | 'dashboard')
  activeView = signal<'workspace' | 'queue' | 'dashboard'>('workspace');
  dashboardTab = signal<DashboardTab>('analytics');
  selectedMode = signal<ProofMode>('standard');
  activeFilter = signal<IssueFilter>('all');

  // User Management State
  users = signal<AppUser[]>([]);
  selectedUserId = signal<string>(localStorage.getItem('pd_active_user_id') || '');
  newUserName = signal<string>('');
  newUserRole = signal<UserRole>('Admin');

  // Active User & Role-Based Access Signals (No silent impersonation of activeUsers()[0])
  activeUsers = computed(() => this.users().filter((u) => u.active));
  currentUser = computed(() => {
    const id = this.selectedUserId();
    if (!id) return null;
    return this.activeUsers().find((u) => u.id === id) ?? null;
  });

  // Effective role (stays 'Admin' if 0 users OR no active Admin exists so you can never get locked out)
  effectiveRole = computed<UserRole>(() => {
    const activeAdmins = this.activeUsers().filter((u) => u.role === 'Admin');
    if (this.users().length === 0 || activeAdmins.length === 0) return 'Admin';
    return this.currentUser()?.role ?? 'Viewer';
  });

  isAdmin = computed(() => this.effectiveRole() === 'Admin');
  canRunProofs = computed(() => ['Admin', 'Proofreader'].includes(this.effectiveRole()));
  canEditCheckboxes = computed(() => ['Admin', 'Proofreader', 'Designer'].includes(this.effectiveRole()));
  canDeleteProofs = computed(() => ['Admin', 'Proofreader'].includes(this.effectiveRole()));

  // Upload, Queue & Live Loading State
  selectedFiles = signal<File[]>([]);
  isDragging = signal<boolean>(false);
  isLoading = signal<boolean>(false);
  loadingStageIndex = signal<number>(0);
  statusMessage = signal<string>('Ready');
  copySuccess = signal<boolean>(false);
  copiedCellKey = signal<string | null>(null);

  // Queue & In-Session Proof Cache
  queueJobs = signal<QueueJobItem[]>([]);
  queueFilterStatus = signal<'all' | 'active' | 'completed' | 'failed'>('all');
  private localProofCache = new Map<string, { result: ProofFormat; createdAtUtc: string; raw: string }>();
  private statusTimer: ReturnType<typeof setInterval> | null = null;
  private queuePollTimer: ReturnType<typeof setInterval> | null = null;

  // Active Proof State
  activeProofId = signal<string | null>(null);
  activeProofTimestamp = signal<string>('');
  proofResult = signal<ProofFormat | null>(null);
  rawJsonDump = signal<string | null>(null);
  showRawOutput = signal<boolean>(false);

  // Sidebar Completed Proofs State
  searchQuery = signal<string>('');
  proofHistory = signal<ProofSummary[]>([]);

  // Dashboard Filter State
  dashboardRange = signal<DashboardRange>('30d');
  dateFrom = signal<string>('');
  dateTo = signal<string>('');

  // Developer Settings (persisted in localStorage)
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

  // Computed Queue Counts & Filtered List
  activeQueueCount = computed(
    () => this.queueJobs().filter((j) => ['queued', 'splitting', 'analyzing'].includes(j.status)).length
  );

  filteredQueueJobs = computed(() => {
    const filter = this.queueFilterStatus();
    const q = this.searchQuery().trim().toLowerCase();
    return this.queueJobs().filter((job) => {
      if (filter === 'active' && !['queued', 'splitting', 'analyzing'].includes(job.status)) return false;
      if (filter === 'completed' && job.status !== 'completed') return false;
      if (filter === 'failed' && job.status !== 'failed') return false;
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

  // Computed Sidebar Filter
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

  // Computed Fix & Review Counts for Active Proof Header Pills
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

  // Filtered History for Admin Dashboard Date Range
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

  // Computed Dashboard KPI Metrics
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

  // Aggregated "By Person" Leaderboard combining User Registry + Filtered Proof History
  personLeaderboard = computed(() => {
    const list = this.dashboardFilteredProofs();
    const registeredUsers = this.users();

    // First aggregate all proof rows in range by user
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
          role: 'Team',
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

  ngOnInit(): void {
    this.hydrateStoredUsers();
    this.setDashboardRange('30d');
    this.loadHistory();
    this.fetchBackendQueue();
  }

  ngOnDestroy(): void {
    this.stopLoadingStages();
    if (this.queuePollTimer) {
      clearInterval(this.queuePollTimer);
    }
  }

  // ========================================================================
  // USER MANAGEMENT & BACKEND SYNC METHODS
  // ========================================================================
  private hydrateStoredUsers(): void {
    try {
      const raw = localStorage.getItem('pd_users');
      const parsed: AppUser[] = raw ? JSON.parse(raw) : [];
      if (parsed.length > 0 && !parsed.some((u) => u.active && u.role === 'Admin')) {
        parsed[0] = { ...parsed[0], active: true, role: 'Admin' };
        localStorage.setItem('pd_users', JSON.stringify(parsed));
      }
      this.users.set(parsed);

      // Auto-select the first active user if none is currently saved in localStorage
      if (!this.selectedUserId() && parsed.some((u) => u.active)) {
        const firstActive = parsed.find((u) => u.active)!;
        this.selectedUserId.set(firstActive.id);
        localStorage.setItem('pd_active_user_id', firstActive.id);
      }
    } catch {
      this.users.set([]);
    }
  }

  private saveUsers(next: AppUser[]): void {
    this.users.set(next);
    localStorage.setItem('pd_users', JSON.stringify(next));
    this.syncUsersToBackend(next);
  }

  private syncUsersToBackend(usersList: AppUser[]): void {
    this.http.put(`${this.apiEndpoint()}/api/users`, usersList).subscribe({
      error: () => {
        /* Persisted in localStorage until /api/users is wired on backend */
      },
    });
  }

  selectUser(userId: string): void {
    this.selectedUserId.set(userId);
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

  // ========================================================================
  // NAVIGATION & FILTERING
  // ========================================================================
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

  private toLocalDateString(date: Date): string {
    return date.toLocaleDateString('en-CA'); // Local YYYY-MM-DD without UTC evening shift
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

  onFileSelected(event: Event): void {
    const input = event.target as HTMLInputElement;
    if (input.files && input.files.length > 0) {
      this.selectedFiles.set(Array.from(input.files));
    }
  }

  // ========================================================================
  // LIVE LOADING STEPPER & SEQUENTIAL / BACKEND QUEUE ENGINE
  // ========================================================================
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
    this.http.get<QueueJobItem[]>(`${this.apiEndpoint()}/api/queue`).subscribe({
      next: (serverItems) => {
        if (!Array.isArray(serverItems)) return;
        const localOnly = this.queueJobs().filter((j) => j.id.startsWith('local-q-'));
        this.queueJobs.set([...serverItems, ...localOnly]);
      },
      error: () => {
        /* Graceful fallback while backend /api/queue is under construction */
      },
    });
  }

  onSubmitProof(): void {
    const files = this.selectedFiles();
    if (files.length === 0 || !this.canRunProofs()) return;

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
    const nextJob = [...this.queueJobs()].reverse().find((j) => j.status === 'queued' && j.file);
    if (!nextJob || !nextJob.file) {
      this.isLoading.set(false);
      this.stopLoadingStages();
      return;
    }

    const activeUser = this.currentUser();
    this.isLoading.set(true);
    this.activeFilter.set('all');
    this.startLoadingStages(this.pipelinePhase() === 2, nextJob.id);

    const formData = new FormData();
    formData.append('file', nextJob.file);
    formData.append('mode', nextJob.mode);
    formData.append('phase', String(this.pipelinePhase()));
    if (activeUser) {
      formData.append('userId', activeUser.id);
      formData.append('userName', activeUser.name);
      formData.append('userRole', activeUser.role);
    }

    this.http.post<any>(`${this.apiEndpoint()}/api/proof`, formData).subscribe({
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

        // Cache normalized sheet in memory so clicking back to it works even without DB persistence
        this.localProofCache.set(proofId, {
          result: normalized,
          createdAtUtc,
          raw: rawDump,
        });

        // Optimistically prepend to sidebar Proof Queue immediately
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

  // ========================================================================
  // HISTORY LOADING & NORMALIZATION
  // ========================================================================
  loadHistory(): void {
    this.http.get<ProofSummary[]>(`${this.apiEndpoint()}/api/proofs`).subscribe({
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
        stageLabel: r.status === 'Done' ? 'All fixes done' : `${r.fixedCount ?? 0}/${r.totalCount ?? 0} fixed`,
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

    // Check in-session cache first (covers live test runs before DB persistence is wired)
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
        coverPage: [
          'Client name "Omni Scottsdale Resort & Spa at Montelucia" verified.',
        ],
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

    this.http.get<any>(`${this.apiEndpoint()}/api/proofs/${item.id}`).subscribe({
      next: (data) => {
        this.activeProofId.set(data.id);
        this.activeProofTimestamp.set(data.createdAtUtc);
        const normalized = this.normalizeProofResult(data.result);
        const raw = JSON.stringify(data.result, null, 2);
        this.localProofCache.set(data.id, {
          result: normalized,
          createdAtUtc: data.createdAtUtc,
          raw,
        });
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

    const updatedResult: ProofFormat = {
      ...current,
      [section]: updatedList,
    };
    this.proofResult.set(updatedResult);

    const activeUser = this.currentUser();
    if (activeUser && box === 'check1') {
      this.touchUserActivity(activeUser.id, { itemsChecked: nextVal ? 1 : -1 });
    }

    const proofId = this.activeProofId();
    if (proofId) {
      // Keep localProofCache synchronized so switching away & back preserves ticks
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

      if (!proofId.startsWith('mock-') && !proofId.startsWith('local-')) {
        this.http
          .patch(`${this.apiEndpoint()}/api/proofs/${proofId}/items`, {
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
            error: (err) => console.warn('Checkbox sync endpoint not yet wired:', err),
          });
      }
    }
  }

  // ========================================================================
  // ONE-CLICK CELL COPY + PDF, TEXT & CSV EXPORTS
  // ========================================================================
  copySnippet(text: string, cellKey: string): void {
    if (!text) return;
    navigator.clipboard.writeText(text).then(() => {
      this.copiedCellKey.set(cellKey);
      setTimeout(() => {
        if (this.copiedCellKey() === cellKey) {
          this.copiedCellKey.set(null);
        }
      }, 1400);
    });
  }

  downloadClientReportPdf(clientOnly: boolean = true): void {
    const res = this.proofResult();
    if (!res) return;

    const esc = (s: string) =>
      (s || '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;');

    const mustFixItems = clientOnly
      ? res.mustFix.filter((i) => i.confirm || i.check3)
      : res.mustFix;
    const consistencyItems = clientOnly
      ? res.consistency.filter((i) => i.confirm || i.check3)
      : res.consistency;

    const finalMustFix = mustFixItems.length > 0 ? mustFixItems : res.mustFix;
    const finalConsistency =
      consistencyItems.length > 0 ? consistencyItems : res.consistency;

    const checkedDate = this.activeProofTimestamp()
      ? new Date(this.activeProofTimestamp()).toLocaleDateString('en-US', {
          month: 'short',
          day: 'numeric',
          year: 'numeric',
        })
      : new Date().toLocaleDateString('en-US', {
          month: 'short',
          day: 'numeric',
          year: 'numeric',
        });

    let itemCounter = 1;
    const renderRows = (items: ReviewItem[]) =>
      items
        .map((item) => {
          const num = itemCounter++;
          return `
            <tr>
              <td class="td-done"><span class="print-box ${item.check1 ? 'checked' : ''}"></span></td>
              <td class="td-item">
                <div class="item-num">${num}</div>
                <div class="item-where">${esc(item.where)}</div>
              </td>
              <td class="td-problem">${esc(item.problem)}</td>
              <td class="td-correction">
                ${item.confirm || item.check3 ? '<div class="confirm-pill">CONFIRM WITH CLIENT</div>' : ''}
                <div class="corr-text">${esc(item.correction)}</div>
              </td>
              <td class="td-why">${esc(item.why)}</td>
            </tr>
          `;
        })
        .join('');

    const reportTitle = `${esc(res.project)} - Proof ${esc(res.proof)}`;
    const html = `<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8" />
  <title>${esc(res.job)} ${reportTitle} - corrections</title>
  <style>
    @page { size: letter; margin: 0.55in; }
    body {
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif;
      color: #1f2328;
      margin: 0;
      padding: 0;
      font-size: 10.5pt;
      line-height: 1.4;
    }
    .doc-header { border-bottom: 1.5px solid #d0d7de; padding-bottom: 10px; margin-bottom: 12px; }
    .doc-title { font-size: 16pt; font-weight: 700; margin: 0 0 4px 0; color: #111827; }
    .doc-meta { font-size: 9.5pt; color: #4b5563; }
    .doc-meta strong { color: #111827; }
    .pills-row { display: flex; gap: 8px; align-items: center; margin: 10px 0 6px 0; flex-wrap: wrap; }
    .pill { font-size: 8.5pt; font-weight: 700; padding: 2px 9px; border-radius: 999px; }
    .pill-red { background: #fee2e2; color: #b91c1c; }
    .pill-amber { background: #fef3c7; color: #b45309; }
    .pill-blue { background: #dbeafe; color: #1d4ed8; }
    .pill-gray { color: #4b5563; font-size: 8.5pt; }
    .legend-row { font-size: 8.5pt; color: #4b5563; margin-bottom: 14px; }
    .swatch-red { color: #b91c1c; font-weight: 700; }
    .swatch-green { color: #15803d; font-weight: 700; }
    h2.sec-head { font-size: 11.5pt; font-weight: 700; margin: 16px 0 6px 0; padding-left: 8px; border-left: 3.5px solid #b91c1c; }
    h2.sec-head.warn { border-left-color: #d97706; }
    h2.sec-head.info { border-left-color: #2563eb; }
    h2.sec-head.ok { border-left-color: #16a34a; }
    table { width: 100%; border-collapse: collapse; margin-bottom: 14px; table-layout: fixed; }
    th {
      background: #f3f4f6;
      color: #374151;
      font-size: 7.5pt;
      font-weight: 700;
      letter-spacing: 0.04em;
      text-align: left;
      padding: 6px 7px;
      border-top: 1px solid #d1d5db;
      border-bottom: 1px solid #d1d5db;
    }
    td { padding: 7px; border-bottom: 1px solid #e5e7eb; vertical-align: top; font-size: 9pt; word-wrap: break-word; }
    .th-done, .td-done { width: 38px; text-align: center; vertical-align: middle; }
    .th-item, .td-item { width: 145px; }
    .th-prob, .td-problem { width: 155px; font-family: ui-monospace, SFMono-Regular, Menlo, monospace; color: #b91c1c; font-size: 8.5pt; }
    .th-corr, .td-correction { width: 155px; font-family: ui-monospace, SFMono-Regular, Menlo, monospace; color: #15803d; font-weight: 600; font-size: 8.5pt; }
    .print-box { display: inline-block; width: 12px; height: 12px; border: 1.5px solid #6b7280; border-radius: 2px; }
    .print-box.checked { background: #15803d; border-color: #15803d; }
    .item-num { font-weight: 700; color: #111827; font-size: 9pt; }
    .item-where { color: #374151; font-size: 8.5pt; }
    .confirm-pill { display: inline-block; background: #dbeafe; color: #1d4ed8; font-family: sans-serif; font-size: 7pt; font-weight: 700; padding: 1px 5px; border-radius: 3px; margin-bottom: 3px; }
    ul.notes { margin: 4px 0 14px 18px; padding: 0; font-size: 9pt; color: #1f2328; }
    ul.notes li { margin-bottom: 5px; }
    .verified-box { background: #f9fafb; border: 1px solid #e5e7eb; border-radius: 4px; padding: 8px 10px; font-size: 8.8pt; color: #374151; }
    .doc-footer { margin-top: 18px; padding-top: 8px; border-top: 1px solid #e5e7eb; font-size: 8pt; color: #6b7280; display: flex; justify-content: space-between; }
  </style>
</head>
<body>
  <div class="doc-header">
    <h1 class="doc-title">${reportTitle}</h1>
    <div class="doc-meta">
      Client: <strong>${esc(res.client)}</strong> &nbsp;&bull;&nbsp;
      Job <strong>#${esc(res.job)}</strong> &nbsp;&bull;&nbsp;
      Checked: <strong>${checkedDate}</strong>
    </div>
    <div class="pills-row">
      <span class="pill pill-red">${finalMustFix.length} must fix</span>
      <span class="pill pill-amber">${finalConsistency.length} consistency</span>
      <span class="pill pill-blue">${this.needClientOkCount()} need client OK</span>
      <span class="pill-gray">${this.fixedIssuesCount()} of ${this.totalIssuesCount()} fixed</span>
    </div>
    <div class="legend-row">
      <span class="swatch-red">red</span> = exactly what's wrong on the proof &nbsp;&bull;&nbsp;
      <span class="swatch-green">green</span> = what to type instead
    </div>
  </div>

  ${
    finalMustFix.length > 0
      ? `<h2 class="sec-head">Must fix</h2>
         <table>
           <thead>
             <tr>
               <th class="th-done">DONE</th>
               <th class="th-item">ITEM</th>
               <th class="th-prob">PROBLEM (ON THE PROOF)</th>
               <th class="th-corr">CORRECTION</th>
               <th>WHY</th>
             </tr>
           </thead>
           <tbody>${renderRows(finalMustFix)}</tbody>
         </table>`
      : ''
  }

  ${
    finalConsistency.length > 0
      ? `<h2 class="sec-head warn">Consistency (recommended)</h2>
         <table>
           <thead>
             <tr>
               <th class="th-done">DONE</th>
               <th class="th-item">ITEM</th>
               <th class="th-prob">PROBLEM (ON THE PROOF)</th>
               <th class="th-corr">CORRECTION</th>
               <th>WHY</th>
             </tr>
           </thead>
           <tbody>${renderRows(finalConsistency)}</tbody>
         </table>`
      : ''
  }

  ${
    res.clientReview.length > 0
      ? `<h2 class="sec-head info">For client review</h2>
         <ul class="notes">${res.clientReview.map((n) => `<li>${esc(n)}</li>`).join('')}</ul>`
      : ''
  }

  ${
    res.checked
      ? `<h2 class="sec-head ok">Checked, no changes needed</h2>
         <div class="verified-box">${esc(res.checked)}</div>`
      : ''
  }

  <div class="doc-footer">
    <span>Cleveland Menu Proof Desk</span>
    <span>${reportTitle}</span>
  </div>
  <script>window.onload = () => { window.print(); };</script>
</body>
</html>`;

    const win = window.open('', '_blank');
    if (win) {
      win.document.open();
      win.document.write(html);
      win.document.close();
    }
  }

  copyAsText(): void {
    const res = this.proofResult();
    if (!res) return;

    const lines: string[] = [
      `CORRECTIONS SHEET — ${res.project} (Proof ${res.proof})`,
      `Client: ${res.client} | Job #${res.job}`,
      '',
      '=== MUST FIX ===',
      ...res.mustFix.map(
        (m, i) => `#${i + 1} [${m.where}] "${m.problem}" -> "${m.correction}" (${m.why})`
      ),
      '',
      '=== CONSISTENCY ===',
      ...res.consistency.map(
        (c, i) => `#${i + 1} [${c.where}] "${c.problem}" -> "${c.correction}" (${c.why})`
      ),
    ];

    navigator.clipboard.writeText(lines.join('\n')).then(() => {
      this.copySuccess.set(true);
      setTimeout(() => this.copySuccess.set(false), 1800);
    });
  }

  downloadCsv(): void {
    const res = this.proofResult();
    if (!res) return;

    const escape = (val: string) => `"${(val || '').replace(/"/g, '""')}"`;
    const rows = [
      ['Section', '#', 'Done', 'Hallucinated', 'SendToClient', 'Where', 'Problem', 'Correction', 'Why'],
      ...res.mustFix.map((m, i) => [
        'Must Fix',
        String(i + 1),
        String(m.check1),
        String(m.check2),
        String(m.check3),
        escape(m.where),
        escape(m.problem),
        escape(m.correction),
        escape(m.why),
      ]),
      ...res.consistency.map((c, i) => [
        'Consistency',
        String(i + 1),
        String(c.check1),
        String(c.check2),
        String(c.check3),
        escape(c.where),
        escape(c.problem),
        escape(c.correction),
        escape(c.why),
      ]),
    ];

    this.triggerCsvDownload(rows, `${res.job || 'proof'}-corrections.csv`);
  }

  downloadDashboardCsv(): void {
    const list = this.dashboardFilteredProofs();
    const escape = (val: string) => `"${(val || '').replace(/"/g, '""')}"`;
    const rows = [
      ['Job #', 'Client', 'Project', 'User', 'Date', 'Fixed', 'Hallucinated', 'Total Issues', 'Tokens', 'Status'],
      ...list.map((p) => [
        escape(p.jobNumber),
        escape(p.clientName),
        escape(p.projectName),
        escape(p.createdByUser || 'Unassigned'),
        escape(p.createdAtUtc),
        String(p.fixedCount ?? 0),
        String(p.hallucinatedCount ?? 0),
        String(p.totalCount ?? 0),
        String((p.inputTokens ?? 0) + (p.outputTokens ?? 0)),
        escape(p.status),
      ]),
    ];

    this.triggerCsvDownload(rows, `proof-desk-analytics-${this.toLocalDateString(new Date())}.csv`);
  }

  private triggerCsvDownload(rows: string[][], filename: string): void {
    const blob = new Blob([rows.map((r) => r.join(',')).join('\n')], { type: 'text/csv' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    a.click();
    URL.revokeObjectURL(url);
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

    this.http.delete(`${this.apiEndpoint()}/api/proofs/${id}`).subscribe({
      next: () => removeLocally(),
      error: () => removeLocally(),
    });
  }

  toggleRawOutput(): void {
    this.showRawOutput.update((v) => !v);
  }

  // Developer Settings Actions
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
    this.pipelinePhase.set(1);
    this.enableRawDrawer.set(true);
    this.autoFlagClientConfirm.set(true);
    this.apiEndpoint.set('http://localhost:5102');
    this.localProofCache.clear();
    this.seedMockHistory();
  }
}