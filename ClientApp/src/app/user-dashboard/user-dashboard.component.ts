// PURPOSE: Personal User Dashboard route (/) presenting the Quick Proof Launcher, user vs. company metrics, SVG activity chart, and My Proofs table.
import { CommonModule } from '@angular/common';
import { Component, computed, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { ProofSummary } from '../models/api-contracts';
import { formatProofModeLabel, normalizeProofModeKey } from '../proof-desk/proof-desk.constants';
import { ReorderMotionDirective } from '../proof-desk/reorder-motion.directive';
import { completionBadge, ProofStateService } from '../services/proof-state.service';
import { ProofUploadLauncherComponent } from '../shared/proof-upload-launcher.component';

type MyProofsStatusFilter = 'all' | 'needs-fixes' | 'completed';

@Component({
  selector: 'app-user-dashboard',
  standalone: true,
  imports: [CommonModule, FormsModule, ProofUploadLauncherComponent, ReorderMotionDirective],
  templateUrl: './user-dashboard.component.html',
})
export class UserDashboardComponent {
  readonly state = inject(ProofStateService);
  readonly Math = Math;
  readonly completionBadge = completionBadge;
  readonly modeLabel = formatProofModeLabel;
  readonly modeKey = normalizeProofModeKey;

  readonly statusFilter = signal<MyProofsStatusFilter>('all');
  readonly searchText = signal<string>('');

  // SVG chart dimensions
  readonly svgWidth = 460;
  readonly svgHeight = 165;
  readonly chartTop = 18;
  readonly chartBottom = 136;
  readonly chartMidY = 77;

  readonly needsFixesCount = computed(() =>
    this.state.myProofs().filter((p) => (p.totalCount ?? 0) > (p.fixedCount ?? 0)).length
  );

  readonly completedCount = computed(() =>
    this.state.myProofs().filter((p) => (p.totalCount ?? 0) <= (p.fixedCount ?? 0)).length
  );

  readonly filteredMyProofs = computed(() => {
    const filter = this.statusFilter();
    const q = this.searchText().trim().toLowerCase();
    return this.state.myProofs().filter((p) => {
      const remaining = Math.max(0, (p.totalCount ?? 0) - (p.fixedCount ?? 0));
      if (filter === 'needs-fixes' && remaining === 0) return false;
      if (filter === 'completed' && remaining > 0) return false;
      if (!q) return true;
      return (
        (p.projectName ?? '').toLowerCase().includes(q) ||
        (p.clientName ?? '').toLowerCase().includes(q) ||
        (p.jobNumber ?? '').toLowerCase().includes(q)
      );
    });
  });

  readonly maxDailyCount = computed(() => {
    const pts = this.state.myDashboardStats().dailyActivity;
    return pts.reduce((max, pt) => Math.max(max, pt.proofsCount), 1);
  });

  readonly activityChartBars = computed(() => {
    const pts = this.state.myDashboardStats().dailyActivity;
    if (pts.length === 0) return [];
    const maxVal = this.maxDailyCount();
    const plotLeft = 34;
    const plotRight = this.svgWidth - 12;
    const plotWidth = Math.max(40, plotRight - plotLeft);
    const plotHeight = this.chartBottom - this.chartTop;
    const slotWidth = plotWidth / pts.length;
    const barWidth = Math.max(8, Math.min(34, slotWidth * 0.64));
    const labelStride = Math.max(1, Math.ceil(pts.length / 6));

    return pts.map((pt, idx) => {
      const height = pt.proofsCount > 0 ? Math.max(6, Math.round((pt.proofsCount / maxVal) * plotHeight)) : 2;
      const x = plotLeft + idx * slotWidth + (slotWidth - barWidth) / 2;
      const y = this.chartBottom - height;
      const parsed = new Date(`${pt.day}T00:00:00Z`);
      const shortLabel = Number.isFinite(parsed.getTime())
        ? parsed.toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' })
        : pt.day;
      return {
        ...pt,
        x,
        y,
        width: barWidth,
        height,
        label: pt.day,
        shortLabel,
        showLabel: idx === 0 || idx === pts.length - 1 || idx % labelStride === 0,
      };
    });
  });

  readonly correctionBreakdown = computed(() => {
    const s = this.state.myDashboardStats();
    const maxCount = Math.max(1, s.mustFixCount, s.consistencyCount, s.sendToClientCount);
    return [
      {
        key: 'mustFix',
        label: 'Must fix',
        count: s.mustFixCount,
        pct: Math.round((s.mustFixCount / maxCount) * 100),
        tone: 'danger',
      },
      {
        key: 'consistency',
        label: 'Consistency',
        count: s.consistencyCount,
        pct: Math.round((s.consistencyCount / maxCount) * 100),
        tone: 'warning',
      },
      {
        key: 'sendToClient',
        label: 'Send to client',
        count: s.sendToClientCount,
        pct: Math.round((s.sendToClientCount / maxCount) * 100),
        tone: 'info',
      },
    ];
  });

  openInProofDesk(proof: ProofSummary): void {
    this.state.selectHistoryItem(proof);
  }
}
