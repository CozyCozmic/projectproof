/**
 * ============================================================================
 * FILE: src/app/proof-desk/proof-desk.component.ts
 * PURPOSE: Persistent Proof Desk App Shell
 *          Renders the collapsible MENU sidebar, header user switcher, global
 *          modals (User Settings, Shortcuts, Changelog), tooltips, and <router-outlet>
 *          while delegating shared state & API work to ProofStateService.
 * ============================================================================
 */

import { CommonModule } from '@angular/common';
import { Component, computed, DestroyRef, ElementRef, HostListener, inject, OnDestroy, OnInit, signal, ViewEncapsulation } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { FormsModule } from '@angular/forms';
import { NavigationEnd, Router, RouterOutlet } from '@angular/router';
import { filter } from 'rxjs';
import { AppUser } from '../models/api-contracts';
import { ProofStateService } from '../services/proof-state.service';
import { ChangelogModalComponent } from './changelog-modal.component';
import { PROOF_MODE_OPTIONS } from './proof-desk.constants';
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
  encapsulation: ViewEncapsulation.None,
  imports: [ChangelogModalComponent, CommonModule, FormsModule, RouterOutlet],
  templateUrl: './proof-desk.component.html',
  styleUrls: ['./proof-desk.component.css', './proof-desk.platinum.css'],
  host: { '[attr.data-theme]': 'theme()', '[class.motion-off]': '!animationsEnabled()' },
})
export class ProofDeskComponent implements OnInit, OnDestroy {
  readonly state = inject(ProofStateService);
  private router = inject(Router);
  private elRef = inject(ElementRef);
  private destroyRef = inject(DestroyRef);

  readonly Math = Math;
  readonly formatKeyLabel = formatShortcutKeyLabel;
  readonly proofModeOptions = PROOF_MODE_OPTIONS;

  // ==========================================================================
  // SHELL UI & ACCESSIBILITY SIGNALS
  // ==========================================================================
  showBackToTop = signal(false);
  sidebarPeekOpen = signal(false);
  tooltip = signal<{ text: string; left: number; top: number; above: boolean } | null>(null);
  private tooltipTimer?: ReturnType<typeof setTimeout>;
  private tooltipTarget: HTMLElement | null = null;
  private clockTimer?: ReturnType<typeof setInterval>;

  // Header & User Settings Combobox State
  userSearchQuery = signal<string>('');
  highlightedUserIdx = signal<number>(0);
  timezoneSearchQuery = signal<string>('');
  highlightedTimezoneIdx = signal<number>(0);
  modeSearchQuery = signal<string>('');
  highlightedModeIdx = signal<number>(0);

  // Keyboard shortcuts legend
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

  // ==========================================================================
  // EXPOSED STATE SIGNALS FOR SHELL TEMPLATE BINDING
  // ==========================================================================
  activeView = this.state.activeView;
  sidebarCollapsed = this.state.sidebarCollapsed;
  openDropdownId = this.state.openDropdownId;
  shortcutsModalOpen = this.state.shortcutsModalOpen;
  prefersReducedMotion = this.state.prefersReducedMotion;
  animationsEnabled = this.state.animationsEnabled;

  activeUsers = this.state.activeUsers;
  currentUser = this.state.currentUser;
  activeQueueCount = this.state.activeQueueCount;
  canViewDashboard = this.state.canViewDashboard;
  isAdmin = this.state.isAdmin;
  actionError = this.state.actionError;

  userSettingsModalOpen = this.state.userSettingsModalOpen;
  notificationsEnabled = this.state.notificationsEnabled;
  soundEnabled = this.state.soundEnabled;
  hideOtherUsersProofs = this.state.hideOtherUsersProofs;
  theme = this.state.theme;
  canSaveUserSettings = this.state.canSaveUserSettings;
  userSettingsSaving = this.state.userSettingsSaving;
  userSettingsError = this.state.userSettingsError;
  timezoneId = this.state.timezoneId;
  defaultProofMode = this.state.defaultProofMode;
  currentUserTokensUsed = this.state.currentUserTokensUsed;
  maxTokensPerUser = this.state.maxTokensPerUser;
  isCurrentUserOverTokenLimit = this.state.isCurrentUserOverTokenLimit;

  changelogEntries = this.state.changelogEntries;
  isChangelogModalOpen = this.state.isChangelogModalOpen;
  hasUnreadChangelog = this.state.hasUnreadChangelog;

  readonly allTimezones: string[] = (() => {
    try {
      const supported = (Intl as any).supportedValuesOf?.('timeZone');
      if (Array.isArray(supported) && supported.length > 0) return supported;
    } catch {}
    return [
      'America/New_York',
      'America/Chicago',
      'America/Denver',
      'America/Los_Angeles',
      'America/Phoenix',
      'America/Toronto',
      'Europe/London',
      'Europe/Berlin',
      'Asia/Tokyo',
      'UTC',
    ];
  })();

  filteredActiveUsers = computed(() => {
    const q = this.userSearchQuery().trim().toLowerCase();
    const list = this.activeUsers();
    if (!q) return list;
    return list.filter(
      (u) => u.name.toLowerCase().includes(q) || u.role.toLowerCase().includes(q)
    );
  });

  filteredTimezones = computed(() => {
    const q = this.timezoneSearchQuery().trim().toLowerCase();
    if (!q) return this.allTimezones.slice(0, 80);
    return this.allTimezones.filter((tz) => tz.toLowerCase().includes(q)).slice(0, 80);
  });

  filteredProofModes = computed(() => {
    const q = this.modeSearchQuery().trim().toLowerCase();
    if (!q) return this.proofModeOptions;
    return this.proofModeOptions.filter(
      (m) => m.label.toLowerCase().includes(q) || m.value.toLowerCase().includes(q)
    );
  });

  selectedProofModeLabel = computed(() => {
    const current = this.defaultProofMode();
    return this.proofModeOptions.find((m) => m.value === current)?.label ?? 'Standard proof';
  });

  constructor() {
    this.router.events
      .pipe(
        filter((e): e is NavigationEnd => e instanceof NavigationEnd),
        takeUntilDestroyed(this.destroyRef)
      )
      .subscribe((e) => {
        this.state.syncViewFromUrl(e.urlAfterRedirects);
      });
  }

  ngOnInit(): void {
    this.state.init();
    this.state.syncViewFromUrl(this.router.url);
    this.state.queueNow.set(Date.now());
    this.clockTimer = setInterval(() => this.state.queueNow.set(Date.now()), 15_000);
  }

  ngOnDestroy(): void {
    clearInterval(this.clockTimer);
    this.dismissTooltip();
    this.state.destroy();
  }

  // ==========================================================================
  // NAVIGATION & SIDEBAR ACTIONS
  // ==========================================================================
  toggleSidebar(): void {
    this.sidebarPeekOpen.set(false);
    this.state.toggleSidebar();
  }

  setView(view: 'home' | 'workspace' | 'queue' | 'dashboard'): void {
    this.dismissTooltip();
    this.closeAllDropdowns();
    this.state.setView(view);
  }

  @HostListener('window:scroll')
  onWindowScroll(): void {
    this.dismissTooltip();
    const y = window.scrollY || window.pageYOffset || document.documentElement.scrollTop || 0;
    this.showBackToTop.set(y > 320);
  }

  scrollToTop(): void {
    window.scrollTo({ top: 0, behavior: this.animationsEnabled() ? 'smooth' : 'auto' });
  }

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

  // ==========================================================================
  // USER SETTINGS, CHANGELOG & SHORTCUTS MODALS
  // ==========================================================================
  openUserSettingsModal(): void {
    this.closeAllDropdowns();
    this.state.loadUserSettings();
    this.userSettingsModalOpen.set(true);
  }

  closeUserSettingsModal(): void {
    this.state.closeUserSettings();
  }

  saveUserSettings(): void {
    this.state.saveUserSettings();
  }

  setTheme(value: string): void {
    this.state.previewTheme(value);
  }

  setAnimationsEnabled(enabled: boolean): void {
    this.state.setAnimationsEnabled(enabled);
  }

  openChangelogModal = () => this.state.openChangelogModal();
  closeChangelogModal = () => this.state.closeChangelogModal();

  openShortcutsModal(): void {
    this.closeAllDropdowns();
    this.shortcutsModalOpen.set(true);
  }

  closeShortcutsModal(): void {
    this.shortcutsModalOpen.set(false);
  }

  // ==========================================================================
  // DROPDOWN & COMBOBOX HANDLERS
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
  }

  closeAllDropdowns(): void {
    this.openDropdownId.set(null);
    this.userSearchQuery.set('');
    this.timezoneSearchQuery.set('');
    this.modeSearchQuery.set('');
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

  // ==========================================================================
  // TOOLTIPS & GLOBAL OVERLAY SHORTCUTS
  // ==========================================================================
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

  hasAnyOpenOverlay(): boolean {
    return Boolean(
      this.openDropdownId() ||
      this.shortcutsModalOpen() ||
      this.state.uploadModalOpen() ||
      this.userSettingsModalOpen() ||
      this.isChangelogModalOpen() ||
      this.state.editingQueueJob()
    );
  }

  closeTopmostOverlay(): void {
    if (this.openDropdownId()) {
      this.closeAllDropdowns();
      return;
    }
    if (this.shortcutsModalOpen()) {
      this.closeShortcutsModal();
      return;
    }
    if (this.state.uploadModalOpen()) {
      this.state.uploadModalOpen.set(false);
      return;
    }
    if (this.userSettingsModalOpen()) {
      this.closeUserSettingsModal();
      return;
    }
    if (this.state.editingQueueJob()) {
      this.state.closeJobSettingsModal();
      return;
    }
    if (this.isChangelogModalOpen()) {
      this.closeChangelogModal();
    }
  }

  focusQueueSearchInput(): void {
    const existing = this.elRef.nativeElement.querySelector('#search') as HTMLInputElement | null;
    if (existing) {
      existing.focus();
      existing.select();
      return;
    }
    this.setView('queue');
    setTimeout(() => {
      const el = this.elRef.nativeElement.querySelector('#search') as HTMLInputElement | null;
      el?.focus();
      el?.select();
    });
  }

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
    }
  }
}
