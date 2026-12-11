// PURPOSE: Queue/History route (/proof-queue) managing worker queue jobs, saved proof history filters, exports, and job settings.
import { CommonModule } from '@angular/common';
import { afterNextRender, Component, computed, ElementRef, HostListener, inject, Injector, signal, viewChild } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { firstValueFrom } from 'rxjs';
import { AppUser, ProofSummary } from '../models/api-contracts';
import { formatProofModeLabel, HISTORY_SORT_LABELS, MenuOption, normalizeProofModeKey } from '../proof-desk/proof-desk.constants';
import { ReorderMotionDirective } from '../proof-desk/reorder-motion.directive';
import { ExportService } from '../services/export.service';
import { completionBadge, HistorySort, ProofStateService } from '../services/proof-state.service';

type HistoryFilterMenu = 'history-user' | 'history-type' | 'history-client' | 'history-size' | 'history-sort';
type QueueSearchableMenu = 'history-export' | HistoryFilterMenu;
type QueueHistoryEntry = ProofSummary & {
  fileName?: string;
  mode?: string;
  proofMode?: string;
  startedAtUtc?: string;
  completedAtUtc?: string;
  finishedAtUtc?: string;
};

@Component({
  selector: 'app-proof-queue',
  standalone: true,
  imports: [CommonModule, FormsModule, ReorderMotionDirective],
  templateUrl: './proof-queue.component.html',
})
export class ProofQueueComponent {
  readonly state = inject(ProofStateService);
  private exporter = inject(ExportService);
  private elRef = inject(ElementRef);
  private injector = inject(Injector);
  private queueHistoryHeading = viewChild<ElementRef<HTMLHeadingElement>>('queueHistoryHeading');

  readonly completionBadge = completionBadge;
  readonly modeLabel = formatProofModeLabel;
  readonly modeKey = normalizeProofModeKey;
  readonly historySortLabel = computed(() => HISTORY_SORT_LABELS[this.state.historySort()]);
  readonly historyFilterUser = this.state.queueHistoryFilterUser;

  historyFilterMode = '';
  historyFilterClient = '';

  queueUserSearchQuery = signal('');
  highlightedQueueUserIdx = signal(0);
  reassignSearchQuery = signal('');
  highlightedReassignIdx = signal(0);

  outputSearch = signal('');
  outputHighlight = signal(0);
  outputOffset = signal(0);

  readonly filteredQueueFilterOptions = computed(() => {
    const q = this.queueUserSearchQuery().trim().toLowerCase();
    const allOption = { value: '', label: 'All Users', roleTag: 'All', removed: false };
    const options = this.state.queueUserFilterOptions().map((opt) => {
      const matchedUser = this.state.users().find((u) => u.name === opt.value);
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

  readonly selectedQueueFilterDisplay = computed(() => {
    const val = this.state.queueFilterUser();
    if (!val) return 'All Users';
    const match = this.state.queueUserFilterOptions().find((o) => o.value === val);
    return match ? match.label : val;
  });

  readonly filteredReassignUsers = computed(() => {
    const q = this.reassignSearchQuery().trim().toLowerCase();
    const list = this.state.activeUsers();
    if (!q) return list;
    return list.filter(
      (u) => u.name.toLowerCase().includes(q) || u.role.toLowerCase().includes(q)
    );
  });

  readonly selectedReassignUserDisplay = computed(() => {
    const targetId = this.state.reassignTargetUserId();
    const match = this.state.activeUsers().find((u) => u.id === targetId);
    return match ? `${match.name} (${match.role})` : 'Select active user...';
  });

  openDropdown(id: string): void {
    this.state.openDropdownId.set(id);
    if (id === 'queue-user') this.highlightedQueueUserIdx.set(0);
    if (id === 'reassign-user') this.highlightedReassignIdx.set(0);
  }

  toggleDropdown(id: string): void {
    if (this.state.openDropdownId() === id) {
      this.closeAllDropdowns();
    } else {
      this.openDropdown(id);
    }
  }

  closeAllDropdowns(): void {
    this.state.openDropdownId.set(null);
    this.queueUserSearchQuery.set('');
    this.reassignSearchQuery.set('');
    this.outputSearch.set('');
    this.outputHighlight.set(0);
    this.outputOffset.set(0);
  }

  onQueueUserSearch(value: string): void {
    this.queueUserSearchQuery.set(value);
    this.openDropdown('queue-user');
  }

  pickQueueFilterUser(value: string): void {
    this.state.queueFilterUser.set(value);
    this.closeAllDropdowns();
  }

  onQueueUserKeydown(event: KeyboardEvent): void {
    const list = this.filteredQueueFilterOptions();
    if (this.state.openDropdownId() !== 'queue-user' && (event.key === 'ArrowDown' || event.key === 'Enter')) {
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
    this.state.reassignTargetUserId.set(user.id);
    this.closeAllDropdowns();
  }

  onReassignKeydown(event: KeyboardEvent): void {
    const list = this.filteredReassignUsers();
    if (this.state.openDropdownId() !== 'reassign-user' && (event.key === 'ArrowDown' || event.key === 'Enter')) {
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

  openJobSettingsModal(job: any): void {
    this.closeAllDropdowns();
    this.state.openJobSettingsModal(job);
  }

  closeJobSettingsModal(): void {
    this.closeAllDropdowns();
    this.state.closeJobSettingsModal();
  }

  confirmJobOwnerReassignment(): void {
    this.closeAllDropdowns();
    this.state.confirmJobOwnerReassignment();
  }

  deleteEditingQueueJob(): void {
    this.closeAllDropdowns();
    this.state.deleteEditingQueueJob();
  }

  clearAllQueueJobs(): void {
    this.closeAllDropdowns();
    this.state.clearAllQueueJobs();
  }

  openHistorySettings(item: ProofSummary, event?: Event): void {
    event?.stopPropagation();
    this.closeAllDropdowns();
    this.state.openHistorySettings(item);
  }

  openHistoryInWorkspace(item: any, event?: Event): void {
    event?.stopPropagation();
    this.state.selectHistoryItem(item);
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
    const entries: QueueHistoryEntry[] = this.state.filteredHistoryEntries();
    const jobs = entries.filter((item) => {
      const modeVal = String(item?.mode ?? item?.proofMode ?? '');
      if (this.historyFilterMode && modeVal !== this.historyFilterMode) return false;
      if (this.historyFilterClient && String(item?.clientName ?? '') !== this.historyFilterClient) return false;
      return true;
    });
    const size = this.state.historyPageSize();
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

  get historyExportRows(): QueueHistoryEntry[] {
    const ids = this.state.selectedProofIds();
    const rows = this.visibleHistoryJobs;
    return ids.length ? rows.filter((item) => ids.includes(String(item.id))) : rows;
  }

  menuOptions(menu: QueueSearchableMenu): MenuOption[] {
    let options: MenuOption[];
    if (menu === 'history-export') {
      const rows = this.historyExportRows;
      const first = rows[0];
      if (!first) return [];
      options = [
        {
          id: 'csv',
          label: 'History CSV (Excel)',
          description: `${rows.length} ${rows.length === 1 ? 'row' : 'rows'} · ${this.state.selectedProofIds().length ? 'Selected' : 'Visible'} history`,
          run: () => this.exportSelectedHistoryCsv(rows),
        },
        {
          id: 'pdf',
          label: 'Proof report (PDF)',
          description: first.projectName || first.fileName || `Job #${first.jobNumber || 'N/A'}`,
          run: () => void this.exportHistoryReport(first),
        },
      ];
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
          (value) => (this.historyFilterMode = value));
      case 'history-client':
        return this.historyChoices(this.distinctHistoryClients, this.historyFilterClient, 'All Clients',
          (value) => (this.historyFilterClient = value));
      case 'history-size':
        return [10, 20, 50, 0].map((size) => ({
          id: String(size),
          label: size ? String(size) : 'All',
          selected: this.state.historyPageSize() === size,
          run: () => this.state.historyPageSize.set(size),
        }));
      case 'history-sort':
        return (Object.keys(HISTORY_SORT_LABELS) as HistorySort[]).map((sort) => ({
          id: sort,
          label: HISTORY_SORT_LABELS[sort],
          selected: this.state.historySort() === sort,
          run: () => this.state.historySort.set(sort),
        }));
    }
  }

  private historyChoices(values: string[], selected: string, allLabel: string, choose: (value: string) => void): MenuOption[] {
    return ['', ...values].map((value) => ({
      id: value,
      label: value || allLabel,
      selected: selected === value,
      run: () => choose(value),
    }));
  }

  openSearchableMenu(menu: QueueSearchableMenu): void {
    const wasOpen = this.state.openDropdownId() === menu;
    this.closeAllDropdowns();
    if (wasOpen) return;
    this.outputHighlight.set(Math.max(0, this.menuOptions(menu).findIndex((option) => option.selected)));
    this.openDropdown(menu);
    afterNextRender(() => {
      if (this.state.openDropdownId() !== menu) return;
      this.fitOutputMenu();
      this.outputElement(`${menu}-search`)?.focus();
    }, { injector: this.injector });
  }

  @HostListener('window:resize')
  fitOutputMenu(): void {
    const menu = this.state.openDropdownId();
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

  chooseOutput(menu: QueueSearchableMenu, option?: MenuOption): void {
    this.closeAllDropdowns();
    this.outputElement(`${menu}-trigger`)?.focus();
    option?.run();
  }

  onOutputKeydown(event: KeyboardEvent, menu: QueueSearchableMenu, options: MenuOption[]): void {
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

  onOutputFocusOut(event: FocusEvent, menu: QueueSearchableMenu): void {
    const staysInside =
      event.relatedTarget instanceof Node &&
      (event.currentTarget as HTMLElement).contains(event.relatedTarget);
    if (this.state.openDropdownId() === menu && !staysInside) {
      this.closeAllDropdowns();
    }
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
        r.status || '',
      ].map(escapeCsv).join(',')),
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
    const printTab = window.open('', '_blank');
    if (!printTab) {
      this.state.actionError.set('Allow pop-ups to open the printable PDF report.');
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
      this.state.actionError.set('Could not load the selected proof for PDF export.');
    }
  }
}
