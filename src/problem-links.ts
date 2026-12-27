export interface ProblemLinkEvidence {
  pid?: number | string;
  title?: string;
  sourceUrl?: string;
  url?: string;
}

export interface ProblemTextSegment {
  text: string;
  href?: string;
}

export function safeProblemUrl(value: unknown) {
  const url = String(value || '').trim();
  return /^(?:https?:\/\/|\/(?!\/))/i.test(url) ? url : '';
}

export function resolveProblemUrl(value: unknown, fallback: unknown) {
  return safeProblemUrl(value) || safeProblemUrl(fallback);
}

export function linkifyProblemTitles(value: unknown, evidence: ProblemLinkEvidence[] = []): ProblemTextSegment[] {
  const text = String(value || '');
  if (!text) return [];
  const links = new Map<string, string>();
  for (const item of evidence) {
    const title = String(item.title || '').trim();
    const href = safeProblemUrl(item.sourceUrl || item.url);
    if (!title || title === '题目名称暂不可用' || !href || links.has(title)) continue;
    links.set(title, href);
  }
  const matches: Array<{ start: number; end: number; title: string; href: string }> = [];
  for (const [title, href] of [...links].sort((a, b) => b[0].length - a[0].length)) {
    let offset = 0;
    while (offset < text.length) {
      const start = text.indexOf(title, offset);
      if (start < 0) break;
      matches.push({ start, end: start + title.length, title, href });
      offset = start + Math.max(1, title.length);
    }
  }
  matches.sort((a, b) => a.start - b.start || b.end - a.end);
  const segments: ProblemTextSegment[] = [];
  let cursor = 0;
  for (const match of matches) {
    if (match.start < cursor) continue;
    if (match.start > cursor) segments.push({ text: text.slice(cursor, match.start) });
    segments.push({ text: match.title, href: match.href });
    cursor = match.end;
  }
  if (cursor < text.length) segments.push({ text: text.slice(cursor) });
  return segments.length ? segments : [{ text }];
}
