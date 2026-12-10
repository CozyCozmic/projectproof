// PURPOSE: Displays release notes using the active Proof Desk theme.
import { CommonModule } from '@angular/common';
import { Component, EventEmitter, Input, Output } from '@angular/core';
import { renderChangelogMarkdown } from './proof-desk-changelog.helpers';

@Component({
  selector: 'app-changelog-modal',
  standalone: true,
  imports: [CommonModule],
  template: `
    <div class="modal-backdrop" (click)="closed.emit()">
      <div class="admin-modal-card changelog-modal-card" animate.enter="proof-dialog-enter" (click)="$event.stopPropagation()">
        <div class="panel-header">
          <div>
            <p class="sheet-eyebrow">PROOF DESK UPDATES</p>
            <h3>What's New &amp; Release History</h3>
          </div>
          <button type="button" class="dismiss-warn-btn" (click)="closed.emit()">&times;</button>
        </div>

        <div class="changelog-modal-scroll">
          @for (entry of entries; track entry.id; let isFirst = $first) {
            <div class="changelog-entry-card" [class.latest-release]="isFirst">
              <div class="changelog-entry-top">
                <div style="display: flex; align-items: center; gap: 0.5rem; flex-wrap: wrap;">
                  <span class="role-chip">{{ entry.versionTag }}</span>
                  <span class="mode-status-tag">{{ entry.category }}</span>
                  @if (isFirst) {
                    <span class="status-badge done">LATEST</span>
                  }
                </div>
                <span class="panel-sub">{{ entry.createdAtUtc | date:'MMM d, y' }}</span>
              </div>
              <h4 class="changelog-entry-title">{{ entry.title }}</h4>
              <div class="md-rendered-notes" [innerHTML]="renderMd(entry.summaryNotes)"></div>
            </div>
          } @empty {
            <p class="empty-state-text">No release notes published yet.</p>
          }
        </div>

        <div class="modal-footer">
          <button type="button" class="toolbar-btn primary" (click)="closed.emit()">
            Got it
          </button>
        </div>
      </div>
    </div>
  `,
  styles: [`
    .modal-backdrop { position: fixed; inset: 0; background: var(--platinum-backdrop, rgba(1, 4, 9, 0.78)); backdrop-filter: blur(4px); display: flex; align-items: center; justify-content: center; padding: 1.5rem; z-index: 1200; }
    .admin-modal-card { width: 100%; max-width: 680px; background: var(--platinum-surface, #0d1117); border: 1px solid var(--platinum-border, #30363d); border-radius: 14px; padding: 1.35rem 1.5rem; box-shadow: var(--platinum-shadow, 0 24px 60px rgba(0, 0, 0, 0.65)); color: var(--platinum-ink, #e6edf3); }
    .changelog-modal-card { max-width: 720px; }
    .panel-header { display: flex; align-items: flex-start; justify-content: space-between; gap: 1rem; margin-bottom: 1rem; }
    .sheet-eyebrow { margin: 0 0 0.25rem; font-size: 0.68rem; font-weight: 700; letter-spacing: 0.08em; color: var(--platinum-action-text, #58a6ff); }
    h3 { margin: 0; font-size: 1.15rem; color: var(--platinum-ink, #f0f6fc); }
    .dismiss-warn-btn { background: transparent; border: 1px solid var(--platinum-border, #30363d); color: var(--platinum-muted, #8b949e); border-radius: 8px; width: 30px; height: 30px; cursor: pointer; font-size: 1.1rem; line-height: 1; }
    .dismiss-warn-btn:hover { color: var(--platinum-ink, #f0f6fc); border-color: var(--platinum-muted, #8b949e); }
    .changelog-modal-scroll { max-height: 62vh; overflow-y: auto; display: flex; flex-direction: column; gap: 0.85rem; padding-right: 0.25rem; }
    .changelog-entry-card { background: var(--platinum-subtle, #161b22); border: 1px solid var(--platinum-border, #30363d); border-radius: 10px; padding: 0.95rem 1.1rem; }
    .changelog-entry-card.latest-release { border-color: var(--platinum-action-border, rgba(56, 139, 253, 0.55)); background: var(--platinum-selection, linear-gradient(180deg, rgba(56, 139, 253, 0.08), #161b22 45%)); }
    .changelog-entry-top { display: flex; align-items: center; justify-content: space-between; gap: 0.75rem; margin-bottom: 0.5rem; }
    .role-chip, .mode-status-tag, .status-badge.done { font-size: 0.7rem; font-weight: 700; padding: 0.18rem 0.55rem; border-radius: 999px; }
    .role-chip { background: var(--platinum-selection, rgba(56, 139, 253, 0.16)); color: var(--platinum-action-text, #58a6ff); border: 1px solid var(--platinum-action-border, rgba(56, 139, 253, 0.35)); }
    .mode-status-tag { background: rgba(139, 148, 158, 0.15); color: var(--platinum-ink, #c9d1d9); border: 1px solid var(--platinum-border, rgba(139, 148, 158, 0.3)); }
    .status-badge.done { background: var(--platinum-success-fill, rgba(46, 160, 67, 0.18)); color: var(--platinum-on-fill, #3fb950); border: 1px solid var(--platinum-success-fill, rgba(46, 160, 67, 0.4)); }
    .panel-sub { font-size: 0.76rem; color: var(--platinum-muted, #8b949e); }
    .changelog-entry-title { margin: 0 0 0.5rem; font-size: 0.98rem; color: var(--platinum-ink, #f0f6fc); }
    .empty-state-text { color: var(--platinum-muted, #8b949e); font-size: 0.85rem; text-align: center; padding: 1.5rem 0; }
    .modal-footer { display: flex; justify-content: flex-end; gap: 0.6rem; margin-top: 1.1rem; padding-top: 0.85rem; border-top: 1px solid var(--platinum-border, #21262d); }
    button { font-family: var(--font-family-primary, revert); }
    .toolbar-btn.primary {
      background: var(--platinum-action, rgba(31, 111, 235, 0.16));
      border: 1px solid var(--platinum-action, rgba(88, 166, 255, 0.45));
      color: var(--platinum-on-fill, #58a6ff);
      font-weight: 600;
      padding: 0.45rem 0.95rem;
      border-radius: 8px;
      cursor: pointer;
    }
    .toolbar-btn.primary:hover {
      background: var(--platinum-action-hover, rgba(31, 111, 235, 0.28));
      border-color: var(--platinum-action-hover, #58a6ff);
      color: var(--platinum-on-fill, #79c0ff);
    }
    :host ::ng-deep .md-heading { font-weight: 700; color: var(--platinum-ink, #f0f6fc); margin: 0.65rem 0 0.3rem; font-size: 0.88rem; }
    :host ::ng-deep .md-bullet-list { margin: 0.25rem 0 0.5rem 1.2rem; padding: 0; color: var(--platinum-ink, #c9d1d9); font-size: 0.83rem; line-height: 1.5; }
    :host ::ng-deep .md-bullet-list li { margin-bottom: 0.22rem; }
    :host ::ng-deep .md-paragraph { margin: 0.3rem 0; color: var(--platinum-ink, #c9d1d9); font-size: 0.83rem; line-height: 1.5; }
    :host ::ng-deep code { background: var(--platinum-selection, rgba(110, 118, 129, 0.25)); padding: 0.1rem 0.35rem; border-radius: 4px; font-size: 0.78rem; color: var(--platinum-action-text, #79c0ff); font-family: var(--font-family-mono, monospace); }
  `]
})
export class ChangelogModalComponent {
  @Input() entries: any[] = [];
  @Output() closed = new EventEmitter<void>();
  renderMd = (md: string | null | undefined): string => renderChangelogMarkdown(md);
}
