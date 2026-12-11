// PURPOSE: Focused full-width Proof Desk workspace route (/proof-desk & /proof-desk/:id) for working Corrections Sheets.
import { CommonModule } from '@angular/common';
import {
  afterNextRender,
  afterRenderEffect,
  Component,
  computed,
  DestroyRef,
  effect,
  ElementRef,
  HostListener,
  inject,
  Injector,
  OnDestroy,
  OnInit,
  signal,
  viewChild,
} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute } from '@angular/router';
import { ProofSummary, ReviewItem } from '../models/api-contracts';
import { formatProofModeLabel, MenuOption, normalizeProofModeKey } from '../proof-desk/proof-desk.constants';
import { ReorderMotionDirective } from '../proof-desk/reorder-motion.directive';
import { isTypingInInput, resolveActiveShortcuts } from '../proof-desk/shortcuts.config';
import { ExportService, SheetCopyFormat } from '../services/export.service';
import { ProofStateService } from '../services/proof-state.service';
import { ProofUploadLauncherComponent } from '../shared/proof-upload-launcher.component';

type SheetMenu = 'sheet-export' | 'copy-sheet';

@Component({
  selector: 'app-proof-desk-workspace',
  standalone: true,
  imports: [CommonModule, FormsModule, ProofUploadLauncherComponent, ReorderMotionDirective],
  templateUrl: './proof-desk-workspace.component.html',
})
export class ProofDeskWorkspaceComponent implements OnInit, OnDestroy {
  readonly state = inject(ProofStateService);
  readonly modeLabel = formatProofModeLabel;
  readonly modeKey = normalizeProofModeKey;
  private exporter = inject(ExportService);
  private route = inject(ActivatedRoute);
  private elRef = inject(ElementRef);
  private injector = inject(Injector);
  private destroyRef = inject(DestroyRef);
  private proofSheetElement = viewChild<ElementRef<HTMLElement>>('proofSheet');

  // Switcher combobox state
  switcherQuery = signal('');
  switcherHighlight = signal(0);

  // Sheet searchable dropdowns
  outputSearch = signal('');
  outputHighlight = signal(0);
  outputOffset = signal(0);

  // Ephemeral UI feedback signals
  copiedCellKey = signal<string | null>(null);
  private copyFeedbackTimer?: ReturnType<typeof setTimeout>;
  private copyAttempt = 0;
  jsxExportFeedback = signal<string | null>(null);
  private jsxExportFeedbackTimer?: ReturnType<typeof setTimeout>;
  clientEmailCopied = signal<boolean>(false);

  // Keyboard shortcut row/col focus tracking
  private activeCorrectionRow: HTMLElement | null = null;
  activeCheckboxCol = signal<number>(0);

  readonly filteredSwitcherProofs = computed(() => {
    const q = this.switcherQuery().trim().toLowerCase();
    const list = this.state.hideOtherUsersProofs() ? this.state.myProofs() : this.state.proofHistory();
    const sorted = [...list].sort((a, b) => b.createdAtUtc.localeCompare(a.createdAtUtc));
    if (!q) return sorted.slice(0, 25);
    return sorted
      .filter(
        (p) =>
          (p.projectName ?? '').toLowerCase().includes(q) ||
          (p.clientName ?? '').toLowerCase().includes(q) ||
          (p.jobNumber ?? '').toLowerCase().includes(q) ||
          (p.createdByUser ?? '').toLowerCase().includes(q)
      )
      .slice(0, 25);
  });

  readonly activeProofSwitcherLabel = computed(() => {
    const res = this.state.proofResult();
    if (res) {
      return `${res.project || 'Untitled'} (#${res.job || 'N/A'})`;
    }
    return 'Switch saved proof...';
  });

  constructor() {
    let previousSheet: HTMLElement | undefined;
    let previousProofId: string | null = null;
    afterRenderEffect({
      write: (onCleanup) => {
        const sheet = this.proofSheetElement()?.nativeElement;
        const proofId = this.state.activeProofId();
        const swapped = sheet && sheet === previousSheet && proofId && proofId !== previousProofId;
        previousSheet = sheet;
        previousProofId = proofId;
        if (this.state.animationsEnabled() && swapped && typeof sheet.animate === 'function') {
          const animation = sheet.animate(
            [{ opacity: 0, translate: '0 8px' }, { opacity: 1, translate: '0 0' }],
            { duration: 210, easing: 'cubic-bezier(0.22, 1, 0.36, 1)' }
          );
          onCleanup(() => animation.cancel());
        }
      },
    });

    effect(() => {
      if (this.state.proofResult()) return;
      this.copyAttempt++;
      this.copiedCellKey.set(null);
      this.clientEmailCopied.set(false);
      this.jsxExportFeedback.set(null);
      this.activeCorrectionRow = null;
      this.activeCheckboxCol.set(0);
      const menu = this.state.openDropdownId();
      if (menu === 'sheet-export' || menu === 'copy-sheet') {
        this.closeMenus();
      }
    });
  }

  ngOnInit(): void {
    this.route.paramMap.pipe(takeUntilDestroyed(this.destroyRef)).subscribe((params) => {
      const id = params.get('id');
      if (id) {
        this.state.openProofById(id);
      }
    });
  }

  ngOnDestroy(): void {
    this.copyAttempt++;
    clearTimeout(this.copyFeedbackTimer);
    clearTimeout(this.jsxExportFeedbackTimer);
  }

  openUploadModal(): void {
    this.closeMenus();
    this.state.uploadModalOpen.set(true);
  }

  closeUploadModal(): void {
    this.state.uploadModalOpen.set(false);
  }

  openSwitcherDropdown(): void {
    this.switcherHighlight.set(0);
    this.state.openDropdownId.set('desk-proof-switcher');
  }

  toggleSwitcherDropdown(): void {
    if (this.state.openDropdownId() === 'desk-proof-switcher') {
      this.closeMenus();
    } else {
      this.openSwitcherDropdown();
    }
  }

  onSwitcherSearch(value: string): void {
    this.switcherQuery.set(value);
    this.switcherHighlight.set(0);
    this.state.openDropdownId.set('desk-proof-switcher');
  }

  pickSwitcherProof(item: ProofSummary): void {
    this.activeCorrectionRow = null;
    this.activeCheckboxCol.set(0);
    this.closeMenus();
    this.state.selectHistoryItem(item);
  }

  onSwitcherKeydown(event: KeyboardEvent): void {
    const list = this.filteredSwitcherProofs();
    if (this.state.openDropdownId() !== 'desk-proof-switcher' && (event.key === 'ArrowDown' || event.key === 'Enter')) {
      this.openSwitcherDropdown();
      event.preventDefault();
      return;
    }
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      if (list.length > 0) this.switcherHighlight.update((i) => (i + 1) % list.length);
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      if (list.length > 0) this.switcherHighlight.update((i) => (i - 1 + list.length) % list.length);
    } else if (event.key === 'Enter') {
      event.preventDefault();
      const target = list[this.switcherHighlight()];
      if (target) this.pickSwitcherProof(target);
    } else if (event.key === 'Escape') {
      this.closeMenus();
    }
  }

  onSwitcherFocusOut(event: FocusEvent): void {
    const staysInside =
      event.relatedTarget instanceof Node &&
      (event.currentTarget as HTMLElement).contains(event.relatedTarget);
    if (this.state.openDropdownId() === 'desk-proof-switcher' && !staysInside) {
      this.closeMenus();
    }
  }

  private closeMenus(): void {
    this.state.openDropdownId.set(null);
    this.switcherQuery.set('');
    this.outputSearch.set('');
    this.outputHighlight.set(0);
    this.outputOffset.set(0);
  }

  menuOptions(menu: SheetMenu): MenuOption[] {
    let options: MenuOption[];
    if (menu === 'sheet-export') {
      options = [
        { id: 'client-pdf', label: 'Client report (PDF)', description: 'Open the printable client report.', run: () => this.downloadClientReportPdf(true) },
        { id: 'full-pdf', label: 'Download PDF', description: 'Print or save the full corrections sheet as PDF.', run: () => this.downloadClientReportPdf(false) },
        { id: 'indesign', label: 'Export InDesign (.jsx)', description: 'Download a find-and-replace script for unchecked Must Fix items.', run: () => this.exportInDesignJsx() },
        { id: 'csv', label: 'Download CSV', description: 'Download all corrections and their checkbox states as CSV.', run: () => this.downloadCsv() },
      ];
    } else {
      const formats: [SheetCopyFormat, string, string][] = [
        ['text', 'Plain Text', 'Full corrections and notes for email or text'],
        ['markdown', 'Markdown checklist', 'Task list with Done boxes'],
        ['slack', 'Slack', 'Compact bullet list for Slack'],
        ['teams', 'Teams', 'Compact bullet list for Microsoft Teams'],
      ];
      options = formats.map(([id, label, description]) => ({
        id,
        label,
        description,
        run: () => this.copySheet(id),
      }));
    }
    const query = this.outputSearch().trim().toLowerCase();
    return options.filter(({ label, description }) => `${label} ${description ?? ''}`.toLowerCase().includes(query));
  }

  openSearchableMenu(menu: SheetMenu): void {
    const wasOpen = this.state.openDropdownId() === menu;
    this.closeMenus();
    if (wasOpen) return;
    this.outputHighlight.set(Math.max(0, this.menuOptions(menu).findIndex((option) => option.selected)));
    this.state.openDropdownId.set(menu);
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

  chooseOutput(menu: SheetMenu, option?: MenuOption): void {
    this.closeMenus();
    this.outputElement(`${menu}-trigger`)?.focus();
    option?.run();
  }

  onOutputKeydown(event: KeyboardEvent, menu: SheetMenu, options: MenuOption[]): void {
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

  onOutputFocusOut(event: FocusEvent, menu: SheetMenu): void {
    const staysInside =
      event.relatedTarget instanceof Node &&
      (event.currentTarget as HTMLElement).contains(event.relatedTarget);
    if (this.state.openDropdownId() === menu && !staysInside) {
      this.closeMenus();
    }
  }

  sectionHasVisibleRows(items: ReviewItem[]): boolean {
    return items.some((item) => this.state.matchesRowFilter(item));
  }

  clearSheet(): void {
    this.state.clearSheet();
    afterNextRender(() => this.elRef.nativeElement.querySelector('.instructions h2')?.focus(), {
      injector: this.injector,
    });
  }

  toggleRawOutput(): void {
    this.state.showRawOutput.update((v) => !v);
  }

  resetCheckboxes(): void {
    const proof = this.state.proofResult();
    if (!proof || !this.state.canResetCheckboxes()) return;
    if (window.confirm(`Reset all checkboxes for ${proof.project} (Job #${proof.job})?\n\nThis clears Done, Hallucinated, and Send to Client for the whole proof, including hidden rows.`)) {
      void this.state.resetCheckboxes();
    }
  }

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
        this.state.actionError.set('Could not copy to the clipboard. Check your browser’s clipboard permissions and try again.');
      }
    }
  }

  copyCorrection(section: 'mustFix' | 'consistency', index: number): void {
    const result = this.state.proofResult();
    if (!result) return;
    void this.copyWithFeedback(`${section}-row-${index}`, () => this.exporter.copyCorrectionRow(result, section, index));
  }

  downloadClientReportPdf(clientOnly: boolean = true): void {
    const res = this.state.proofResult();
    if (!res) return;
    this.exporter.openPrintablePdfReport(res, {
      clientOnly,
      checkedTimestamp: this.state.activeProofTimestamp(),
      needClientOkCount: this.state.needClientOkCount(),
      fixedIssuesCount: this.state.fixedIssuesCount(),
      totalIssuesCount: this.state.totalIssuesCount(),
    });
  }

  copyClientEmail(): void {
    const res = this.state.proofResult();
    if (!res) return;
    this.exporter.copyClientApprovalEmail(res).then(() => {
      this.clientEmailCopied.set(true);
      setTimeout(() => this.clientEmailCopied.set(false), 2000);
    });
  }

  exportInDesignJsx(): void {
    const res = this.state.proofResult();
    if (!res) return;
    const { count } = this.exporter.downloadInDesignJsxScript(res);
    this.jsxExportFeedback.set(
      count > 0 ? `Downloaded .jsx (${count} rules)` : 'No unchecked fixes'
    );
    clearTimeout(this.jsxExportFeedbackTimer);
    this.jsxExportFeedbackTimer = setTimeout(() => this.jsxExportFeedback.set(null), 2400);
  }

  copySheet(format: SheetCopyFormat): void {
    const res = this.state.proofResult();
    if (!res) return;
    void this.copyWithFeedback('sheet', () => this.exporter.copyProofSheet(res, format));
  }

  downloadCsv(): void {
    const res = this.state.proofResult();
    if (!res) return;
    this.exporter.downloadProofCsv(res);
  }

  // ==========================================================================
  // KEYBOARD NAVIGATION FOR CORRECTIONS SHEET
  // ==========================================================================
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

  stepCorrectionRow(delta: 1 | -1): void {
    if (!this.state.proofResult()) return;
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
    rows[nextIdx]?.scrollIntoView?.({ block: 'nearest', behavior: this.state.animationsEnabled() ? 'smooth' : 'auto' });
  }

  stepCheckboxColumn(delta: 1 | -1): void {
    if (!this.state.proofResult()) return;
    const rows = Array.from(
      this.elRef.nativeElement.querySelectorAll('.corrections-table tbody tr')
    ) as HTMLElement[];
    if (rows.length === 0) return;

    const rowIdx = this.activeCorrectionRow ? Math.max(0, rows.indexOf(this.activeCorrectionRow)) : 0;
    const nextCol = Math.max(0, Math.min(2, this.activeCheckboxCol() + delta));
    this.focusShortcutCell(rows, rowIdx, nextCol);
  }

  toggleHighlightedCheckbox(): void {
    const targetRow = this.activeCorrectionRow;
    if (!targetRow?.isConnected) return;
    const checkCells = Array.from(targetRow.querySelectorAll('td.col-check')) as HTMLElement[];
    const targetInput = checkCells[this.activeCheckboxCol()]?.querySelector('input[type="checkbox"]') as HTMLInputElement | null;
    if (targetInput && !targetInput.disabled) {
      targetInput.click();
    }
  }

  @HostListener('document:keydown', ['$event'])
  onWorkspaceKeydown(event: KeyboardEvent): void {
    if (event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey) return;
    if (this.state.uploadModalOpen() || this.state.userSettingsModalOpen() || this.state.isChangelogModalOpen()) return;

    const target = event.target instanceof Element ? event.target : null;
    const correctionCheckbox = target?.matches('.corrections-table input.team-checkbox');
    if ((isTypingInInput(event.target) && !correctionCheckbox) || this.state.openDropdownId()) return;

    const shortcuts = resolveActiveShortcuts(null);
    const nextKeys = shortcuts.find((s) => s.id === 'nextCorrection')?.keys ?? ['j', 'ArrowDown'];
    if (nextKeys.includes(event.key)) {
      event.preventDefault();
      this.stepCorrectionRow(1);
      return;
    }

    const prevKeys = shortcuts.find((s) => s.id === 'prevCorrection')?.keys ?? ['k', 'ArrowUp'];
    if (prevKeys.includes(event.key)) {
      event.preventDefault();
      this.stepCorrectionRow(-1);
      return;
    }

    const prevColKeys = shortcuts.find((s) => s.id === 'prevCheckboxCol')?.keys ?? ['h', 'ArrowLeft'];
    if (prevColKeys.includes(event.key)) {
      event.preventDefault();
      this.stepCheckboxColumn(-1);
      return;
    }

    const nextColKeys = shortcuts.find((s) => s.id === 'nextCheckboxCol')?.keys ?? ['l', 'ArrowRight'];
    if (nextColKeys.includes(event.key)) {
      event.preventDefault();
      this.stepCheckboxColumn(1);
      return;
    }

    const toggleKeys = shortcuts.find((s) => s.id === 'toggleSelectedCheckbox')?.keys ?? [' ', 'Enter'];
    if (
      toggleKeys.includes(event.key) &&
      this.activeCorrectionRow?.isConnected &&
      !target?.closest('button, input, select, a, textarea')
    ) {
      event.preventDefault();
      if (!event.repeat) this.toggleHighlightedCheckbox();
    }
  }
}
