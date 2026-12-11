/**
 * ============================================================================
 * FILE: src/app/services/export.service.ts
 * PURPOSE: Pure Client-Side Export, Print Report, Email & InDesign (.jsx) Service
 * ============================================================================
 *
 * WHAT THIS SCRIPT DOES:
 *   Handles all browser-side file generation and clipboard formatting:
 *     1. Printable PDF Report Builder (Client-only or Full Designer sheet)
 *     2. Adobe InDesign ExtendScript (.jsx) Automated Find/Replace Generator
 *     3. Client Approval Email Generator (filters strictly to CLIENT items)
 *     4. Corrections CSV & Admin Dashboard Analytics CSV Downloads
 *     5. Corrections Row & Sheet Clipboard Formats
 * ============================================================================
 */

import { Injectable } from '@angular/core';
import { ProofFormat, ProofSummary, ReviewItem } from '../models/api-contracts';

export type SheetCopyFormat = 'text' | 'markdown' | 'slack' | 'teams';

@Injectable({ providedIn: 'root' })
export class ExportService {
  /** Opens a clean print-ready HTML window and triggers browser Save-as-PDF / Print. */
  openPrintablePdfReport(
    res: ProofFormat,
    options: {
      clientOnly: boolean;
      checkedTimestamp?: string;
      needClientOkCount: number;
      fixedIssuesCount: number;
      totalIssuesCount: number;
    },
    printWindow?: Window,
  ): void {
    const esc = (s: string) =>
      (s || '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;');

    const mustFixItems = options.clientOnly
      ? res.mustFix.filter((i) => i.confirm || i.check3)
      : res.mustFix;
    const consistencyItems = options.clientOnly
      ? res.consistency.filter((i) => i.confirm || i.check3)
      : res.consistency;

    const finalMustFix = mustFixItems.length > 0 ? mustFixItems : res.mustFix;
    const finalConsistency =
      consistencyItems.length > 0 ? consistencyItems : res.consistency;

    const checkedDate = options.checkedTimestamp
      ? new Date(options.checkedTimestamp).toLocaleDateString('en-US', {
          month: 'short',
          day: 'numeric',
          year: 'numeric',
        })
      : new Date().toLocaleDateString('en-US', {
          month: 'short',
          day: 'numeric',
          year: 'numeric',
        });

    let itemCounter = 1;
    const renderRows = (items: ReviewItem[]) =>
      items
        .map((item) => {
          const num = itemCounter++;
          return `
            <tr>
              <td class="td-done"><span class="print-box ${item.check1 ? 'checked' : ''}"></span></td>
              <td class="td-item">
                <div class="item-num">${num}</div>
                <div class="item-where">${esc(item.where)}</div>
              </td>
              <td class="td-problem">${esc(item.problem)}</td>
              <td class="td-correction">
                ${item.confirm || item.check3 ? '<div class="confirm-pill">CONFIRM WITH CLIENT</div>' : ''}
                <div class="corr-text">${esc(item.correction)}</div>
              </td>
              <td class="td-why">${esc(item.why)}</td>
            </tr>
          `;
        })
        .join('');

    const reportTitle = `${esc(res.project)} - Proof ${esc(res.proof)}`;
    const html = `<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8" />
  <title>${esc(res.job)} ${reportTitle} - corrections</title>
  <style>
    @page { size: letter; margin: 0.55in; }
    body {
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif;
      color: #1f2328;
      margin: 0;
      padding: 0;
      font-size: 10.5pt;
      line-height: 1.4;
    }
    .doc-header { border-bottom: 1.5px solid #d0d7de; padding-bottom: 10px; margin-bottom: 12px; }
    .doc-title { font-size: 16pt; font-weight: 700; margin: 0 0 4px 0; color: #111827; }
    .doc-meta { font-size: 9.5pt; color: #4b5563; }
    .doc-meta strong { color: #111827; }
    .pills-row { display: flex; gap: 8px; align-items: center; margin: 10px 0 6px 0; flex-wrap: wrap; }
    .pill { font-size: 8.5pt; font-weight: 700; padding: 2px 9px; border-radius: 999px; }
    .pill-red { background: #fee2e2; color: #b91c1c; }
    .pill-amber { background: #fef3c7; color: #b45309; }
    .pill-blue { background: #dbeafe; color: #1d4ed8; }
    .pill-gray { color: #4b5563; font-size: 8.5pt; }
    .legend-row { font-size: 8.5pt; color: #4b5563; margin-bottom: 14px; }
    .swatch-red { color: #b91c1c; font-weight: 700; }
    .swatch-green { color: #15803d; font-weight: 700; }
    h2.sec-head { font-size: 11.5pt; font-weight: 700; margin: 16px 0 6px 0; padding-left: 8px; border-left: 3.5px solid #b91c1c; }
    h2.sec-head.warn { border-left-color: #d97706; }
    h2.sec-head.info { border-left-color: #2563eb; }
    h2.sec-head.ok { border-left-color: #16a34a; }
    table { width: 100%; border-collapse: collapse; margin-bottom: 14px; table-layout: fixed; }
    th {
      background: #f3f4f6;
      color: #374151;
      font-size: 7.5pt;
      font-weight: 700;
      letter-spacing: 0.04em;
      text-align: left;
      padding: 6px 7px;
      border-top: 1px solid #d1d5db;
      border-bottom: 1px solid #d1d5db;
    }
    td { padding: 7px; border-bottom: 1px solid #e5e7eb; vertical-align: top; font-size: 9pt; word-wrap: break-word; }
    .th-done, .td-done { width: 38px; text-align: center; vertical-align: middle; }
    .th-item, .td-item { width: 145px; }
    .th-prob, .td-problem { width: 155px; font-family: ui-monospace, SFMono-Regular, Menlo, monospace; color: #b91c1c; font-size: 8.5pt; }
    .th-corr, .td-correction { width: 155px; font-family: ui-monospace, SFMono-Regular, Menlo, monospace; color: #15803d; font-weight: 600; font-size: 8.5pt; }
    .print-box { display: inline-block; width: 12px; height: 12px; border: 1.5px solid #6b7280; border-radius: 2px; }
    .print-box.checked { background: #15803d; border-color: #15803d; }
    .item-num { font-weight: 700; color: #111827; font-size: 9pt; }
    .item-where { color: #374151; font-size: 8.5pt; }
    .confirm-pill { display: inline-block; background: #dbeafe; color: #1d4ed8; font-family: sans-serif; font-size: 7pt; font-weight: 700; padding: 1px 5px; border-radius: 3px; margin-bottom: 3px; }
    ul.notes { margin: 4px 0 14px 18px; padding: 0; font-size: 9pt; color: #1f2328; }
    ul.notes li { margin-bottom: 5px; }
    .verified-box { background: #f9fafb; border: 1px solid #e5e7eb; border-radius: 4px; padding: 8px 10px; font-size: 8.8pt; color: #374151; }
    .doc-footer { margin-top: 18px; padding-top: 8px; border-top: 1px solid #e5e7eb; font-size: 8pt; color: #6b7280; display: flex; justify-content: space-between; }
  </style>
</head>
<body>
  <div class="doc-header">
    <h1 class="doc-title">${reportTitle}</h1>
    <div class="doc-meta">
      Client: <strong>${esc(res.client)}</strong> &nbsp;&bull;&nbsp;
      Job <strong>#${esc(res.job)}</strong> &nbsp;&bull;&nbsp;
      Checked: <strong>${checkedDate}</strong>
    </div>
    <div class="pills-row">
      <span class="pill pill-red">${finalMustFix.length} must fix</span>
      <span class="pill pill-amber">${finalConsistency.length} consistency</span>
      <span class="pill pill-blue">${options.needClientOkCount} need client OK</span>
      <span class="pill-gray">${options.fixedIssuesCount} of ${options.totalIssuesCount} fixed</span>
    </div>
    <div class="legend-row">
      <span class="swatch-red">red</span> = exactly what's wrong on the proof &nbsp;&bull;&nbsp;
      <span class="swatch-green">green</span> = what to type instead
    </div>
  </div>

  ${
    finalMustFix.length > 0
      ? `<h2 class="sec-head">Must fix</h2>
         <table>
           <thead>
             <tr>
               <th class="th-done">DONE</th>
               <th class="th-item">ITEM</th>
               <th class="th-prob">PROBLEM (ON THE PROOF)</th>
               <th class="th-corr">CORRECTION</th>
               <th>WHY</th>
             </tr>
           </thead>
           <tbody>${renderRows(finalMustFix)}</tbody>
         </table>`
      : ''
  }

  ${
    finalConsistency.length > 0
      ? `<h2 class="sec-head warn">Consistency (recommended)</h2>
         <table>
           <thead>
             <tr>
               <th class="th-done">DONE</th>
               <th class="th-item">ITEM</th>
               <th class="th-prob">PROBLEM (ON THE PROOF)</th>
               <th class="th-corr">CORRECTION</th>
               <th>WHY</th>
             </tr>
           </thead>
           <tbody>${renderRows(finalConsistency)}</tbody>
         </table>`
      : ''
  }

  ${
    res.clientReview.length > 0
      ? `<h2 class="sec-head info">For client review</h2>
         <ul class="notes">${res.clientReview.map((n) => `<li>${esc(n)}</li>`).join('')}</ul>`
      : ''
  }

  ${
    res.checked
      ? `<h2 class="sec-head ok">Checked, no changes needed</h2>
         <div class="verified-box">${esc(res.checked)}</div>`
      : ''
  }

  <div class="doc-footer">
    <span>Cleveland Menu Proof Desk</span>
    <span>${reportTitle}</span>
  </div>
  <script>window.onload = () => { window.print(); };</script>
</body>
</html>`;

    const win = printWindow ?? window.open('', '_blank');
    if (win) {
      win.document.open();
      win.document.write(html);
      win.document.close();
    }
  }

  /**
   * Generates and downloads an Adobe InDesign ExtendScript (.jsx) file that runs
   * automated text find/replace across the active document for all unchecked,
   * non-hallucinated Must Fix pairs (wrapped in a single Undo step).
   */
  downloadInDesignJsxScript(res: ProofFormat): { count: number } {
    const actionablePairs = res.mustFix.filter(
      (item) =>
        !item.check1 &&
        !item.check2 &&
        item.problem?.trim() &&
        item.correction?.trim() &&
        item.problem.trim() !== item.correction.trim()
    );

    const jsStringLiteral = (str: string) =>
      JSON.stringify(str).replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029');

    const pairEntries = actionablePairs
      .map(
        (item, idx) =>
          `  { num: ${idx + 1}, where: ${jsStringLiteral(item.where)}, find: ${jsStringLiteral(item.problem)}, replace: ${jsStringLiteral(item.correction)} }`
      )
      .join(',\n');

    const jsxContent = `// ============================================================================
// Cleveland Menu Proof Desk — Automated InDesign Find/Replace Script
// Job #${res.job || 'N/A'} | Client: ${res.client || 'Client'} | ${res.project || 'Menu'} (Proof ${res.proof || '1'})
// Generated: ${new Date().toLocaleString('en-US')}
// ============================================================================
#target "indesign"

(function () {
  if (app.documents.length === 0) {
    alert("Open the target menu document in Adobe InDesign before running this script.");
    return;
  }

  var doc = app.activeDocument;
  var fixes = [
${pairEntries}
  ];

  if (fixes.length === 0) {
    alert("No unchecked Must Fix find/replace pairs found for this proof.");
    return;
  }

  var replacedTotal = 0;
  var missed = [];

  app.doScript(function () {
    app.findChangeTextOptions.caseSensitive = true;
    app.findChangeTextOptions.wholeWord = false;
    app.findChangeTextOptions.includeLockedLayersForFind = false;
    app.findChangeTextOptions.includeLockedStoriesForFind = false;
    app.findChangeTextOptions.includeHiddenLayers = false;
    app.findChangeTextOptions.includeMasterPages = true;

    for (var i = 0; i < fixes.length; i++) {
      var item = fixes[i];
      app.findTextPreferences = NothingEnum.nothing;
      app.changeTextPreferences = NothingEnum.nothing;

      app.findTextPreferences.findWhat = item.find;
      app.changeTextPreferences.changeTo = item.replace;

      var hits = doc.changeText();
      if (hits && hits.length > 0) {
        replacedTotal += hits.length;
      } else {
        missed.push("#" + item.num + " [" + item.where + "] " + item.find);
      }
    }

    app.findTextPreferences = NothingEnum.nothing;
    app.changeTextPreferences = NothingEnum.nothing;
  }, ScriptLanguage.JAVASCRIPT, undefined, UndoModes.ENTIRE_SCRIPT, "Proof Desk Fixes (Job #${(res.job || 'Menu').replace(/"/g, '')})");

  var summary = "Proof Desk Auto-Replace Complete\\n" +
    "Applied replacements: " + replacedTotal + " across " + fixes.length + " rule(s).";

  if (missed.length > 0) {
    summary += "\\n\\nNot found automatically (check line breaks/kerning manually):\\n- " + missed.join("\\n- ");
  }

  alert(summary);
})();
`;

    const blob = new Blob([jsxContent], { type: 'application/javascript;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${res.job || 'proof'}-p${res.proof || '1'}-indesign-fixes.jsx`;
    a.click();
    URL.revokeObjectURL(url);

    return { count: actionablePairs.length };
  }

  /**
   * Formats a clean, client-ready approval email containing ONLY items marked
   * CLIENT (`check3` / `confirm`) plus `For client review` notes—stripping
   * internal designer comments and AI hallucination flags.
   */
  copyClientApprovalEmail(res: ProofFormat): Promise<{ itemCount: number }> {
    const clientItems = [
      ...res.mustFix.filter((i) => !i.check2 && (i.check3 || i.confirm)),
      ...res.consistency.filter((i) => !i.check2 && (i.check3 || i.confirm)),
    ];

    const lines: string[] = [
      `Subject: Proof ${res.proof || '1'} Questions & Confirmations — ${res.project || 'Menu'} (Job #${res.job || 'N/A'})`,
      '',
      `Hi Team,`,
      '',
      `While proofing ${res.project || 'the menu'} (Proof ${res.proof || '1'}, Job #${res.job || 'N/A'}) for ${res.client || 'your property'}, please confirm the following items before we finalize print files:`,
      '',
    ];

    if (clientItems.length > 0) {
      lines.push('ITEMS TO CONFIRM:');
      clientItems.forEach((item, idx) => {
        lines.push(`${idx + 1}. ${item.where}`);
        lines.push(`   Current text: "${item.problem}"`);
        lines.push(`   Proposed update: "${item.correction}"`);
        if (item.why) {
          lines.push(`   Note: ${item.why}`);
        }
        lines.push('');
      });
    }

    if (res.clientReview && res.clientReview.length > 0) {
      lines.push('ADDITIONAL REVIEW QUESTIONS:');
      res.clientReview.forEach((note, idx) => {
        lines.push(`${idx + 1}. ${note}`);
      });
      lines.push('');
    }

    if (clientItems.length === 0 && (!res.clientReview || res.clientReview.length === 0)) {
      lines.push('No outstanding client confirmation questions were flagged on this proof.');
      lines.push('');
    }

    lines.push('Please reply with your approval or any preferred wording updates and we will revise right away.');
    lines.push('');
    lines.push('Thank you,');
    lines.push('Cleveland Menu Pre-Press & Proofing Team');

    return navigator.clipboard.writeText(lines.join('\n')).then(() => ({
      itemCount: clientItems.length + (res.clientReview?.length ?? 0),
    }));
  }

  /** Keeps the plain-text export available to existing callers. */
  copyProofAsText(res: ProofFormat): Promise<void> {
    return this.copyProofSheet(res, 'text');
  }

  async copyProofSheet(res: ProofFormat, format: SheetCopyFormat): Promise<void> {
    const markdown = format === 'markdown';
    const compact = format === 'slack' || format === 'teams';
    const heading = (text: string) => markdown ? `## ${text}` : text;
    const escape = (text: string) => markdown ? this.escapeMarkdown(text) : text;
    const bullet = markdown ? '- ' : '• ';
    const lines = this.proofCopyHeader(res, [...res.mustFix, ...res.consistency]).map(escape);
    for (const [label, items] of [['Must Fix', res.mustFix], ['Consistency', res.consistency]] as const) {
      if (!items.length) continue;
      lines.push('', heading(label));
      items.forEach((item, index) => {
        const prefix = markdown ? `- [${item.check1 ? 'x' : ' '}] `
          : compact ? '• ' : '';
        lines.push(prefix + escape(this.formatCorrection(item, index, compact)));
      });
    }
    for (const [label, notes] of [
      ['For client review', res.clientReview],
      ['Proof cover page', res.coverPage],
      ['Verified names & accents', res.checked ? [res.checked] : []],
    ] as const) {
      if (notes.length) lines.push('', heading(label), ...notes.map((note) => bullet + escape(note)));
    }
    await navigator.clipboard.writeText(lines.join('\n'));
  }

  async copyCorrectionRow(res: ProofFormat, section: 'mustFix' | 'consistency', index: number): Promise<void> {
    const item = res[section][index];
    if (!item) return;
    const lines = [
      ...this.proofCopyHeader(res, [item]),
      '',
      section === 'mustFix' ? 'Must Fix' : 'Consistency',
      this.formatCorrection(item, index, false),
    ];
    await navigator.clipboard.writeText(lines.join('\n'));
  }

  /** Page references are part of the location text on saved corrections. */
  private proofCopyHeader(res: ProofFormat, items: ReviewItem[]): string[] {
    const pages = new Set<string>();
    for (const item of items) {
      const references = item.where.matchAll(/\b(?:pages?\s*|pp?\.?\s*)(\d+(?:\s*[-–]\s*\d+)?(?:\s*(?:,|and|&)\s*\d+(?:\s*[-–]\s*\d+)?)*)/gi);
      for (const [, reference] of references) {
        for (const page of reference.split(/\s*(?:,|and|&)\s*/i)) {
          pages.add(page.replace(/\s*[-–]\s*/g, '–'));
        }
      }
    }
    const lines = [
      `${res.project || 'Untitled Menu'} — Proof ${res.proof || '1'}`,
      `Job #${res.job || 'N/A'} | Client: ${res.client || 'N/A'}`,
    ];
    if (pages.size) lines.push(`Pages: ${[...pages].join(', ')}`);
    return lines;
  }

  private formatCorrection(item: ReviewItem, index: number, compact: boolean): string {
    const inline = (text: string) => text.replace(/\s*\r?\n\s*/g, ' ');
    const flags = [
      item.check1 && 'Done',
      item.check2 && 'Hallucinated',
      (item.confirm || item.check3) && 'Send to client',
    ].filter(Boolean);
    const status = flags.length ? ` [${flags.join(', ')}]` : '';
    const change = `#${index + 1} [${inline(item.where)}] "${inline(item.problem)}" → "${inline(item.correction)}"`;
    const reason = !compact && item.why ? ` (${inline(item.why)})` : '';
    return change + reason + status;
  }

  private escapeMarkdown(text: string): string {
    return text.replace(/[\\`*_{}\[\]()#+.!<>|~]/g, '\\$&');
  }

  /** Downloads all Must Fix and Consistency items for a single proof as CSV. */
  downloadProofCsv(res: ProofFormat): void {
    const escape = (val: string) => `"${(val || '').replace(/"/g, '""')}"`;
    const rows = [
      ['Section', '#', 'Done', 'Hallucinated', 'SendToClient', 'Where', 'Problem', 'Correction', 'Why'],
      ...res.mustFix.map((m, i) => [
        'Must Fix',
        String(i + 1),
        String(m.check1),
        String(m.check2),
        String(m.check3),
        escape(m.where),
        escape(m.problem),
        escape(m.correction),
        escape(m.why),
      ]),
      ...res.consistency.map((c, i) => [
        'Consistency',
        String(i + 1),
        String(c.check1),
        String(c.check2),
        String(c.check3),
        escape(c.where),
        escape(c.problem),
        escape(c.correction),
        escape(c.why),
      ]),
    ];

    this.triggerCsvDownload(rows, `${res.job || 'proof'}-corrections.csv`);
  }

  /** Downloads filtered Admin Dashboard telemetry rows as CSV. */
  downloadDashboardAnalyticsCsv(
    list: ProofSummary[],
    localDateStamp: string,
    estimateCostFn?: (inputTokens: number, outputTokens: number, proof?: ProofSummary) => number
  ): void {
    const escape = (val: string) => `"${(val || '').replace(/"/g, '""')}"`;
    const rows = [
      ['Job #', 'Client', 'Project', 'User', 'Date', 'Fixed', 'Hallucinated', 'Total Issues', 'Tokens', 'Est. Cost (USD)', 'Status'],
      ...list.map((p) => {
        const inTok = p.inputTokens ?? 0;
        const outTok = p.outputTokens ?? 0;
        const cost = estimateCostFn ? estimateCostFn(inTok, outTok, p).toFixed(4) : '0.0000';
        return [
          escape(p.jobNumber),
          escape(p.clientName),
          escape(p.projectName),
          escape(p.createdByUser || 'Unassigned'),
          escape(p.createdAtUtc),
          String(p.fixedCount ?? 0),
          String(p.hallucinatedCount ?? 0),
          String(p.totalCount ?? 0),
          String(inTok + outTok),
          cost,
          escape(p.status),
        ];
      }),
    ];

    this.triggerCsvDownload(rows, `proof-desk-analytics-${localDateStamp}.csv`);
  }

  private triggerCsvDownload(rows: string[][], filename: string): void {
    const blob = new Blob([rows.map((r) => r.join(',')).join('\n')], { type: 'text/csv' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    a.click();
    URL.revokeObjectURL(url);
  }
}
