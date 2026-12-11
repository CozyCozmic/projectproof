// PURPOSE: Reusable proof mode selector, multi-file dropzone, token notice, Run Proof button, and live stage tracker.
import { CommonModule } from '@angular/common';
import { Component, computed, EventEmitter, inject, Input, Output } from '@angular/core';
import { PROOF_MODE_OPTIONS } from '../proof-desk/proof-desk.constants';
import { ProofStateService } from '../services/proof-state.service';

@Component({
  selector: 'app-proof-upload-launcher',
  standalone: true,
  imports: [CommonModule],
  template: `
    <div class="upload-launcher" [class.compact]="compact">
      <!-- 4 Proofing Mode Tabs -->
      <div class="mode-tabs-grid" role="tablist" aria-label="Proofing Mode">
        @for (opt of modeOptions; track opt.value) {
          <button
            type="button"
            class="mode-tab"
            role="tab"
            [class.active]="state.selectedMode() === opt.value"
            [class.disabled-mode]="opt.disabled"
            [disabled]="opt.disabled"
            [attr.aria-selected]="state.selectedMode() === opt.value"
            [attr.aria-disabled]="opt.disabled ? 'true' : null"
            [title]="opt.disabled ? 'Disabled until built out' : opt.label"
            (click)="state.setMode(opt.value)"
          >
            <span>{{ opt.label }}</span>
            @if (opt.disabled) {
              <span class="mode-disabled-pill">{{ opt.tag }}</span>
            }
          </button>
        }
      </div>

      <!-- Interactive Multi-File Drop Zone -->
      <div
        class="upload-card"
        [class.dragging]="state.isDragging()"
        (dragover)="state.isDragging.set(true)"
        (dragleave)="state.isDragging.set(false)"
        (drop)="state.isDragging.set(false)"
      >
        <input
          type="file"
          multiple
          (change)="onFileSelected($event)"
          accept=".pdf,application/pdf,image/png,image/jpeg"
          [disabled]="!state.canRunProofs()"
        />

        <div class="drop-icon">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round">
            <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"></path>
            <polyline points="14 2 14 8 20 8"></polyline>
            <path d="M9 15l2 2 4-4"></path>
          </svg>
        </div>

        @if (state.selectedFiles().length === 1) {
          <h2 class="selected-filename">{{ state.selectedFiles()[0].name }}</h2>
          <p class="selected-meta">{{ (state.selectedFiles()[0].size / 1024 / 1024).toFixed(2) }} MB &middot; Click to change</p>
          <div class="staged-batch-bar" (click)="$event.stopPropagation()">
            <span>{{ state.selectedFiles().length }} / {{ state.maxPdfsPerBatch() }} files &middot; {{ stagedTotalSizeMb() }} MB total</span>
            <button type="button" class="staged-clear-btn" (click)="clearStagedFiles($event)">Clear</button>
          </div>
        } @else if (state.selectedFiles().length > 1) {
          <h2 class="selected-filename">{{ state.selectedFiles().length }} files ready to queue</h2>
          <p class="selected-meta">Click Run Proof to process sequentially</p>
          <div class="staged-batch-bar" (click)="$event.stopPropagation()">
            <span>{{ state.selectedFiles().length }} / {{ state.maxPdfsPerBatch() }} files &middot; {{ stagedTotalSizeMb() }} MB total</span>
            <button type="button" class="staged-clear-btn" (click)="clearStagedFiles($event)">Clear</button>
          </div>
        } @else {
          <h2>Drop a menu proof here</h2>
          <p>PDF from InDesign, or JPG/PNG page images &middot; Max {{ state.maxPdfsPerBatch() }} PDFs per batch</p>
        }

        @if (state.selectedFiles().length > 0) {
          <div class="staged-file-list" (click)="$event.stopPropagation()">
            @for (file of state.selectedFiles(); track $index) {
              <div class="staged-file-chip">
                <span class="staged-ext-badge">{{ getFileExtBadge(file.name) }}</span>
                <span class="staged-file-name" [title]="file.name">{{ file.name }}</span>
                <span class="staged-file-size">{{ (file.size / 1024 / 1024).toFixed(2) }} MB</span>
                <button
                  type="button"
                  class="staged-remove-btn"
                  title="Remove file"
                  aria-label="Remove file"
                  (click)="removeStagedFile($index, $event)"
                >&times;</button>
              </div>
            }
          </div>
        }
      </div>

      <!-- Upload warnings, missing AI key notice, and daily token allowance -->
      @if (!state.isAiReady()) {
        <div class="limit-warning-box" role="status">
          <span>No AI API key is configured yet. Configure a model API in Admin &rarr; AI Configuration to run proofs.</span>
          @if (state.isAdmin()) {
            <button type="button" class="toolbar-btn primary" (click)="openAiConfiguration()">
              Configure AI
            </button>
          }
        </div>
      }

      @if (state.limitWarning(); as warn) {
        <div class="limit-warning-box">
          <span>{{ warn }}</span>
          <button type="button" class="dismiss-warn-btn" (click)="state.limitWarning.set(null)">&times;</button>
        </div>
      }

      @if (dailyTokenNotice(); as notice) {
        <p
          class="daily-token-notice"
          [class.near]="notice.kind === 'near'"
          [class.reached]="notice.kind === 'reached'"
          role="status"
        >
          @if (notice.kind === 'unlimited') {
            <span aria-hidden="true">&#10003;</span>
          }
          {{ notice.text }}
        </p>
      }

      <!-- Execution Action Button -->
      <button
        type="button"
        class="run-proof-btn"
        (click)="onSubmit()"
        [disabled]="state.selectedFiles().length === 0 || !state.canRunProofs() || state.isCurrentUserOverTokenLimit()"
        [title]="!state.canRunProofs() ? 'Only Admins and Proofreaders can run new proofs' : ''"
      >
        @if (!state.canRunProofs()) {
          Run Proof (Proofreader+ Only)
        } @else if (state.isCurrentUserOverTokenLimit()) {
          Daily Token Limit Reached
        } @else if (state.selectedFiles().length > 1) {
          Queue {{ state.selectedFiles().length }} Proofs
        } @else {
          Run Proof
        }
      </button>

      <!-- Live Proof-Processing Stepper -->
      @if (showLiveStepper && state.isLoading()) {
        <div class="spinner-container launcher-live-status" role="status" animate.enter="proof-item-enter">
          <div class="spinner" aria-hidden="true">
            <img src="cleveland-menu-mark.png" width="34" height="34" alt="">
          </div>
          <p class="status-text">{{ state.statusMessage() }}</p>
          @if (state.loadingStageIndex() >= 0) {
            <div class="live-stage-pills" aria-label="Proof progress">
              @for (stage of ['Uploading', 'Queued', 'Splitting Pages', 'AI Review', 'Ready']; track stage) {
                <span
                  class="stage-pill"
                  [class.active]="state.loadingStageIndex() === $index"
                  [class.done]="state.loadingStageIndex() > $index"
                  [attr.aria-current]="state.loadingStageIndex() === $index ? 'step' : null"
                >
                  {{ stage }}
                </span>
              }
            </div>
          }
        </div>
      }
    </div>
  `,
})
export class ProofUploadLauncherComponent {
  readonly state = inject(ProofStateService);
  readonly modeOptions = PROOF_MODE_OPTIONS;

  @Input() compact = false;
  @Input() showLiveStepper = true;
  @Output() submitted = new EventEmitter<void>();

  readonly dailyTokenNotice = computed(() => {
    const cap = this.state.maxTokensPerUser();
    if (cap <= 0 || this.state.isAdmin()) return { kind: 'unlimited', text: 'No Token Limit' };
    const used = this.state.currentUserTokensUsed();
    const usage = `${used.toLocaleString()} / ${cap.toLocaleString()} tokens today`;
    if (this.state.isCurrentUserOverTokenLimit()) {
      return { kind: 'reached', text: `Daily token limit reached · ${usage}` };
    }
    const percent = (used * 100) / cap;
    return percent >= 80
      ? { kind: 'near', text: `${Math.floor(percent)}% of your daily tokens used · ${usage}` }
      : null;
  });

  readonly stagedTotalSizeMb = computed(() => {
    const bytes = this.state.selectedFiles().reduce((sum, f) => sum + (f?.size || 0), 0);
    return (bytes / 1024 / 1024).toFixed(2);
  });

  getFileExtBadge(name: string): string {
    const ext = (name || '').split('.').pop()?.toUpperCase() || 'FILE';
    return ext === 'JPEG' ? 'JPG' : ext;
  }

  removeStagedFile(index: number, event?: Event): void {
    event?.stopPropagation();
    this.state.limitWarning.set(null);
    this.state.selectedFiles.update((list) => list.filter((_, i) => i !== index));
  }

  clearStagedFiles(event?: Event): void {
    event?.stopPropagation();
    this.state.limitWarning.set(null);
    this.state.selectedFiles.set([]);
  }

  onFileSelected(event: Event): void {
    const input = event.target as HTMLInputElement;
    if (input.files && input.files.length > 0) {
      this.state.setSelectedFilesWithBatchCheck(Array.from(input.files));
      input.value = '';
    }
  }

  onSubmit(): void {
    this.state.enqueueSelectedFiles();
    this.submitted.emit();
  }

  openAiConfiguration(): void {
    this.state.dashboardTab.set('ai');
    this.state.setView('dashboard');
    this.state.loadAiConfig();
  }
}
