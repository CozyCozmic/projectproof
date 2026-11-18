/**
 * ============================================================================
 * FILE: src/app/services/export.service.ts
 * PURPOSE: Pure Client-Side Export, Print Report & Clipboard Utility Service
 * ============================================================================
 */

import { Injectable } from '@angular/core';
import { ProofFormat, ProofSummary, ReviewItem } from '../models/api-contracts';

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
    }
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

    const win = window.open('', '_blank');
    if (win) {
      win.document.open();
      win.document.write(html);
      win.document.close();
    }
  }

  /** Formats the active proof into a plain-text sheet and copies it to clipboard. */
  copyProofAsText(res: ProofFormat): Promise<void> {
    const lines: string[] = [
      `CORRECTIONS SHEET — ${res.project} (Proof ${res.proof})`,
      `Client: ${res.client} | Job #${res.job}`,
      '',
      '=== MUST FIX ===',
      ...res.mustFix.map(
        (m, i) => `#${i + 1} [${m.where}] "${m.problem}" -> "${m.correction}" (${m.why})`
      ),
      '',
      '=== CONSISTENCY ===',
      ...res.consistency.map(
        (c, i) => `#${i + 1} [${c.where}] "${c.problem}" -> "${c.correction}" (${c.why})`
      ),
    ];
    return navigator.clipboard.writeText(lines.join('\n'));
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
  downloadDashboardAnalyticsCsv(list: ProofSummary[], localDateStamp: string): void {
    const escape = (val: string) => `"${(val || '').replace(/"/g, '""')}"`;
    const rows = [
      ['Job #', 'Client', 'Project', 'User', 'Date', 'Fixed', 'Hallucinated', 'Total Issues', 'Tokens', 'Status'],
      ...list.map((p) => [
        escape(p.jobNumber),
        escape(p.clientName),
        escape(p.projectName),
        escape(p.createdByUser || 'Unassigned'),
        escape(p.createdAtUtc),
        String(p.fixedCount ?? 0),
        String(p.hallucinatedCount ?? 0),
        String(p.totalCount ?? 0),
        String((p.inputTokens ?? 0) + (p.outputTokens ?? 0)),
        escape(p.status),
      ]),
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