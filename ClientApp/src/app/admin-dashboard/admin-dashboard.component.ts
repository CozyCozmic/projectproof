// PURPOSE: Admin route (/admin) hosting team-wide Analytics & Telemetry, Users & Access, Dev Settings, and Changelog.
import { CommonModule } from '@angular/common';
import { Component, computed, inject, OnDestroy, OnInit } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { ChangelogCategory, UserRole } from '../models/api-contracts';
import { renderChangelogMarkdown } from '../proof-desk/proof-desk-changelog.helpers';
import { ReorderMotionDirective } from '../proof-desk/reorder-motion.directive';
import { ExportService } from '../services/export.service';
import { ProofStateService } from '../services/proof-state.service';

@Component({
  selector: 'app-admin-dashboard',
  standalone: true,
  imports: [CommonModule, FormsModule, ReorderMotionDirective],
  templateUrl: './admin-dashboard.component.html',
})
export class AdminDashboardComponent implements OnInit, OnDestroy {
  readonly state = inject(ProofStateService);
  private exporter = inject(ExportService);
  readonly Math = Math;

  readonly availableRoles: UserRole[] = ['Admin', 'Executive', 'Proofreader', 'Designer', 'Viewer'];
  readonly changelogCategories: ChangelogCategory[] = ['Feature', 'Improvement', 'Bug Fix', 'Infrastructure'];

  readonly dashboardMaxDailyProofs = computed(() =>
    this.state.dashboardDailyProofs().reduce((max, bar) => Math.max(max, bar.count), 1)
  );

  private analyticsRefreshTimer: ReturnType<typeof setInterval> | null = null;

  ngOnInit(): void {
    this.startAnalyticsRefreshInterval();
  }

  ngOnDestroy(): void {
    if (this.analyticsRefreshTimer) {
      clearInterval(this.analyticsRefreshTimer);
      this.analyticsRefreshTimer = null;
    }
  }

  private startAnalyticsRefreshInterval(): void {
    if (this.analyticsRefreshTimer) {
      clearInterval(this.analyticsRefreshTimer);
    }
    const minutes = Math.max(1, this.state.analyticsAutoRefreshMinutes() || 5);
    this.analyticsRefreshTimer = setInterval(() => {
      if (this.state.dashboardTab() === 'analytics') {
        this.refreshAnalyticsNow();
      }
    }, minutes * 60_000);
  }

  toggleAnalyticsLiveSync(): void {
    this.state.analyticsLiveSync.update((v) => !v);
  }

  refreshAnalyticsNow(): void {
    this.state.loadHistory();
    this.state.fetchBackendQueue();
  }

  toggleDropdown(id: string): void {
    this.state.openDropdownId.set(this.state.openDropdownId() === id ? null : id);
  }

  pickNewUserRole(role: UserRole): void {
    this.state.newUserRole.set(role);
    this.state.openDropdownId.set(null);
  }

  pickExistingUserRole(userId: string, role: UserRole): void {
    this.state.updateUserRole(userId, role);
    this.state.openDropdownId.set(null);
  }

  /** Opens the selected user's queue and full history in Queue/History without carrying over unrelated filters. */
  openUserProofs(user: string): void {
    this.state.queueFilterUser.set(user);
    this.state.queueFilterStatus.set('all');
    this.state.searchQuery.set('');
    this.state.queueHistoryFilterUser.set(user);
    this.state.historyNeedsFixes.set(false);
    this.state.historyPageSize.set(0);
    this.state.selectedProofIds.set([]);
    this.state.setView('queue');
    this.state.loadHistory();
  }

  downloadDashboardCsv(): void {
    this.exporter.downloadDashboardAnalyticsCsv(
      this.state.dashboardFilteredProofs(),
      this.state.toLocalDateString(new Date()),
      (inTok, outTok) => this.state.estimateTokensCostUsd(inTok, outTok)
    );
  }

  renderChangelogMarkdown = (mdText: string | null | undefined): string => renderChangelogMarkdown(mdText);

  appendRichGitCommit(c: any): void {
    if (!c) return;
    const bt = String.fromCharCode(96);
    const sep = ' · ';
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

    const cur = String(this.state.changelogNotesInput() ?? '');
    const prefix = cur.trim().length > 0 && !cur.endsWith('\n') ? '\n' : '';
    this.state.changelogNotesInput.set(cur + prefix + linesOut.join('\n'));
  }
}
