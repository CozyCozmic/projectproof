import { ChangelogModalComponent } from './changelog-modal.component';
import { formatGitCommitMarkdown, renderChangelogMarkdown } from './proof-desk-changelog.helpers';
/**
- ============================================================================
- FILE: src/app/proof-desk/proof-desk.component.ts
- PURPOSE: Thin UI Presentation Component for Proof Desk
-          Delegates state & API calls to ProofStateService and file exports to ExportService
- ============================================================================
 */

import { afterNextRender, afterRenderEffect, Component, computed, DestroyRef, effect, ElementRef, HostListener, inject, Injector, OnDestroy, OnInit, signal, viewChild } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { firstValueFrom } from 'rxjs';
import { completionBadge, HistorySort, ProofStateService } from '../services/proof-state.service';
import { ExportService, SheetCopyFormat } from '../services/export.service';
import { AppUser, ChangelogCategory, ClaudeModelPricingTier, ProofSummary, QueueJobItem, ReviewItem, UserRole } from '../models/api-contracts';
import { ReorderMotionDirective } from './reorder-motion.directive';
import {
  ActiveShortcut,
  formatShortcutKeyLabel,
  isTypingInInput,
  resolveActiveShortcuts,
  ShortcutActionId,
  ShortcutCategory,
} from './shortcuts.config';

type HistoryFilterMenu = 'history-user' | 'history-type' | 'history-client' | 'history-size' | 'history-sort';
type SearchableMenu = 'history-export' | 'sheet-export' | 'copy-sheet' | HistoryFilterMenu;
type QueueHistoryEntry = ProofSummary & {
  fileName?: string;
  mode?: string;
  proofMode?: string;
  startedAtUtc?: string;
  completedAtUtc?: string;
  finishedAtUtc?: string;
};

interface MenuOption {
  id: string;
  label: string;
  description?: string;
  selected?: boolean;
  run: () => void;
}

const HISTORY_SORT_LABELS: Record<HistorySort, string> = {
  newest: 'Newest first',
  'completion-asc': 'Completion: low to high',
  'completion-desc': 'Completion: high to low',
  'remaining-desc': 'Most fixes remaining',
  'remaining-asc': 'Least fixes remaining',
};
const MOTION_PREFERENCE_KEY = 'pd_animations_enabled';

@Component({
  selector: 'app-proof-desk',
  standalone: true,
  imports: [ChangelogModalComponent, CommonModule, FormsModule, ReorderMotionDirective],
  templateUrl: './proof-desk.component.html',
  styleUrls: ['./proof-desk.component.css', './proof-desk.platinum.css'],
  host: { '[attr.data-theme]': 'theme()', '[class.motion-off]': '!animationsEnabled()' },
})
export class ProofDeskComponent implements OnInit, OnDestroy {
  showBackToTop = signal(false);

  @HostListener('window:scroll')
  onWindowScroll(): void {
    this.dismissTooltip();
    const y = window.scrollY || window.pageYOffset || document.documentElement.scrollTop || 0;
    this.showBackToTop.set(y > 320);
  }

  scrollToTop(): void {
    window.scrollTo({ top: 0, behavior: this.animationsEnabled() ? 'smooth' : 'auto' });
  }
  readonly state = inject(ProofStateService);
  private exporter = inject(ExportService);
  private elRef = inject(ElementRef);
  private injector = inject(Injector);
  private queueHistoryHeading = viewChild<ElementRef<HTMLHeadingElement>>('queueHistoryHeading');
  private proofSheetElement = viewChild<ElementRef<HTMLElement>>('proofSheet');
  private readonly reducedMotionQuery = window.matchMedia?.('(prefers-reduced-motion: reduce)');
  readonly prefersReducedMotion = signal(this.reducedMotionQuery?.matches ?? false);
  private readonly motionPreference = signal(localStorage.getItem(MOTION_PREFERENCE_KEY) !== 'false');
  readonly animationsEnabled = computed(() => this.motionPreference() && !this.prefersReducedMotion());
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
  private activeCorrectionRow: HTMLElement | null = null;
  activeCheckboxCol = signal<number>(0);
  formatKeyLabel = formatShortcutKeyLabel;

  // Ephemeral UI feedback signals
  copiedCellKey = signal<string | null>(null);
  private copyFeedbackTimer?: ReturnType<typeof setTimeout>;
  private copyAttempt = 0;
  jsxExportFeedback = signal<string | null>(null);
  private jsxExportFeedbackTimer?: ReturnType<typeof setTimeout>;
  clientEmailCopied = signal<boolean>(false);
  tooltip = signal<{ text: string; left: number; top: number; above: boolean } | null>(null);
  private tooltipTimer?: ReturnType<typeof setTimeout>;
  private tooltipTarget: HTMLElement | null = null;

  // Unified Dropdown Open & Search State
  openDropdownId = signal<string | null>(null);
  outputSearch = signal('');
  outputHighlight = signal(0);
  outputOffset = signal(0);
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
  hideResolved = this.state.hideResolved;
  isResettingCheckboxes = this.state.isResettingCheckboxes;
  canResetCheckboxes = this.state.canResetCheckboxes;

  users = this.state.users;
  newUserName = this.state.newUserName;
  newUserRole = this.state.newUserRole;
  activeUsers = this.state.activeUsers;
  currentUser = this.state.currentUser;

  // Per-User Settings Signals
  userSettingsModalOpen = this.state.userSettingsModalOpen;
  notificationsEnabled = this.state.notificationsEnabled;
  soundEnabled = this.state.soundEnabled;
  theme = this.state.theme;
  canSaveUserSettings = this.state.canSaveUserSettings;
  userSettingsSaving = this.state.userSettingsSaving;
  userSettingsError = this.state.userSettingsError;
  setTheme(value: string): void { this.state.previewTheme(value); }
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
  readonly dailyTokenNotice = computed(() => {
    const cap = this.state.maxTokensPerUser();
    if (cap <= 0 || this.state.isAdmin()) return { kind: 'unlimited', text: 'No Token Limit' };
    const used = this.currentUserTokensUsed();
    const usage = `${used.toLocaleString()} / ${cap.toLocaleString()} tokens today`;
    if (this.isCurrentUserOverTokenLimit()) return { kind: 'reached', text: `Daily token limit reached · ${usage}` };

    const percent = (used * 100) / cap;
    return percent >= 80
      ? { kind: 'near', text: `${Math.floor(percent)}% of your daily tokens used · ${usage}` }
      : null;
  });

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
  recentProofs = this.state.recentProofs;
  activeProofTimestamp = this.state.activeProofTimestamp;
  proofResult = this.state.proofResult;
  rawJsonDump = this.state.rawJsonDump;
  showRawOutput = this.state.showRawOutput;

  searchQuery = this.state.searchQuery;
  filteredHistory = this.state.filteredHistory;
  hideOtherUsersProofs = this.state.hideOtherUsersProofs;
  historyScope = this.state.historyScope;
  historyPageSize = this.state.historyPageSize;
  historySort = this.state.historySort;
  historyNeedsFixes = this.state.historyNeedsFixes;
  historySortLabel = computed(() => HISTORY_SORT_LABELS[this.historySort()]);
  completionBadge = completionBadge;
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
    const syncReducedMotion = (event: MediaQueryListEvent) => this.prefersReducedMotion.set(event.matches);
    this.reducedMotionQuery?.addEventListener('change', syncReducedMotion);
    inject(DestroyRef).onDestroy(() => this.reducedMotionQuery?.removeEventListener('change', syncReducedMotion));

    // Opening another saved proof can reuse the sheet DOM; animate the swap without remounting it.
    let previousSheet: HTMLElement | undefined;
    let previousProofId: string | null = null;
    afterRenderEffect({
      write: (onCleanup) => {
        const sheet = this.proofSheetElement()?.nativeElement;
        const proofId = this.activeProofId();
        const swapped = sheet && sheet === previousSheet && proofId && proofId !== previousProofId;
        previousSheet = sheet;
        previousProofId = proofId;
        if (this.animationsEnabled() && swapped && typeof sheet.animate === 'function') {
          const animation = sheet.animate(
            [{ opacity: 0, translate: '0 8px' }, { opacity: 1, translate: '0 0' }],
            { duration: 210, easing: 'cubic-bezier(0.22, 1, 0.36, 1)' },
          );
          onCleanup(() => animation.cancel());
        }
      },
    });

    effect((onCleanup) => {
      const updateClock = () => this.state.queueNow.set(Date.now());
      updateClock();
      const clock = setInterval(updateClock, 15_000);
      onCleanup(() => clearInterval(clock));
    });
    effect(() => {
      if (this.proofResult()) return;
      this.copyAttempt++;
      this.copiedCellKey.set(null);
      this.clientEmailCopied.set(false);
      this.jsxExportFeedback.set(null);
      this.activeCorrectionRow = null;
      this.activeCheckboxCol.set(0);
      const menu = this.openDropdownId();
      if (menu === 'sheet-export' || menu === 'copy-sheet') this.closeAllDropdowns();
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
    this.copyAttempt++;
    clearTimeout(this.copyFeedbackTimer);
    clearTimeout(this.jsxExportFeedbackTimer);
    this.dismissTooltip();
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

  setAnimationsEnabled(enabled: boolean): void {
    this.motionPreference.set(enabled);
    localStorage.setItem(MOTION_PREFERENCE_KEY, String(enabled));
  }

  closeUserSettingsModal(): void {
    this.state.closeUserSettings();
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
    this.dismissTooltip();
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
    this.outputSearch.set('');
    this.outputHighlight.set(0);
    this.outputOffset.set(0);
  }

  // History filters and export actions share the searchable combobox and keyboard behavior.
  menuOptions(menu: SearchableMenu): MenuOption[] {
    let options: MenuOption[];
    if (menu === 'history-export') {
      const rows = this.historyExportRows;
      const first = rows[0];
      if (!first) return [];
      options = [
        {
          id: 'csv', label: 'History CSV (Excel)',
          description: `${rows.length} ${rows.length === 1 ? 'row' : 'rows'} · ${this.selectedProofIds().length ? 'Selected' : 'Visible'} history`,
          run: () => this.exportSelectedHistoryCsv(rows),
        },
        {
          id: 'pdf', label: 'Proof report (PDF)',
          description: first.projectName || first.fileName || `Job #${first.jobNumber || 'N/A'}`,
          run: () => void this.exportHistoryReport(first),
        },
      ];
    } else if (menu === 'sheet-export') {
      options = [
        { id: 'client-pdf', label: 'Client report (PDF)', description: 'Open the printable client report.', run: () => this.downloadClientReportPdf(true) },
        { id: 'full-pdf', label: 'Download PDF', description: 'Print or save the full corrections sheet as PDF.', run: () => this.downloadClientReportPdf(false) },
        { id: 'indesign', label: 'Export InDesign (.jsx)', description: 'Download a find-and-replace script for unchecked Must Fix items.', run: () => this.exportInDesignJsx() },
        { id: 'csv', label: 'Download CSV', description: 'Download all corrections and their checkbox states as CSV.', run: () => this.downloadCsv() },
      ];
    } else if (menu === 'copy-sheet') {
      const formats: [SheetCopyFormat, string, string][] = [
        ['text', 'Plain Text', 'Full corrections and notes for email or text'],
        ['markdown', 'Markdown checklist', 'Task list with Done boxes'],
        ['slack', 'Slack', 'Compact bullet list for Slack'],
        ['teams', 'Teams', 'Compact bullet list for Microsoft Teams'],
      ];
      options = formats.map(([id, label, description]) => ({
        id, label, description, run: () => this.copySheet(id),
      }));
    } else {
      options = this.historyFilterOptions(menu);
    }
    const query = this.outputSearch().trim().toLowerCase();
    return options.filter(({ label, description }) => `${label} ${description ?? ''}`.toLowerCase().includes(query));
  }

  private historyFilterOptions(menu: HistoryFilterMenu): MenuOption[] {
    switch (menu) {
      case 'history-user':
        return this.historyChoices(this.distinctHistoryUsers, this.historyFilterUser(), 'All Users',
          (value) => this.historyFilterUser.set(value));
      case 'history-type':
        return this.historyChoices(this.distinctHistoryModes, this.historyFilterMode, 'All Job Types',
          (value) => this.historyFilterMode = value);
      case 'history-client':
        return this.historyChoices(this.distinctHistoryClients, this.historyFilterClient, 'All Clients',
          (value) => this.historyFilterClient = value);
      case 'history-size':
        return [10, 20, 50, 0].map((size) => ({
          id: String(size), label: size ? String(size) : 'All', selected: this.historyPageSize() === size,
          run: () => this.historyPageSize.set(size),
        }));
      case 'history-sort':
        return (Object.keys(HISTORY_SORT_LABELS) as HistorySort[]).map((sort) => ({
          id: sort, label: HISTORY_SORT_LABELS[sort], selected: this.historySort() === sort,
          run: () => this.historySort.set(sort),
        }));
    }
  }

  private historyChoices(values: string[], selected: string, allLabel: string, choose: (value: string) => void): MenuOption[] {
    return ['', ...values].map((value) => ({
      id: value, label: value || allLabel, selected: selected === value, run: () => choose(value),
    }));
  }

  openSearchableMenu(menu: SearchableMenu): void {
    const wasOpen = this.openDropdownId() === menu;
    this.closeAllDropdowns();
    if (wasOpen) return;
    this.outputHighlight.set(Math.max(0, this.menuOptions(menu).findIndex((option) => option.selected)));
    this.openDropdown(menu);
    afterNextRender(() => {
      if (this.openDropdownId() !== menu) return;
      this.fitOutputMenu();
      this.outputElement(`${menu}-search`)?.focus();
    }, { injector: this.injector });
  }

  @HostListener('window:resize')
  fitOutputMenu(): void {
    const menu = this.openDropdownId();
    if (!menu) return;
    const popup: HTMLElement | null = this.elRef.nativeElement.querySelector('.output-menu');
    if (!popup) return;
    const trigger = this.outputElement(`${menu}-trigger`);
    if (!trigger) return;
    const left = trigger.getBoundingClientRect().left;
    const lastUsableLeft = window.innerWidth - popup.offsetWidth - 8;
    this.outputOffset.set(Math.max(8, Math.min(left, lastUsableLeft)) - left);
  }

  private outputElement(id: string): HTMLElement | null {
    return this.elRef.nativeElement.querySelector(`#${id}`);
  }

  chooseOutput(menu: SearchableMenu, option?: MenuOption): void {
    this.closeAllDropdowns();
    this.outputElement(`${menu}-trigger`)?.focus();
    this.dismissTooltip();
    option?.run();
  }

  onOutputKeydown(event: KeyboardEvent, menu: SearchableMenu, options: MenuOption[]): void {
    const { key } = event;
    if (!['ArrowDown', 'ArrowUp', 'Enter', 'Escape'].includes(key)) return;
    event.preventDefault();
    event.stopPropagation();
    if (key === 'Escape') {
      this.chooseOutput(menu);
    } else if (key === 'Enter') {
      const option = options[this.outputHighlight()];
      if (option) this.chooseOutput(menu, option);
    } else if (options.length) {
      const offset = key === 'ArrowDown' ? 1 : -1;
      const index = (this.outputHighlight() + offset + options.length) % options.length;
      this.outputHighlight.set(index);
      this.outputElement(`${menu}-option-${index}`)?.scrollIntoView?.({ block: 'nearest' });
    }
  }

  onOutputFocusOut(event: FocusEvent, menu: SearchableMenu): void {
    const staysInside = event.relatedTarget instanceof Node &&
      (event.currentTarget as HTMLElement).contains(event.relatedTarget);
    if (this.openDropdownId() === menu && !staysInside) {
      this.closeAllDropdowns();
    }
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
    this.dismissTooltip();
    if (!this.openDropdownId()) return;
    const target = event.target as HTMLElement;
    if (!target.closest('.custom-combobox')) {
      this.closeAllDropdowns();
    }
  }

  @HostListener('pointerover', ['$event'])
  @HostListener('focusin', ['$event'])
  showTooltip(event: Event): void {
    const target = (event.target as Element).closest<HTMLElement>('[data-tooltip]');
    if (!target?.dataset['tooltip'] || target === this.tooltipTarget || target.getAttribute('aria-expanded') === 'true') return;
    this.dismissTooltip();
    this.tooltipTarget = target;
    const view = this.activeView();
    this.tooltipTimer = setTimeout(() => {
      const text = target.dataset['tooltip'];
      if (!target.isConnected || this.activeView() !== view || !text) {
        this.dismissTooltip();
        return;
      }
      const bounds = target.getBoundingClientRect();
      const above = bounds.top > 72;
      this.tooltip.set({
        text,
        left: bounds.left + bounds.width / 2,
        top: above ? bounds.top - 6 : bounds.bottom + 6,
        above,
      });
    }, 500);
  }

  @HostListener('pointerout', ['$event'])
  @HostListener('focusout', ['$event'])
  hideTooltip(event: MouseEvent | FocusEvent): void {
    const target = (event.target as Element).closest('[data-tooltip]');
    if (target && target === this.tooltipTarget && !(event.relatedTarget instanceof Node && target.contains(event.relatedTarget))) {
      this.dismissTooltip();
    }
  }

  private dismissTooltip(): void {
    clearTimeout(this.tooltipTimer);
    this.tooltipTarget = null;
    this.tooltip.set(null);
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
    this.dismissTooltip();
    this.closeAllDropdowns();
    this.state.setView(view);
  };
  setMode = (mode: any) => this.state.setMode(mode);
  toggleFilter = (f: any) => this.state.toggleFilter(f);
  matchesRowFilter = (item: ReviewItem) => this.state.matchesRowFilter(item);
  toggleHideResolved = () => this.state.toggleHideResolved();
  sectionHasVisibleRows(items: ReviewItem[]): boolean {
    return items.some(this.matchesRowFilter);
  }

  resetCheckboxes(): void {
    const proof = this.proofResult();
    if (!proof || !this.canResetCheckboxes()) return;
    if (window.confirm(`Reset all checkboxes for ${proof.project} (Job #${proof.job})?\n\nThis clears Done, Hallucinated, and Send to Client for the whole proof, including hidden rows.`)) {
      void this.state.resetCheckboxes();
    }
  }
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
  selectHistoryItem = (item: ProofSummary) => {
    this.activeCorrectionRow = null;
    this.activeCheckboxCol.set(0);
    this.state.selectHistoryItem(item);
  };
  toggleCheckbox = (sec: 'mustFix' | 'consistency', idx: number, box: 'check1' | 'check2' | 'check3') =>
    this.state.toggleCheckbox(sec, idx, box);
  deleteCurrentProof = () => this.state.deleteCurrentProof();
  clearSheet(): void {
    this.dismissTooltip();
    this.state.clearSheet();
    afterNextRender(() => this.elRef.nativeElement.querySelector('.instructions h2')?.focus(), {
      injector: this.injector,
    });
  }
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
    void this.copyWithFeedback(cellKey, () => navigator.clipboard.writeText(text));
  }

  private async copyWithFeedback(key: string, write: () => Promise<void>): Promise<void> {
    const attempt = ++this.copyAttempt;
    clearTimeout(this.copyFeedbackTimer);
    this.copiedCellKey.set(null);
    try {
      await write();
      if (attempt !== this.copyAttempt) return;
      this.copiedCellKey.set(key);
      this.copyFeedbackTimer = setTimeout(() => this.copiedCellKey.set(null), 1800);
    } catch {
      if (attempt === this.copyAttempt) {
        this.actionError.set('Could not copy to the clipboard. Check your browser’s clipboard permissions and try again.');
      }
    }
  }

  copyCorrection(section: 'mustFix' | 'consistency', index: number): void {
    const result = this.proofResult();
    if (!result) return;
    void this.copyWithFeedback(`${section}-row-${index}`, () => this.exporter.copyCorrectionRow(result, section, index));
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
    clearTimeout(this.jsxExportFeedbackTimer);
    this.jsxExportFeedbackTimer = setTimeout(() => this.jsxExportFeedback.set(null), 2400);
  }

  copySheet(format: SheetCopyFormat): void {
    const res = this.proofResult();
    if (!res) return;
    void this.copyWithFeedback('sheet', () => this.exporter.copyProofSheet(res, format));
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
    this.historyNeedsFixes.set(false);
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

  get visibleHistoryJobs(): QueueHistoryEntry[] {
    const entries: QueueHistoryEntry[] = this.filteredHistoryEntries();
    const jobs = entries.filter((item) => {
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

  openHistorySettings = (item: ProofSummary, event?: Event): void => {
    event?.stopPropagation();
    this.closeAllDropdowns();
    this.state.openHistorySettings(item);
  };

  get historyExportRows(): QueueHistoryEntry[] {
    const ids = this.selectedProofIds();
    const rows = this.visibleHistoryJobs;
    return ids.length ? rows.filter((item) => ids.includes(String(item.id))) : rows;
  }

  exportSelectedHistoryCsv(rows = this.historyExportRows): void {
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

  private async exportHistoryReport(item: ProofSummary): Promise<void> {
    // Reserve the print tab during the click, before the request loses browser user activation.
    const printTab = window.open('', '_blank');
    if (!printTab) {
      this.actionError.set('Allow pop-ups to open the printable PDF report.');
      return;
    }
    printTab.opener = null;
    printTab.document.body.textContent = 'Loading proof report…';
    try {
      const { result, timestamp } = await firstValueFrom(this.state.readSavedProof(item.id, item.createdAtUtc));
      if (printTab.closed) return;
      const rows = [...result.mustFix, ...result.consistency];
      this.exporter.openPrintablePdfReport(result, {
        clientOnly: false,
        checkedTimestamp: timestamp,
        totalIssuesCount: rows.length,
        fixedIssuesCount: rows.filter((row) => row.check1).length,
        needClientOkCount: rows.filter((row) => row.confirm || row.check3).length,
      }, printTab);
    } catch {
      printTab.close();
      this.actionError.set('Could not load the selected proof for PDF export.');
    }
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

  /** Keeps focus with the highlight, even when saving temporarily disables the checkbox. */
  private focusShortcutCell(rows: HTMLElement[], rowIdx: number, colIdx: number): void {
    this.activeCorrectionRow = rows[rowIdx];
    this.activeCheckboxCol.set(colIdx);
    rows.forEach((row, rIdx) => {
      const isRowActive = rIdx === rowIdx;
      row.classList.toggle('shortcut-active-row', isRowActive);
      const checkCells = row.querySelectorAll<HTMLElement>('td.col-check');
      checkCells.forEach((cell, cIdx) => {
        const active = isRowActive && cIdx === colIdx;
        cell.classList.toggle('shortcut-active-cell', active);
        if (active) {
          cell.tabIndex = -1;
          cell.focus({ preventScroll: true });
        }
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

    const current = this.activeCorrectionRow ? rows.indexOf(this.activeCorrectionRow) : -1;
    const nextIdx =
      current < 0
        ? delta > 0
          ? 0
          : rows.length - 1
        : Math.max(0, Math.min(rows.length - 1, current + delta));

    const colIdx = Math.max(0, Math.min(2, this.activeCheckboxCol()));
    this.focusShortcutCell(rows, nextIdx, colIdx);
    rows[nextIdx]?.scrollIntoView?.({ block: 'nearest', behavior: this.animationsEnabled() ? 'smooth' : 'auto' });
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

    const rowIdx = this.activeCorrectionRow ? Math.max(0, rows.indexOf(this.activeCorrectionRow)) : 0;
    const nextCol = Math.max(0, Math.min(2, this.activeCheckboxCol() + delta));
    this.focusShortcutCell(rows, rowIdx, nextCol);
  }

  /**
   * Clicks the checkbox input inside the currently highlighted row and column.
   */
  toggleHighlightedCheckbox(): void {
    const targetRow = this.activeCorrectionRow;
    if (this.activeView() !== 'workspace' || !targetRow?.isConnected) return;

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
    if (event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey) return;

    const closeKeys = this.activeShortcuts().find((s) => s.id === 'closeActiveModal')?.keys ?? ['Escape'];
    if (closeKeys.includes(event.key) && this.hasAnyOpenOverlay()) {
      event.preventDefault();
      this.closeTopmostOverlay();
      return;
    }

    if (event.key === 'Escape') this.dismissTooltip();
    const target = event.target instanceof Element ? event.target : null;
    const correctionCheckbox = target?.matches('.corrections-table input.team-checkbox');
    if ((isTypingInInput(event.target) && !correctionCheckbox) || this.openDropdownId()) return;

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

    if (this.hasAnyOpenOverlay()) return;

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
    if (toggleKeys.includes(event.key) && this.activeCorrectionRow?.isConnected &&
        !target?.closest('button, input, select, a, textarea')) {
      event.preventDefault();
      if (!event.repeat) this.toggleHighlightedCheckbox();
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
