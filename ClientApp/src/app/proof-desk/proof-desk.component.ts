import { ChangelogModalComponent } from './changelog-modal.component';
import { formatGitCommitMarkdown, renderChangelogMarkdown } from './proof-desk-changelog.helpers';
/**
- ============================================================================
- FILE: src/app/proof-desk/proof-desk.component.ts
- PURPOSE: Thin UI Presentation Component for Proof Desk
-          Delegates state & API calls to ProofStateService and file exports to ExportService
- ============================================================================
 */

import { afterNextRender, Component, computed, effect, ElementRef, HostListener, inject, Injector, OnDestroy, OnInit, signal, viewChild } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { ProofStateService } from '../services/proof-state.service';
import { ExportService } from '../services/export.service';
import { AppUser, ChangelogCategory, ClaudeModelPricingTier, QueueJobItem, UserRole } from '../models/api-contracts';
import {
  ActiveShortcut,
  formatShortcutKeyLabel,
  isTypingInInput,
  resolveActiveShortcuts,
  ShortcutActionId,
  ShortcutCategory,
} from './shortcuts.config';

@Component({
  selector: 'app-proof-desk',
  standalone: true,
  imports: [ChangelogModalComponent, CommonModule, FormsModule],
  templateUrl: './proof-desk.component.html',
  styleUrl: './proof-desk.component.css',
})
export class ProofDeskComponent implements OnInit, OnDestroy {
  showBackToTop = signal(false);

  @HostListener('window:scroll')
  onWindowScroll(): void {
    const y = window.scrollY || window.pageYOffset || document.documentElement.scrollTop || 0;
    this.showBackToTop.set(y > 320);
  }

  scrollToTop(): void {
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }
  readonly state = inject(ProofStateService);
  private exporter = inject(ExportService);
  private elRef = inject(ElementRef);
  private injector = inject(Injector);
  private queueHistoryHeading = viewChild<ElementRef<HTMLHeadingElement>>('queueHistoryHeading');
  readonly Math = Math;
  readonly availableRoles: UserRole[] = ['Admin', 'Executive', 'Proofreader', 'Designer', 'Viewer'];
  readonly changelogCategories: ChangelogCategory[] = ['Feature', 'Improvement', 'Bug Fix', 'Infrastructure'];

  private analyticsRefreshTimer: ReturnType<typeof setInterval> | null = null;

  // Keyboard shortcut menu & active correction row index
  shortcutsModalOpen = signal<boolean>(false);
  customShortcutOverrides = signal<Partial<Record<ShortcutActionId, string[]>> | null>(null);
  activeShortcuts = computed<ActiveShortcut[]>(() =>
    resolveActiveShortcuts(this.customShortcutOverrides())
  );
  shortcutsByCategory = computed<{ category: ShortcutCategory; items: ActiveShortcut[] }[]>(() => {
    const order: ShortcutCategory[] = ['Navigation', 'Queue & Search', 'Corrections Sheet'];
    return order.map((category) => ({
      category,
      items: this.activeShortcuts().filter((s) => s.category === category),
    }));
  });
  activeCorrectionIndex = signal<number>(-1);
  activeCheckboxCol = signal<number>(0);
  formatKeyLabel = formatShortcutKeyLabel;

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
  sidebarCollapsed = this.state.sidebarCollapsed;
  sidebarPeekOpen = signal(false);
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
    const allOption = { value: '', label: 'All Users', roleTag: 'All', removed: false };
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
    if (!val) return 'All Users';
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
  pdfSizeMaxMb = this.state.pdfSizeMaxMb;
  pageCountMax = this.state.pageCountMax;
  updatePdfSizeMaxMb = (v: number) => this.state.updatePdfSizeMaxMb(v);
  updatePageCountMax = (v: number) => this.state.updatePageCountMax(v);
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
    this.state.setDashboardTimezone(tz);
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
  isExecutive = this.state.isExecutive;
  canViewDashboard = this.state.canViewDashboard;
  canRunProofs = this.state.canRunProofs;
  canEditCheckboxes = this.state.canEditCheckboxes;
  canDeleteProofs = this.state.canDeleteProofs;

  selectedFiles = this.state.selectedFiles;
  isDragging = this.state.isDragging;
  isLoading = this.state.isLoading;
  loadingStageIndex = this.state.loadingStageIndex;
  statusMessage = this.state.statusMessage;
  limitWarning = this.state.limitWarning;
  actionError = this.state.actionError;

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
  dashboardDailyProofs = this.state.dashboardDailyProofs;
  dashboardMaxDailyProofs = computed(() => this.dashboardDailyProofs().reduce((max, bar) => Math.max(max, bar.count), 1));
  dashboardIssueCategories = this.state.dashboardIssueCategories;
  dashboardAttention = this.state.dashboardAttention;
  retryingQueueIds = this.state.retryingQueueIds;

  constructor() {
    effect((onCleanup) => {
      if (this.activeView() === 'workspace') return;
      const updateClock = () => this.state.queueNow.set(Date.now());
      updateClock();
      const clock = setInterval(updateClock, 15_000);
      onCleanup(() => clearInterval(clock));
    });
  }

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
    this.state.loadHistory();
    this.state.fetchBackendQueue();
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

  
  @HostListener('document:mousemove', ['$event'])
  onPointerMove(ev: MouseEvent): void {
    if (!this.sidebarCollapsed()) {
      if (this.sidebarPeekOpen()) this.sidebarPeekOpen.set(false);
      return;
    }
    if (ev.clientX <= 16) {
      if (!this.sidebarPeekOpen()) this.sidebarPeekOpen.set(true);
    } else if (ev.clientX > 236 && this.sidebarPeekOpen()) {
      this.sidebarPeekOpen.set(false);
    }
  }

  toggleSidebar = () => { this.sidebarPeekOpen.set(false); this.state.toggleSidebar(); }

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
  retryQueueJob = (id: string, watchCompletion = true) => this.state.retryQueueJob(id, watchCompletion);
  isQueueJobRetryable = (job: QueueJobItem) => this.state.isQueueJobRetryable(job);
  getAttentionAge = (createdAtUtc: string) => this.state.getAttentionAge(createdAtUtc);
  isItemSaving = (section: string, index: number) => this.state.isItemSaving(section, index);
  openCompletedQueueProof = (job: any) => this.state.openCompletedQueueProof(job);
  selectHistoryItem = (item: any) => { this.activeCorrectionIndex.set(-1); this.activeCheckboxCol.set(0); this.state.selectHistoryItem(item); };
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

  renderChangelogMarkdown = (mdText: string | null | undefined): string => renderChangelogMarkdown(mdText);

  formatGitCommitForDraft = (c: any): string => formatGitCommitMarkdown(c);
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

  historyFilterUser = this.state.queueHistoryFilterUser;
  historyFilterMode = '';
  historyFilterClient = '';

  /** Opens the selected user's queue and full history without carrying over unrelated filters. */
  openUserProofs(user: string): void {
    this.queueFilterUser.set(user);
    this.queueFilterStatus.set('all');
    this.searchQuery.set('');
    this.historyFilterUser.set(user);
    this.historyFilterMode = '';
    this.historyFilterClient = '';
    this.historyPageSize.set(0);
    this.clearHistorySelection();
    this.setView('queue');
    this.state.loadHistory();
    afterNextRender(() => this.queueHistoryHeading()?.nativeElement.focus(), { injector: this.injector });
  }

  get distinctHistoryUsers(): string[] {
    const vals = this.state.proofHistory().map((item) => item.createdByUser).filter((user): user is string => !!user);
    const selected = this.historyFilterUser();
    if (selected) vals.push(selected);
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
    const jobs = this.filteredHistoryEntries().filter((item: any) => {
      const modeVal = String(item?.mode ?? item?.proofMode ?? '');
      if (this.historyFilterMode && modeVal !== this.historyFilterMode) return false;
      if (this.historyFilterClient && String(item?.clientName ?? '') !== this.historyFilterClient) return false;
      return true;
    });
    const size = this.historyPageSize();
    return size > 0 ? jobs.slice(0, size) : jobs;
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

  /**
   * Opens the workspace keyboard shortcuts modal and closes any open dropdowns.
   */
  openShortcutsModal(): void {
    this.closeAllDropdowns();
    this.shortcutsModalOpen.set(true);
  }

  /**
   * Closes the workspace keyboard shortcuts modal.
   */
  closeShortcutsModal(): void {
    this.shortcutsModalOpen.set(false);
  }

  /**
   * Returns true if any modal or dropdown overlay is currently open.
   */
  hasAnyOpenOverlay(): boolean {
    return Boolean(
      this.openDropdownId() ||
      this.shortcutsModalOpen() ||
      this.userSettingsModalOpen() ||
      this.isChangelogModalOpen() ||
      this.editingQueueJob()
    );
  }

  /**
   * Closes the highest-priority open modal or dropdown overlay.
   */
  closeTopmostOverlay(): void {
    if (this.openDropdownId()) {
      this.closeAllDropdowns();
      return;
    }
    if (this.shortcutsModalOpen()) {
      this.closeShortcutsModal();
      return;
    }
    if (this.userSettingsModalOpen()) {
      this.closeUserSettingsModal();
      return;
    }
    if (this.editingQueueJob()) {
      this.closeJobSettingsModal();
      return;
    }
    if (this.isChangelogModalOpen()) {
      this.closeChangelogModal();
    }
  }

  /**
   * Focuses the sidebar queue search input when on the workspace view.
   */
  focusQueueSearchInput(): void {
    if (this.activeView() !== 'workspace') {
      this.setView('workspace');
    }
    setTimeout(() => {
      const el = this.elRef.nativeElement.querySelector('#search') as HTMLInputElement | null;
      el?.focus();
      el?.select();
    });
  }

  /**
   * Syncs .shortcut-active-row and .shortcut-active-cell highlight classes onto the DOM table.
   */
  private syncShortcutHighlight(rows: HTMLElement[], rowIdx: number, colIdx: number): void {
    rows.forEach((row, rIdx) => {
      const isRowActive = rIdx === rowIdx;
      row.classList.toggle('shortcut-active-row', isRowActive);
      const checkCells = Array.from(row.querySelectorAll('td.col-check')) as HTMLElement[];
      checkCells.forEach((cell, cIdx) => {
        cell.classList.toggle('shortcut-active-cell', isRowActive && cIdx === colIdx);
      });
    });
  }

  /**
   * Steps selection up (-1) or down (+1) across visible correction rows in the active proof.
   */
  stepCorrectionRow(delta: 1 | -1): void {
    const res = this.proofResult();
    if (!res || this.activeView() !== 'workspace') return;
    const rows = Array.from(
      this.elRef.nativeElement.querySelectorAll('.corrections-table tbody tr')
    ) as HTMLElement[];
    if (rows.length === 0) return;

    const current = this.activeCorrectionIndex();
    const nextIdx =
      current < 0
        ? delta > 0
          ? 0
          : rows.length - 1
        : Math.max(0, Math.min(rows.length - 1, current + delta));

    const colIdx = Math.max(0, Math.min(2, this.activeCheckboxCol()));
    this.activeCorrectionIndex.set(nextIdx);
    this.activeCheckboxCol.set(colIdx);
    this.syncShortcutHighlight(rows, nextIdx, colIdx);
    rows[nextIdx]?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  }

  /**
   * Moves horizontal checkbox selection left (-1) or right (+1) across Done, Halluc., and Client.
   */
  stepCheckboxColumn(delta: 1 | -1): void {
    const res = this.proofResult();
    if (!res || this.activeView() !== 'workspace') return;
    const rows = Array.from(
      this.elRef.nativeElement.querySelectorAll('.corrections-table tbody tr')
    ) as HTMLElement[];
    if (rows.length === 0) return;

    const rowIdx = this.activeCorrectionIndex() < 0 ? 0 : Math.min(rows.length - 1, this.activeCorrectionIndex());
    const nextCol = Math.max(0, Math.min(2, this.activeCheckboxCol() + delta));
    this.activeCorrectionIndex.set(rowIdx);
    this.activeCheckboxCol.set(nextCol);
    this.syncShortcutHighlight(rows, rowIdx, nextCol);
  }

  /**
   * Clicks the checkbox input inside the currently highlighted row and column.
   */
  toggleHighlightedCheckbox(): void {
    const rowIdx = this.activeCorrectionIndex();
    if (rowIdx < 0 || this.activeView() !== 'workspace') return;
    const rows = Array.from(
      this.elRef.nativeElement.querySelectorAll('.corrections-table tbody tr')
    ) as HTMLElement[];
    const targetRow = rows[rowIdx];
    if (!targetRow) return;

    const checkCells = Array.from(targetRow.querySelectorAll('td.col-check')) as HTMLElement[];
    const targetInput = checkCells[this.activeCheckboxCol()]?.querySelector('input[type="checkbox"]') as HTMLInputElement | null;
    if (targetInput && !targetInput.disabled) {
      targetInput.click();
    }
  }

  /**
   * Global document keydown listener routing configured shortcuts while protecting text inputs.
   */
  @HostListener('document:keydown', ['$event'])
  onDocumentKeydown(event: KeyboardEvent): void {
    if (event.ctrlKey || event.metaKey || event.altKey) return;

    const closeKeys = this.activeShortcuts().find((s) => s.id === 'closeActiveModal')?.keys ?? ['Escape'];
    if (closeKeys.includes(event.key) && this.hasAnyOpenOverlay()) {
      event.preventDefault();
      this.closeTopmostOverlay();
      return;
    }

    if (isTypingInInput(event.target)) return;

    const openMenuKeys = this.activeShortcuts().find((s) => s.id === 'openShortcutsModal')?.keys ?? ['?'];
    if (openMenuKeys.includes(event.key)) {
      event.preventDefault();
      if (this.shortcutsModalOpen()) {
        this.closeShortcutsModal();
      } else {
        this.openShortcutsModal();
      }
      return;
    }

    const searchKeys = this.activeShortcuts().find((s) => s.id === 'focusQueueSearch')?.keys ?? ['/'];
    if (searchKeys.includes(event.key)) {
      event.preventDefault();
      this.focusQueueSearchInput();
      return;
    }

    const nextKeys = this.activeShortcuts().find((s) => s.id === 'nextCorrection')?.keys ?? ['j', 'ArrowDown'];
    if (nextKeys.includes(event.key)) {
      event.preventDefault();
      this.stepCorrectionRow(1);
      return;
    }

    const prevKeys = this.activeShortcuts().find((s) => s.id === 'prevCorrection')?.keys ?? ['k', 'ArrowUp'];
    if (prevKeys.includes(event.key)) {
      event.preventDefault();
      this.stepCorrectionRow(-1);
      return;
    }

    const prevColKeys = this.activeShortcuts().find((s) => s.id === 'prevCheckboxCol')?.keys ?? ['h', 'ArrowLeft'];
    if (prevColKeys.includes(event.key)) {
      event.preventDefault();
      this.stepCheckboxColumn(-1);
      return;
    }

    const nextColKeys = this.activeShortcuts().find((s) => s.id === 'nextCheckboxCol')?.keys ?? ['l', 'ArrowRight'];
    if (nextColKeys.includes(event.key)) {
      event.preventDefault();
      this.stepCheckboxColumn(1);
      return;
    }

    const toggleKeys = this.activeShortcuts().find((s) => s.id === 'toggleSelectedCheckbox')?.keys ?? [' ', 'Enter'];
    if (toggleKeys.includes(event.key) && this.activeCorrectionIndex() >= 0 && !this.hasAnyOpenOverlay()) {
      event.preventDefault();
      this.toggleHighlightedCheckbox();
    }
  }

  downloadDashboardCsv(): void {
    this.exporter.downloadDashboardAnalyticsCsv(
      this.dashboardFilteredProofs(),
      this.state.toLocalDateString(new Date()),
      (inTok, outTok) => this.state.estimateTokensCostUsd(inTok, outTok)
    );
  }
}
