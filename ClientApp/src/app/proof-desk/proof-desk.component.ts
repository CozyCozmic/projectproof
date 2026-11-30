/**
- ============================================================================
- FILE: src/app/proof-desk/proof-desk.component.ts
- PURPOSE: Thin UI Presentation Component for Proof Desk
-          Delegates state & API calls to ProofStateService and file exports to ExportService
- ============================================================================
 */

import { Component, ElementRef, HostListener, OnDestroy, OnInit, computed, inject, signal } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { ProofStateService } from '../services/proof-state.service';
import { ExportService } from '../services/export.service';
import { AppUser, ChangelogCategory, ClaudeModelPricingTier, UserRole } from '../models/api-contracts';

@Component({
  selector: 'app-proof-desk',
  standalone: true,
  imports: [CommonModule, FormsModule],
  templateUrl: './proof-desk.component.html',
  styleUrl: './proof-desk.component.css',
})
export class ProofDeskComponent implements OnInit, OnDestroy {
  readonly state = inject(ProofStateService);
  private exporter = inject(ExportService);
  private elRef = inject(ElementRef);
  readonly Math = Math;
  readonly availableRoles: UserRole[] = ['Admin', 'Proofreader', 'Designer', 'Viewer'];
  readonly changelogCategories: ChangelogCategory[] = ['Feature', 'Improvement', 'Bug Fix', 'Infrastructure'];

  private analyticsRefreshTimer: ReturnType<typeof setInterval> | null = null;

  // Ephemeral UI feedback signals
  copySuccess = signal<boolean>(false);
  copiedCellKey = signal<string | null>(null);
  jsxExportFeedback = signal<string | null>(null);
  clientEmailCopied = signal<boolean>(false);

  // Unified Dropdown Open & Search State
  openDropdownId = signal<string | null>(null);
  userSearchQuery = signal<string>('');
  highlightedUserIdx = signal<number>(0);

  queueUserSearchQuery = signal<string>('');
  highlightedQueueUserIdx = signal<number>(0);

  reassignSearchQuery = signal<string>('');
  highlightedReassignIdx = signal<number>(0);

  // ==========================================================================
  // EXPOSED STATE SIGNALS FOR TEMPLATE BINDING
  // ==========================================================================
  activeView = this.state.activeView;
  dashboardTab = this.state.dashboardTab;
  selectedMode = this.state.selectedMode;
  activeFilter = this.state.activeFilter;

  users = this.state.users;
  newUserName = this.state.newUserName;
  newUserRole = this.state.newUserRole;
  activeUsers = this.state.activeUsers;
  currentUser = this.state.currentUser;

  // Per-User Settings Signals
  userSettingsModalOpen = this.state.userSettingsModalOpen;
  notificationsEnabled = this.state.notificationsEnabled;
  soundEnabled = this.state.soundEnabled;
  theme = computed(() => (this.state.theme() || 'dark').toLowerCase());
  setTheme(val: string): void { this.state.theme.set((val || 'dark').toLowerCase()); }
  timezoneId = this.state.timezoneId;
  defaultProofMode = this.state.defaultProofMode;

  // Analytics Auto-Refresh Signals
  analyticsAutoRefreshMinutes = this.state.analyticsAutoRefreshMinutes;
  analyticsLiveSync = this.state.analyticsLiveSync;
  lastAnalyticsRefreshUtc = this.state.lastAnalyticsRefreshUtc;

  filteredActiveUsers = computed(() => {
    const q = this.userSearchQuery().trim().toLowerCase();
    const list = this.activeUsers();
    if (!q) return list;
    return list.filter(
      (u) => u.name.toLowerCase().includes(q) || u.role.toLowerCase().includes(q)
    );
  });

  filteredQueueFilterOptions = computed(() => {
    const q = this.queueUserSearchQuery().trim().toLowerCase();
    const allOption = { value: 'all', label: 'All Users', roleTag: 'All', removed: false };
    const options = this.state.queueUserFilterOptions().map((opt) => {
      const matchedUser = this.users().find((u) => u.name === opt.value);
      return {
        value: opt.value,
        label: opt.value,
        roleTag: opt.removed ? 'Removed' : matchedUser?.role ?? 'User',
        removed: opt.removed,
      };
    });
    const combined = [allOption, ...options];
    if (!q) return combined;
    return combined.filter(
      (o) => o.label.toLowerCase().includes(q) || o.roleTag.toLowerCase().includes(q)
    );
  });

  selectedQueueFilterDisplay = computed(() => {
    const val = this.queueFilterUser();
    if (val === 'all') return 'All Users';
    const match = this.state.queueUserFilterOptions().find((o) => o.value === val);
    return match ? match.label : val;
  });

  filteredReassignUsers = computed(() => {
    const q = this.reassignSearchQuery().trim().toLowerCase();
    const list = this.activeUsers();
    if (!q) return list;
    return list.filter(
      (u) => u.name.toLowerCase().includes(q) || u.role.toLowerCase().includes(q)
    );
  });

  selectedReassignUserDisplay = computed(() => {
    const targetId = this.reassignTargetUserId();
    const match = this.activeUsers().find((u) => u.id === targetId);
    return match ? `${match.name} (${match.role})` : 'Select active user...';
  })
  currentUserTokensUsed = this.state.currentUserTokensUsed;
  maxTokensPerUser = this.state.maxTokensPerUser;
  isCurrentUserOverTokenLimit = this.state.isCurrentUserOverTokenLimit;

  timezoneSearchQuery = signal<string>('');
  highlightedTimezoneIdx = signal<number>(0);
  modeSearchQuery = signal<string>('');
  highlightedModeIdx = signal<number>(0);

  readonly proofModeOptions: { value: 'standard' | 'prepress' | 'compare' | 'initial'; label: string; tag: string; disabled: boolean }[] = [
    { value: 'standard', label: 'Standard proof', tag: 'Active', disabled: false },
    { value: 'prepress', label: 'Pre-press (client files)', tag: 'Disabled', disabled: true },
    { value: 'compare', label: 'Compare menus', tag: 'Disabled', disabled: true },
    { value: 'initial', label: 'Initial proofread', tag: 'Disabled', disabled: true },
  ];

  readonly allTimezones: string[] = (() => {
    try {
      const supported = (Intl as any).supportedValuesOf?.('timeZone');
      if (Array.isArray(supported) && supported.length > 0) return supported;
    } catch {}
    return ['America/New_York','America/Chicago','America/Denver','America/Los_Angeles','America/Phoenix','America/Toronto','Europe/London','Europe/Berlin','Asia/Tokyo','UTC'];
  })();

  filteredTimezones = computed(() => {
    const q = this.timezoneSearchQuery().trim().toLowerCase();
    if (!q) return this.allTimezones.slice(0, 80);
    return this.allTimezones.filter((tz) => tz.toLowerCase().includes(q)).slice(0, 80);
  });

  filteredProofModes = computed(() => {
    const q = this.modeSearchQuery().trim().toLowerCase();
    if (!q) return this.proofModeOptions;
    return this.proofModeOptions.filter((m) => m.label.toLowerCase().includes(q) || m.value.toLowerCase().includes(q));
  });

  selectedProofModeLabel = computed(() => {
    const current = this.defaultProofMode();
    return this.proofModeOptions.find((m) => m.value === current)?.label ?? 'Standard proof';
  });

  onTimezoneSearch(value: string): void {
    this.timezoneSearchQuery.set(value);
    this.highlightedTimezoneIdx.set(0);
    this.openDropdown('pref-timezone');
  }

  pickTimezone(tz: string): void {
    this.timezoneId.set(tz);
    this.timezoneSearchQuery.set('');
    this.closeAllDropdowns();
  }

  onTimezoneKeydown(event: KeyboardEvent): void {
    const list = this.filteredTimezones();
    if (this.openDropdownId() !== 'pref-timezone' && (event.key === 'ArrowDown' || event.key === 'Enter')) {
      this.openDropdown('pref-timezone');
      event.preventDefault();
      return;
    }
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      if (list.length > 0) this.highlightedTimezoneIdx.update((i) => (i + 1) % list.length);
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      if (list.length > 0) this.highlightedTimezoneIdx.update((i) => (i - 1 + list.length) % list.length);
    } else if (event.key === 'Enter') {
      event.preventDefault();
      const target = list[this.highlightedTimezoneIdx()];
      if (target) this.pickTimezone(target);
    } else if (event.key === 'Escape') {
      this.closeAllDropdowns();
    }
  }

  onModeSearch(value: string): void {
    this.modeSearchQuery.set(value);
    this.highlightedModeIdx.set(0);
    this.openDropdown('pref-mode');
  }

  pickProofMode(mode: { value: 'standard' | 'prepress' | 'compare' | 'initial'; disabled: boolean }): void {
    if (mode.disabled || mode.value !== 'standard') return;
    this.defaultProofMode.set('standard');
    this.state.setMode('standard');
    this.modeSearchQuery.set('');
    this.closeAllDropdowns();
  }

  onModeKeydown(event: KeyboardEvent): void {
    const list = this.filteredProofModes();
    if (this.openDropdownId() !== 'pref-mode' && (event.key === 'ArrowDown' || event.key === 'Enter')) {
      this.openDropdown('pref-mode');
      event.preventDefault();
      return;
    }
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      if (list.length > 0) this.highlightedModeIdx.update((i) => (i + 1) % list.length);
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      if (list.length > 0) this.highlightedModeIdx.update((i) => (i - 1 + list.length) % list.length);
    } else if (event.key === 'Enter') {
      event.preventDefault();
      const target = list[this.highlightedModeIdx()];
      if (target && !target.disabled) this.pickProofMode(target);
    } else if (event.key === 'Escape') {
      this.closeAllDropdowns();
    }
  };

  isAdmin = this.state.isAdmin;
  canRunProofs = this.state.canRunProofs;
  canEditCheckboxes = this.state.canEditCheckboxes;
  canDeleteProofs = this.state.canDeleteProofs;

  selectedFiles = this.state.selectedFiles;
  isDragging = this.state.isDragging;
  isLoading = this.state.isLoading;
  loadingStageIndex = this.state.loadingStageIndex;
  statusMessage = this.state.statusMessage;
  limitWarning = this.state.limitWarning;

  queueJobs = this.state.queueJobs;
  queueFilterStatus = this.state.queueFilterStatus;
  queueFilterUser = this.state.queueFilterUser;
  activeQueueCount = this.state.activeQueueCount;
  filteredQueueJobs = this.state.filteredQueueJobs;

  editingQueueJob = this.state.editingQueueJob;
  reassignTargetUserId = this.state.reassignTargetUserId;

  activeProofId = this.state.activeProofId;
  activeProofTimestamp = this.state.activeProofTimestamp;
  proofResult = this.state.proofResult;
  rawJsonDump = this.state.rawJsonDump;
  showRawOutput = this.state.showRawOutput;

  searchQuery = this.state.searchQuery;
  filteredHistory = this.state.filteredHistory;
  hideOtherUsersProofs = this.state.hideOtherUsersProofs;
  historyScope = this.state.historyScope;
  historyPageSize = this.state.historyPageSize;
  selectedProofIds = this.state.selectedProofIds;
  activeQueueJobs = this.state.activeQueueJobs;
  filteredHistoryEntries = this.state.filteredHistoryEntries;

  totalIssuesCount = this.state.totalIssuesCount;
  fixedIssuesCount = this.state.fixedIssuesCount;
  hallucinatedIssuesCount = this.state.hallucinatedIssuesCount;
  needClientOkCount = this.state.needClientOkCount;

  dashboardRange = this.state.dashboardRange;
  dateFrom = this.state.dateFrom;
  dateTo = this.state.dateTo;
  dashboardFilteredProofs = this.state.dashboardFilteredProofs;
  dashboardStats = this.state.dashboardStats;
  personLeaderboard = this.state.personLeaderboard;

  pipelinePhase = this.state.pipelinePhase;
  enableRawDrawer = this.state.enableRawDrawer;
  autoFlagClientConfirm = this.state.autoFlagClientConfirm;
  apiEndpoint = this.state.apiEndpoint;
  maxPdfsPerBatch = this.state.maxPdfsPerBatch;
  stalledThresholdMinutes = this.state.stalledThresholdMinutes;

  modelPricingTier = this.state.modelPricingTier;
  activePricingRates = this.state.activePricingRates;

  // Changelog & Release Editor Signals
  changelogEntries = this.state.changelogEntries;
  gitCommits = this.state.gitCommits;
  isChangelogModalOpen = this.state.isChangelogModalOpen;
  hasUnreadChangelog = this.state.hasUnreadChangelog;

  editingChangelogId = this.state.editingChangelogId;
  changelogVersionInput = this.state.changelogVersionInput;
  changelogTitleInput = this.state.changelogTitleInput;
  changelogCategoryInput = this.state.changelogCategoryInput;
  changelogNotesInput = this.state.changelogNotesInput;

  ngOnInit(): void {
    this.state.init();
    this.startAnalyticsRefreshInterval();
  }

  ngOnDestroy(): void {
    if (this.analyticsRefreshTimer) {
      clearInterval(this.analyticsRefreshTimer);
      this.analyticsRefreshTimer = null;
    }
    this.state.destroy();
  }

  private startAnalyticsRefreshInterval(): void {
    if (this.analyticsRefreshTimer) {
      clearInterval(this.analyticsRefreshTimer);
    }
    const minutes = Math.max(1, this.analyticsAutoRefreshMinutes() || 5);
    this.analyticsRefreshTimer = setInterval(() => {
      if (this.activeView() === 'dashboard' && this.dashboardTab() === 'analytics') {
        this.refreshAnalyticsNow();
      }
    }, minutes * 60_000);
  }

  // ==========================================================================
  // USER SETTINGS & ANALYTICS SYNC ACTIONS
  // ==========================================================================
  openUserSettingsModal(): void {
    this.closeAllDropdowns();
    this.state.loadUserSettings();
    this.userSettingsModalOpen.set(true);
  }

  closeUserSettingsModal(): void {
    this.userSettingsModalOpen.set(false);
  }

  saveUserSettings(): void {
    this.state.saveUserSettings();
  }

  toggleAnalyticsLiveSync(): void {
    this.analyticsLiveSync.update((v) => !v);
  }

  refreshAnalyticsNow(): void {
    this.lastAnalyticsRefreshUtc.set(new Date().toISOString());
    this.state.loadHistory();
  }

  // ==========================================================================
  // UNIFIED CUSTOM COMBOBOX & DROPDOWN HANDLERS
  // ==========================================================================
  toggleDropdown(id: string): void {
    if (this.openDropdownId() === id) {
      this.closeAllDropdowns();
    } else {
      this.openDropdown(id);
    }
  }

  openDropdown(id: string): void {
    this.openDropdownId.set(id);
    if (id === 'header-user') this.highlightedUserIdx.set(0);
    if (id === 'queue-user') this.highlightedQueueUserIdx.set(0);
    if (id === 'reassign-user') this.highlightedReassignIdx.set(0);
  }

  closeAllDropdowns(): void {
    this.openDropdownId.set(null);
    this.userSearchQuery.set('');
    this.queueUserSearchQuery.set('');
    this.reassignSearchQuery.set('');
  }

  onHeaderUserSearch(value: string): void {
    this.userSearchQuery.set(value);
    this.openDropdown('header-user');
  }

  pickHeaderUser(user: AppUser): void {
    this.state.selectUser(user.id);
    this.closeAllDropdowns();
  }

  onHeaderUserKeydown(event: KeyboardEvent): void {
    const list = this.filteredActiveUsers();
    if (this.openDropdownId() !== 'header-user' && (event.key === 'ArrowDown' || event.key === 'Enter')) {
      this.openDropdown('header-user');
      event.preventDefault();
      return;
    }
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      if (list.length > 0) this.highlightedUserIdx.update((i) => (i + 1) % list.length);
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      if (list.length > 0) this.highlightedUserIdx.update((i) => (i - 1 + list.length) % list.length);
    } else if (event.key === 'Enter') {
      event.preventDefault();
      const target = list[this.highlightedUserIdx()];
      if (target) this.pickHeaderUser(target);
    } else if (event.key === 'Escape') {
      this.closeAllDropdowns();
    }
  }

  onQueueUserSearch(value: string): void {
    this.queueUserSearchQuery.set(value);
    this.openDropdown('queue-user');
  }

  pickQueueFilterUser(value: string): void {
    this.queueFilterUser.set(value);
    this.closeAllDropdowns();
  }

  onQueueUserKeydown(event: KeyboardEvent): void {
    const list = this.filteredQueueFilterOptions();
    if (this.openDropdownId() !== 'queue-user' && (event.key === 'ArrowDown' || event.key === 'Enter')) {
      this.openDropdown('queue-user');
      event.preventDefault();
      return;
    }
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      if (list.length > 0) this.highlightedQueueUserIdx.update((i) => (i + 1) % list.length);
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      if (list.length > 0) this.highlightedQueueUserIdx.update((i) => (i - 1 + list.length) % list.length);
    } else if (event.key === 'Enter') {
      event.preventDefault();
      const target = list[this.highlightedQueueUserIdx()];
      if (target) this.pickQueueFilterUser(target.value);
    } else if (event.key === 'Escape') {
      this.closeAllDropdowns();
    }
  }

  onReassignSearch(value: string): void {
    this.reassignSearchQuery.set(value);
    this.openDropdown('reassign-user');
  }

  pickReassignUser(user: AppUser): void {
    this.reassignTargetUserId.set(user.id);
    this.closeAllDropdowns();
  }

  onReassignKeydown(event: KeyboardEvent): void {
    const list = this.filteredReassignUsers();
    if (this.openDropdownId() !== 'reassign-user' && (event.key === 'ArrowDown' || event.key === 'Enter')) {
      this.openDropdown('reassign-user');
      event.preventDefault();
      return;
    }
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      if (list.length > 0) this.highlightedReassignIdx.update((i) => (i + 1) % list.length);
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      if (list.length > 0) this.highlightedReassignIdx.update((i) => (i - 1 + list.length) % list.length);
    } else if (event.key === 'Enter') {
      event.preventDefault();
      const target = list[this.highlightedReassignIdx()];
      if (target) this.pickReassignUser(target);
    } else if (event.key === 'Escape') {
      this.closeAllDropdowns();
    }
  }

  pickNewUserRole(role: UserRole): void {
    this.newUserRole.set(role);
    this.closeAllDropdowns();
  }

  pickExistingUserRole(userId: string, role: UserRole): void {
    this.state.updateUserRole(userId, role);
    this.closeAllDropdowns();
  }

  @HostListener('document:click', ['$event'])
  onDocumentClick(event: MouseEvent): void {
    if (!this.openDropdownId()) return;
    const target = event.target as HTMLElement;
    if (!target.closest('.custom-combobox')) {
      this.closeAllDropdowns();
    }
  }

  // ==========================================================================
  // DELEGATED STATE, CHANGELOG & EXPORT ACTIONS
  // ==========================================================================
  addUser = () => this.state.addUser();
  toggleUserAccess = (id: string) => this.state.toggleUserAccess(id);
  deleteUser = (id: string) => this.state.deleteUser(id);
  isRemovedOrInactiveUser = (name: string) => this.state.isRemovedOrInactiveUser(name);
  getJobStalledMinutes = (job: any) => this.state.getJobStalledMinutes(job);
  getJobElapsedLabel = (job: any) => this.state.getJobElapsedLabel(job);

  openJobSettingsModal = (job: any) => {
    this.closeAllDropdowns();
    this.state.openJobSettingsModal(job);
  };
  closeJobSettingsModal = () => {
    this.closeAllDropdowns();
    this.state.closeJobSettingsModal();
  };
  confirmJobOwnerReassignment = () => {
    this.closeAllDropdowns();
    this.state.confirmJobOwnerReassignment();
  };
  deleteEditingQueueJob = () => {
    this.closeAllDropdowns();
    this.state.deleteEditingQueueJob();
  };
  clearAllQueueJobs = () => {
    this.closeAllDropdowns();
    this.state.clearAllQueueJobs();
  };

  setView = (view: 'workspace' | 'queue' | 'dashboard') => {
    this.closeAllDropdowns();
    this.state.setView(view);
  };
  setMode = (mode: any) => this.state.setMode(mode);
  toggleFilter = (f: any) => this.state.toggleFilter(f);
  matchesRowFilter = (item: any) => this.state.matchesRowFilter(item);
  setDashboardRange = (r: any) => this.state.setDashboardRange(r);

  stagedTotalSizeMb = computed(() => {
    const bytes = this.selectedFiles().reduce((sum, f) => sum + (f?.size || 0), 0);
    return (bytes / 1024 / 1024).toFixed(2);
  });

  getFileExtBadge(name: string): string {
    const ext = (name || '').split('.').pop()?.toUpperCase() || 'FILE';
    return ext === 'JPEG' ? 'JPG' : ext;
  }

  removeStagedFile(index: number, event?: Event): void {
    event?.stopPropagation();
    this.state.limitWarning.set(null);
    this.selectedFiles.update((list) => list.filter((_, i) => i !== index));
  }

  clearStagedFiles(event?: Event): void {
    event?.stopPropagation();
    this.state.limitWarning.set(null);
    this.selectedFiles.set([]);
  }

  onFileSelected(event: Event): void {
    const input = event.target as HTMLInputElement;
    if (input.files && input.files.length > 0) {
      this.state.setSelectedFilesWithBatchCheck(Array.from(input.files));
      input.value = '';
    }
  }

  onSubmitProof = () => this.state.enqueueSelectedFiles();
  fetchBackendQueue = () => this.state.fetchBackendQueue();
  retryQueueJob = (id: string) => this.state.retryQueueJob(id);
  openCompletedQueueProof = (job: any) => this.state.openCompletedQueueProof(job);
  selectHistoryItem = (item: any) => this.state.selectHistoryItem(item);
  toggleCheckbox = (sec: 'mustFix' | 'consistency', idx: number, box: 'check1' | 'check2' | 'check3') =>
    this.state.toggleCheckbox(sec, idx, box);
  deleteCurrentProof = () => this.state.deleteCurrentProof();
  loadTeamHistory = () => this.state.loadTeamHistory();
  loadUserHistory = () => this.state.loadUserHistory();
  toggleProofSelection = (id: string) => this.state.toggleProofSelection(id);
  deleteSelectedProofs = () => this.state.deleteSelectedProofs();
  toggleRawOutput = () => this.state.showRawOutput.update((v) => !v);

  // Delegated Dev Settings, Limiters & Pricing Tier
  setPipelinePhase = (p: 1 | 2) => this.state.setPipelinePhase(p);
  toggleRawDrawerSetting = () => this.state.toggleRawDrawerSetting();
  toggleAutoFlagClient = () => this.state.toggleAutoFlagClient();
  updateMaxPdfsPerBatch = (v: number) => this.state.updateMaxPdfsPerBatch(v);
  updateMaxTokensPerUser = (v: number) => this.state.updateMaxTokensPerUser(v);
  updateStalledThresholdMinutes = (v: number) => this.state.updateStalledThresholdMinutes(v);
  updateApiEndpoint = (url: string) => this.state.updateApiEndpoint(url);
  resetLocalDevSettings = () => this.state.resetLocalDevSettings();
  setModelPricingTier = (tier: ClaudeModelPricingTier) => this.state.setModelPricingTier(tier);

  // Delegated Changelog & Release Editor Actions
  openChangelogModal = () => this.state.openChangelogModal();
  closeChangelogModal = () => this.state.closeChangelogModal();
  loadGitCommitsForDraft = () => this.state.loadGitCommitsForDraft();
  changelogPreviewMode = false;

  private escapeHtmlText(raw: string): string {
    return String(raw ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  private formatInlineMd(line: string): string {
    const bt = String.fromCharCode(96);
    const codeRe = new RegExp(bt + '([^' + bt + ']+)' + bt, 'g');
    let out = this.escapeHtmlText(line);
    out = out.replace(codeRe, '<code>$1</code>');
    out = out.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
    out = out.replace(/\*([^*]+)\*/g, '<em>$1</em>');
    return out;
  }

  renderChangelogMarkdown(mdText: string | null | undefined): string {
    const raw = String(mdText ?? '').replace(/\r\n/g, '\n').trim();
    if (!raw) return '<p class="md-paragraph">No notes provided.</p>';
    const lines = raw.split('\n');
    const parts: string[] = [];
    let inList = false;

    const closeList = () => {
      if (inList) {
        parts.push('</ul>');
        inList = false;
      }
    };

    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed) {
        closeList();
        continue;
      }
      const hMatch = trimmed.match(/^(#{1,4})\s+(.+)$/);
      if (hMatch) {
        closeList();
        parts.push('<div class="md-heading">' + this.formatInlineMd(hMatch[2]) + '</div>');
        continue;
      }
      const bMatch = trimmed.match(/^[-*+]\s+(.+)$/);
      if (bMatch) {
        if (!inList) {
          parts.push('<ul class="md-bullet-list">');
          inList = true;
        }
        parts.push('<li>' + this.formatInlineMd(bMatch[1]) + '</li>');
        continue;
      }
      closeList();
      parts.push('<p class="md-paragraph">' + this.formatInlineMd(trimmed) + '</p>');
    }

    closeList();
    return parts.join('');
  }

  insertMarkdownSnippet(snippet: string): void {
    const cur = String(this.state.changelogNotesInput() ?? '');
    const sep = cur.trim().length > 0 && !cur.endsWith('\n') ? '\n' : '';
    this.state.changelogNotesInput.set(cur + sep + snippet);
  }

  appendRichGitCommit(c: any): void {
    if (!c) return;
    const bt = String.fromCharCode(96);
    const sep = ' \u00b7 ';
    const hash = String(c.hash ?? '').trim();
    const subject = String(c.subject ?? '').trim();
    const author = String(c.author ?? '').trim();
    const date = String(c.date ?? '').trim();
    const stat = String(c.shortStat ?? '').trim();
    const bodyLines = String(c.body ?? '')
      .replace(/\r\n/g, '\n')
      .split('\n')
      .map((l: string) => l.replace(/^[-*+]\s*/, '').trim())
      .filter((l: string) => l.length > 0);

    const metaBits = [hash ? bt + hash + bt : '', author, date].filter(Boolean).join(sep);
    const linesOut: string[] = [];
    if (subject) {
      linesOut.push('- ' + subject + (metaBits ? ' (' + metaBits + ')' : ''));
    }
    for (const b of bodyLines) {
      linesOut.push('  - ' + b);
    }
    if (stat) {
      linesOut.push('  - Diff stats: ' + stat);
    }

    this.insertMarkdownSnippet(linesOut.join('\n'));
  }

  appendGitCommitToDraft = (c: any) => this.appendRichGitCommit(c);
  startEditChangelog = (e: any) => this.state.startEditChangelog(e);
  resetChangelogForm = () => this.state.resetChangelogForm();
  saveChangelogEntry = () => this.state.saveChangelogEntry();
  deleteChangelogEntry = (id: number) => this.state.deleteChangelogEntry(id);

  // History Filters, Selection & Exports
  // Delegated Clipboard & File Exports
  copySnippet(text: string, cellKey: string): void {
    if (!text) return;
    navigator.clipboard.writeText(text).then(() => {
      this.copiedCellKey.set(cellKey);
      setTimeout(() => {
        if (this.copiedCellKey() === cellKey) this.copiedCellKey.set(null);
      }, 1400);
    });
  }

  downloadClientReportPdf(clientOnly: boolean = true): void {
    const res = this.proofResult();
    if (!res) return;
    this.exporter.openPrintablePdfReport(res, {
      clientOnly,
      checkedTimestamp: this.activeProofTimestamp(),
      needClientOkCount: this.needClientOkCount(),
      fixedIssuesCount: this.fixedIssuesCount(),
      totalIssuesCount: this.totalIssuesCount(),
    });
  }

  copyClientEmail(): void {
    const res = this.proofResult();
    if (!res) return;
    this.exporter.copyClientApprovalEmail(res).then(() => {
      this.clientEmailCopied.set(true);
      setTimeout(() => this.clientEmailCopied.set(false), 2000);
    });
  }

  exportInDesignJsx(): void {
    const res = this.proofResult();
    if (!res) return;
    const { count } = this.exporter.downloadInDesignJsxScript(res);
    this.jsxExportFeedback.set(
      count > 0 ? `Downloaded .jsx (${count} rules)` : 'No unchecked fixes'
    );
    setTimeout(() => this.jsxExportFeedback.set(null), 2400);
  }

  copyAsText(): void {
    const res = this.proofResult();
    if (!res) return;
    this.exporter.copyProofAsText(res).then(() => {
      this.copySuccess.set(true);
      setTimeout(() => this.copySuccess.set(false), 1800);
    });
  }

  historyFilterUser = '';
  historyFilterMode = '';
  historyFilterClient = '';

  get distinctHistoryUsers(): string[] {
    const vals = (this.state.proofHistory() ?? []).map((x: any) => String(x?.createdByUser ?? '').trim()).filter(Boolean);
    return Array.from(new Set(vals)).sort();
  }

  get distinctHistoryModes(): string[] {
    const vals = (this.state.proofHistory() ?? []).map((x: any) => String(x?.mode ?? x?.proofMode ?? '').trim()).filter(Boolean);
    return Array.from(new Set(vals)).sort();
  }

  get distinctHistoryClients(): string[] {
    const vals = (this.state.proofHistory() ?? []).map((x: any) => String(x?.clientName ?? '').trim()).filter(Boolean);
    return Array.from(new Set(vals)).sort();
  }

  get visibleHistoryJobs(): any[] {
    const base = this.state.filteredHistoryEntries() ?? [];
    return base.filter((item: any) => {
      if (this.historyFilterUser && String(item?.createdByUser ?? '') !== this.historyFilterUser) return false;
      const modeVal = String(item?.mode ?? item?.proofMode ?? '');
      if (this.historyFilterMode && modeVal !== this.historyFilterMode) return false;
      if (this.historyFilterClient && String(item?.clientName ?? '') !== this.historyFilterClient) return false;
      return true;
    });
  }

  selectAllVisibleHistory(): void {
    const ids = this.visibleHistoryJobs.map((item: any) => String(item.id));
    this.state.selectedProofIds.set(ids);
  }

  clearHistorySelection(): void {
    this.state.selectedProofIds.set([]);
  }

  selectMyHistoryJobs(): void {
    const u = this.state.currentUser();
    if (!u) return;
    const ids = this.visibleHistoryJobs
      .filter((item: any) => {
        const creator = String(item?.createdByUser ?? '').trim();
        return creator === u.name || creator === u.id || creator === u.email;
      })
      .map((item: any) => String(item.id));
    this.state.selectedProofIds.set(ids);
  }

  openHistoryInWorkspace = (item: any, event?: Event): void => {
    event?.stopPropagation();
    this.selectHistoryItem(item);
    this.setView('workspace');
  };

  getHistoryDurationLabel(item: any): string | null {
    const startRaw = item?.createdAtUtc ?? item?.startedAtUtc;
    const endRaw = item?.completedAtUtc ?? item?.finishedAtUtc;
    if (!startRaw || !endRaw) return null;
    const startMs = new Date(startRaw).getTime();
    const endMs = new Date(endRaw).getTime();
    if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs < startMs) return null;
    const totalSecs = Math.round((endMs - startMs) / 1000);
    if (totalSecs < 60) return totalSecs + 's';
    const mins = Math.floor(totalSecs / 60);
    const secs = totalSecs % 60;
    return secs > 0 ? mins + 'm ' + secs + 's' : mins + 'm';
  }

  openHistorySettings = (item: any, event?: Event): void => {
    event?.stopPropagation();
    this.openJobSettingsModal(item);
  };

  exportSelectedHistoryCsv(): void {
    const selectedIds = this.state.selectedProofIds();
    const rows = selectedIds.length > 0
      ? this.visibleHistoryJobs.filter((item: any) => selectedIds.includes(String(item.id)))
      : this.visibleHistoryJobs;
    if (!rows.length) return;
    const headers = ['Id', 'Project', 'Client', 'JobNumber', 'Mode', 'CreatedBy', 'CreatedAtUtc', 'Status'];
    const escapeCsv = (v: any) => '"' + String(v ?? '').replace(/"/g, '""') + '"';
    const lines = [
      headers.join(','),
      ...rows.map((r: any) => [
        r.id,
        r.projectName || r.fileName || 'Untitled Proof',
        r.clientName || '',
        r.jobNumber || '',
        r.mode || r.proofMode || '',
        r.createdByUser || '',
        r.createdAtUtc || '',
        r.status || ''
      ].map(escapeCsv).join(','))
    ];
    const blob = new Blob([lines.join('\r\n')], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'proof-history-export.csv';
    a.click();
    URL.revokeObjectURL(url);
  }

  exportSelectedHistoryReport(): void {
    const selectedIds = this.state.selectedProofIds();
    const firstItem = selectedIds.length > 0
      ? this.visibleHistoryJobs.find((item: any) => selectedIds.includes(String(item.id)))
      : this.visibleHistoryJobs[0];
    if (firstItem) {
      this.selectHistoryItem(firstItem);
    }
    this.downloadClientReportPdf(false);
  }

  downloadCsv(): void {
    const res = this.proofResult();
    if (!res) return;
    this.exporter.downloadProofCsv(res);
  }

  downloadDashboardCsv(): void {
    this.exporter.downloadDashboardAnalyticsCsv(
      this.dashboardFilteredProofs(),
      this.state.toLocalDateString(new Date()),
      (inTok, outTok) => this.state.estimateTokensCostUsd(inTok, outTok)
    );
  }
}
