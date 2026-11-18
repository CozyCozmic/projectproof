/**
 * ============================================================================
 * FILE: src/app/proof-desk/proof-desk.component.ts
 * PURPOSE: Thin UI Presentation Component for Proof Desk
 * ============================================================================
 *
 * WHAT THIS SCRIPT DOES:
 *   Binds the HTML template (`proof-desk.component.html`) to `ProofStateService`
 *   and `ExportService`. Contains zero raw HTTP calls, zero localStorage
 *   logic, and zero print-template HTML—keeping the UI layer clean and easy
 *   to extend.
 * ============================================================================
 */

import { Component, OnDestroy, OnInit, inject, signal } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { ProofStateService } from '../services/proof-state.service';
import { ExportService } from '../services/export.service';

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
  readonly Math = Math;

  // Ephemeral UI feedback signals
  copySuccess = signal<boolean>(false);
  copiedCellKey = signal<string | null>(null);

  // Expose state signals & methods cleanly to the existing HTML template
  activeView = this.state.activeView;
  dashboardTab = this.state.dashboardTab;
  selectedMode = this.state.selectedMode;
  activeFilter = this.state.activeFilter;

  users = this.state.users;
  newUserName = this.state.newUserName;
  newUserRole = this.state.newUserRole;
  activeUsers = this.state.activeUsers;
  currentUser = this.state.currentUser;

  isAdmin = this.state.isAdmin;
  canRunProofs = this.state.canRunProofs;
  canEditCheckboxes = this.state.canEditCheckboxes;
  canDeleteProofs = this.state.canDeleteProofs;

  selectedFiles = this.state.selectedFiles;
  isDragging = this.state.isDragging;
  isLoading = this.state.isLoading;
  loadingStageIndex = this.state.loadingStageIndex;
  statusMessage = this.state.statusMessage;

  queueJobs = this.state.queueJobs;
  queueFilterStatus = this.state.queueFilterStatus;
  activeQueueCount = this.state.activeQueueCount;
  filteredQueueJobs = this.state.filteredQueueJobs;

  activeProofId = this.state.activeProofId;
  activeProofTimestamp = this.state.activeProofTimestamp;
  proofResult = this.state.proofResult;
  rawJsonDump = this.state.rawJsonDump;
  showRawOutput = this.state.showRawOutput;

  searchQuery = this.state.searchQuery;
  filteredHistory = this.state.filteredHistory;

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

  ngOnInit(): void {
    this.state.init();
  }

  ngOnDestroy(): void {
    this.state.destroy();
  }

  // Delegated User & View Actions
  selectUser = (id: string) => this.state.selectUser(id);
  addUser = () => this.state.addUser();
  toggleUserAccess = (id: string) => this.state.toggleUserAccess(id);
  updateUserRole = (id: string, role: any) => this.state.updateUserRole(id, role);
  deleteUser = (id: string) => this.state.deleteUser(id);

  setView = (view: 'workspace' | 'queue' | 'dashboard') => this.state.setView(view);
  setMode = (mode: any) => this.state.setMode(mode);
  toggleFilter = (f: any) => this.state.toggleFilter(f);
  matchesRowFilter = (item: any) => this.state.matchesRowFilter(item);
  setDashboardRange = (r: any) => this.state.setDashboardRange(r);

  onFileSelected(event: Event): void {
    const input = event.target as HTMLInputElement;
    if (input.files && input.files.length > 0) {
      this.state.selectedFiles.set(Array.from(input.files));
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
  toggleRawOutput = () => this.state.showRawOutput.update((v) => !v);

  // Delegated Dev Settings
  setPipelinePhase = (p: 1 | 2) => this.state.setPipelinePhase(p);
  toggleRawDrawerSetting = () => this.state.toggleRawDrawerSetting();
  toggleAutoFlagClient = () => this.state.toggleAutoFlagClient();
  updateApiEndpoint = (url: string) => this.state.updateApiEndpoint(url);
  resetLocalDevSettings = () => this.state.resetLocalDevSettings();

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

  copyAsText(): void {
    const res = this.proofResult();
    if (!res) return;
    this.exporter.copyProofAsText(res).then(() => {
      this.copySuccess.set(true);
      setTimeout(() => this.copySuccess.set(false), 1800);
    });
  }

  downloadCsv(): void {
    const res = this.proofResult();
    if (!res) return;
    this.exporter.downloadProofCsv(res);
  }

  downloadDashboardCsv(): void {
    this.exporter.downloadDashboardAnalyticsCsv(
      this.dashboardFilteredProofs(),
      this.state.toLocalDateString(new Date())
    );
  }
}