export function escapeHtmlText(raw: string): string {
  return String(raw ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export function formatInlineMd(line: string): string {
  const bt = String.fromCharCode(96);
  const codeRe = new RegExp(bt + '([^' + bt + ']+)' + bt, 'g');
  let out = escapeHtmlText(line);
  out = out.replace(codeRe, '<code>$1</code>');
  out = out.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
  out = out.replace(/\*([^*]+)\*/g, '<em>$1</em>');
  return out;
}

export function renderChangelogMarkdown(mdText: string | null | undefined): string {
  const raw = String(mdText ?? '').replace(/\r\n/g, '\n').trim();
  if (!raw) return '<p class="md-paragraph">No notes provided.</p>';
  const lines = raw.split('\n');
  const parts: string[] = [];
  let inList = false;

  const closeList = () => {
    if (inList) {
      parts.push('</ul>');
      inList = false;
    }
  };

  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) {
      closeList();
      continue;
    }
    const hMatch = trimmed.match(/^(#{1,4})\s+(.+)$/);
    if (hMatch) {
      closeList();
      parts.push('<div class="md-heading">' + formatInlineMd(hMatch[2]) + '</div>');
      continue;
    }
    const bMatch = trimmed.match(/^[-*+]\s+(.+)$/);
    if (bMatch) {
      if (!inList) {
        parts.push('<ul class="md-bullet-list">');
        inList = true;
      }
      parts.push('<li>' + formatInlineMd(bMatch[1]) + '</li>');
      continue;
    }
    closeList();
    parts.push('<p class="md-paragraph">' + formatInlineMd(trimmed) + '</p>');
  }

  closeList();
  return parts.join('');
}

export function formatGitCommitMarkdown(c: any): string {
  if (!c) return '';
  const bt = String.fromCharCode(96);
  const sep = ' \u00b7 ';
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
  return linesOut.join('\n');
}