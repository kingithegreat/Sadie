/**
 * Parser for the "HomeBot — Current Plan" Google Doc (exported as text/plain).
 *
 * The doc is a running ledger, newest entries first, that mixes several
 * styles. The parser recognises, in order of confidence:
 *   1. Section headers — a line that is just NOW / NEXT / BLOCKED / WAITING ON
 *      ADEN (optionally with #, **, ":" or a trailing note). Bullets/lines under
 *      it become rows until the next header or heading.
 *   2. Table rows — pipe- or tab-separated rows whose first cell is NOW / NEXT /
 *      BLOCKED / WAITING; columns headed "owner" / "blocker" are picked up.
 *   3. Inline labels — "Next: …", "Blocked: …", "Blocker: …", "Waiting on Aden: …",
 *      "P0 Action: …", "NOW: …" inside a paragraph. A "Waiting on Aden" label
 *      ending the line takes the bullets that follow it.
 * Dated headings ("SYNC CHECKPOINT — 15 December 2026", "## 2026-10-31 NZDT — …",
 * "REPO SYNC — 8 December 2026 …") set sectionDate on the rows beneath, so the
 * caller can drop history. Never throws; unknown text is ignored.
 */
import type { PlanKind, PlanRow } from './types';

const MONTHS: Record<string, number> = {
  jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, sept: 9, oct: 10, nov: 11, dec: 12,
};

/** Clean markdown/escape noise that a Docs export or connector may add. */
export function cleanPlanText(s: string): string {
  return s
    .replace(/\\([#\-_*.()[\]$|>+!~`])/g, '$1')
    .replace(/\*\*|__/g, '')
    .replace(/\u00a0/g, ' ')
    .replace(/[ \t]+/g, ' ')
    .trim();
}

/** Find the first date in a line → YYYY-MM-DD. */
export function findDate(line: string): string | undefined {
  const iso = /\b(20\d\d)-(\d\d)-(\d\d)\b/.exec(line);
  if (iso) return `${iso[1]}-${iso[2]}-${iso[3]}`;
  const dmy = /\b(\d{1,2})\s+(jan|feb|mar|apr|may|jun|jul|aug|sept?|oct|nov|dec)[a-z]*\.?\s+(20\d\d)\b/i.exec(line);
  if (dmy) {
    const m = MONTHS[dmy[2].toLowerCase()];
    return `${dmy[3]}-${String(m).padStart(2, '0')}-${dmy[1].padStart(2, '0')}`;
  }
  return undefined;
}

const KIND_WORDS: Array<[RegExp, PlanKind]> = [
  [/^waiting\s+on\s+aden\b/i, 'WAITING'],
  [/^waiting\b/i, 'WAITING'],
  [/^blocked\b/i, 'BLOCKED'],
  [/^now\b/i, 'NOW'],
  [/^next\b/i, 'NEXT'],
];

function kindOf(word: string): PlanKind | undefined {
  const w = word.trim();
  for (const [re, k] of KIND_WORDS) if (re.test(w)) return k;
  return undefined;
}

/** "NOW", "## NEXT", "**BLOCKED:**", "Waiting on Aden (21 Nov — …):" → kind. */
function headerKind(line: string): PlanKind | undefined {
  const t = line.replace(/^#+\s*/, '').replace(/[:\s]+$/, '').trim();
  if (!t) return undefined;
  const k = kindOf(t);
  if (!k) return undefined;
  // Just the word (or word + a parenthetical / dash note) and nothing else of substance.
  const rest = t.replace(/^(waiting\s+on\s+aden|waiting|blocked|now|next)\b/i, '').trim();
  if (rest === '' || /^\(.*\)$/.test(rest) || /^[—–-]\s*\S.{0,60}$/.test(rest) && !/[.!?]$/.test(rest)) {
    // Avoid "Next package (Commit Cat): reproduce…" style sentences.
    return line.trim().endsWith(':') || rest === '' || /^\(.*\)$/.test(rest) ? k : undefined;
  }
  return undefined;
}

const OWNER_RES: RegExp[] = [
  /\((?:owner|who)\s*[:=]\s*([^)]+)\)/i,
  /\bowner\s*[:=]\s*([A-Z][\w .'-]{0,40}?)(?=[,;.)]|\s—|\s-\s|$)/i,
  /^\[([A-Z][\w .'-]{0,30})\]\s*/,
];
const BLOCKER_RES: RegExp[] = [
  /\bblocker\s*[:=]\s*([^.;]+)/i,
  /\bblocked\s+(?:by|on|until)\s+([^.;]+)/i,
  /\b(?:cannot|can't|can not)\s+start\s+until\s+([^.;]+)/i,
  /\bwaiting\s+on\s+([^.;:]+)/i,
];

export function extractOwner(text: string, kind: PlanKind): string | undefined {
  for (const re of OWNER_RES) { const m = re.exec(text); if (m) return m[1].trim(); }
  if (kind === 'WAITING') return 'Aden';
  if (/\bwaiting\s+on\s+aden\b|\baden['’]s\s+(?:[\w-]+\s+){0,2}(?:call|decision|approval|review|check|test|sign-off)|\bneeds?\s+aden\b|\baden\s+(?:to|must|needs\s+to)\b/i.test(text)) return 'Aden';
  return undefined;
}

export function extractBlocker(text: string): string | undefined {
  for (const re of BLOCKER_RES) {
    const m = re.exec(text);
    if (m) {
      const b = m[1].trim().replace(/[,:]$/, '');
      if (b && b.length <= 200) return b;
    }
  }
  return undefined;
}

function makeRow(kind: PlanKind, rawText: string, via: PlanRow['via'], sectionDate?: string, owner?: string, blocker?: string): PlanRow | undefined {
  let text = cleanPlanText(rawText).replace(/^[-*•+]\s+/, '').replace(/^\d+[.)]\s+/, '').trim();
  if (!text || text.length < 3) return undefined;
  if (/^\[x\]/i.test(text) || /^~~.*~~$/.test(text)) return undefined;
  text = text.replace(/^\[ \]\s*/, '');
  if (text.length > 400) text = text.slice(0, 397).trimEnd() + '…';
  const row: PlanRow = { kind, text, via };
  const o = owner?.trim() || extractOwner(text, kind);
  if (o) row.owner = o;
  const b = blocker?.trim() || (kind === 'BLOCKED' || kind === 'WAITING' ? extractBlocker(text) : extractBlocker(text));
  if (b) row.blocker = b;
  if (kind === 'BLOCKED' && !row.blocker) row.blocker = text;
  if (sectionDate) row.sectionDate = sectionDate;
  return row;
}

function splitCells(line: string): string[] | undefined {
  if (line.includes('|')) {
    const cells = line.replace(/^\|/, '').replace(/\|$/, '').split('|').map(c => c.trim());
    return cells.length >= 2 ? cells : undefined;
  }
  if (line.includes('\t')) {
    const cells = line.split('\t').map(c => c.trim());
    return cells.length >= 2 ? cells : undefined;
  }
  return undefined;
}

const INLINE_RE = /(?:^|[.;!?]\s+|\s—\s|\(\s*)(Waiting on Aden|P0 Action|Next(?: step)?|Blocked|Blocker|NOW)\s*:\s*/g;

/** Sentence after an inline label: stop at the next inline label or the end of the sentence. */
function sentenceAfter(text: string, start: number): string {
  const rest = text.slice(start);
  const stop = /(?:[.!?](?=\s+[A-Z(])|\s(?:Waiting on Aden|P0 Action|Next|Blocked|Blocker|NOW)\s*:)/.exec(rest);
  return (stop ? rest.slice(0, stop.index + (/[.!?]/.test(stop[0][0]) ? 1 : 0)) : rest).trim();
}

export interface ParsePlanOptions { maxRows?: number }

export function parsePlanDoc(src: string, opts: ParsePlanOptions = {}): PlanRow[] {
  const maxRows = opts.maxRows ?? 500;
  const rows: PlanRow[] = [];
  const seen = new Set<string>();
  const push = (r: PlanRow | undefined) => {
    if (!r || rows.length >= maxRows) return;
    const key = `${r.kind}|${r.text.toLowerCase()}`;
    if (seen.has(key)) return;
    seen.add(key);
    rows.push(r);
  };

  let sectionDate: string | undefined;
  let section: PlanKind | undefined;
  let sectionHadBullets = false;
  let inlineListKind: PlanKind | undefined; // "Waiting on Aden:" at end of a line → following bullets
  let tableCols: { owner?: number; blocker?: number; kind?: number; text?: number } | undefined;

  const lines = src.replace(/\r/g, '').split('\n');
  for (const rawLine of lines) {
    const line = cleanPlanText(rawLine);
    if (!line) { inlineListKind = undefined; continue; }
    if (/^-{3,}$|^_{3,}$|^\*{3,}$/.test(line)) { section = undefined; inlineListKind = undefined; tableCols = undefined; continue; }
    const isBullet = /^(?:[-*•+]|\d+[.)])\s+/.test(line);

    // Table rows.
    const cells = splitCells(rawLine.trim());
    if (cells && !/^:?-{2,}/.test(cells[0])) {
      const lower = cells.map(c => cleanPlanText(c).toLowerCase());
      if (lower.some(c => c === 'owner' || c === 'blocker' || c === 'status' || c === 'section')) {
        tableCols = {
          owner: lower.findIndex(c => c === 'owner' || c === 'who'),
          blocker: lower.findIndex(c => c === 'blocker' || c === 'blocked by'),
          kind: lower.findIndex(c => c === 'status' || c === 'section' || c === 'state'),
        };
        const t = lower.findIndex(c => ['item', 'task', 'what', 'row', 'work'].includes(c));
        tableCols.text = t;
        continue;
      }
      const kindIdx = tableCols?.kind !== undefined && tableCols.kind >= 0 ? tableCols.kind : 0;
      const k = kindOf(cleanPlanText(cells[kindIdx] ?? '').replace(/:$/, ''));
      if (k && cleanPlanText(cells[kindIdx]).replace(/:$/, '').split(/\s+/).length <= 4) {
        const textIdx = tableCols?.text !== undefined && tableCols.text >= 0 ? tableCols.text : cells.findIndex((c, i) => i !== kindIdx && c.length > 0 && i !== tableCols?.owner && i !== tableCols?.blocker);
        const owner = tableCols?.owner !== undefined && tableCols.owner >= 0 ? cleanPlanText(cells[tableCols.owner] ?? '') : undefined;
        const blocker = tableCols?.blocker !== undefined && tableCols.blocker >= 0 ? cleanPlanText(cells[tableCols.blocker] ?? '') : undefined;
        if (textIdx >= 0) push(makeRow(k, cells[textIdx], 'table', sectionDate, owner || undefined, blocker && !/^(none|n\/a|-|—)$/i.test(blocker) ? blocker : undefined));
        continue;
      }
    }

    // Headings: dated sections and kind headers.
    const isHeading = /^#{1,6}\s/.test(rawLine.trim()) || (!isBullet && line.length <= 160 && /^[A-Z0-9][A-Z0-9 &/'’()\-—–:]{3,}\b/.test(line) && /—|–/.test(line));
    const hk = !isBullet ? headerKind(line) : undefined;
    if (hk) { section = hk; sectionHadBullets = false; inlineListKind = undefined; const d = findDate(line); if (d) sectionDate = d; continue; }
    if (isHeading) {
      const d = findDate(line);
      if (d) sectionDate = d;
      section = undefined;
      inlineListKind = undefined;
      // A heading paragraph can still carry inline labels — fall through.
    } else if (!isBullet) {
      const d = /^(?:[A-Z][A-Za-z ]{2,40}\s+)?(?:—|–|-)?\s*/.test(line) ? findDate(line.slice(0, 60)) : undefined;
      if (d && /^(?:\d{1,2}\s+\w+\s+20\d\d|20\d\d-\d\d-\d\d|[A-Z][A-Z ]{2,40}\s+[—–-])/.test(line)) sectionDate = d;
    }

    if (isBullet && (section || inlineListKind)) {
      if (section) sectionHadBullets = true;
      push(makeRow((section || inlineListKind)!, line, 'section', sectionDate));
      continue;
    }
    if (section && !isBullet && !isHeading) {
      // Plain lines belong to a section only before its first bullet and when
      // short and undated; a paragraph after the list ends the section.
      if (!sectionHadBullets && line.length <= 240 && !findDate(line.slice(0, 60))) {
        push(makeRow(section, line, 'section', sectionDate));
        continue;
      }
      section = undefined;
    }
    if (!isBullet) inlineListKind = undefined;

    // Inline labels.
    INLINE_RE.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = INLINE_RE.exec(line))) {
      const label = m[1].toLowerCase();
      const kind: PlanKind = label.startsWith('waiting') ? 'WAITING' : label.startsWith('blocked') || label === 'blocker' ? 'BLOCKED' : label === 'now' || label === 'p0 action' ? 'NOW' : 'NEXT';
      const start = m.index + m[0].length;
      const body = sentenceAfter(line, start);
      if (!body) { if (kind === 'WAITING') inlineListKind = 'WAITING'; continue; }
      if (/^\(?(?:superseded|resolved|done\b)/i.test(body)) continue;
      push(makeRow(kind, body, 'inline', sectionDate));
    }
    if (/\bwaiting on aden\b[^:]*:\s*$/i.test(line)) inlineListKind = 'WAITING';
  }
  return rows;
}

/** Keep rows from the last `maxAgeDays` (undated rows are kept), newest-first order preserved. */
export function recentPlanRows(rows: PlanRow[], now: Date, maxAgeDays = 30, cap = 60): PlanRow[] {
  const cutoff = now.getTime() - maxAgeDays * 86_400_000;
  return rows.filter(r => !r.sectionDate || Date.parse(`${r.sectionDate}T12:00:00Z`) >= cutoff).slice(0, cap);
}

/** Which project does a row belong to? Matches project name, id, repo name and plan_keywords. */
export function matchRowToProject(row: PlanRow, projects: Array<{ id: string; name: string; repo?: string; plan_keywords?: string[] }>): string | undefined {
  const t = ` ${row.text.toLowerCase()} `;
  let best: { id: string; score: number } | undefined;
  for (const p of projects) {
    const terms = new Set<string>([p.name, p.id, ...(p.repo ? [p.repo.split('/')[1]] : []), ...(p.plan_keywords ?? [])]
      .filter(Boolean).map(s => s.toLowerCase()).filter(s => s.length >= 3));
    let score = 0;
    for (const term of terms) {
      const re = new RegExp(`(^|[^a-z0-9])${term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}([^a-z0-9]|$)`, 'i');
      if (re.test(t)) score += term.length;
    }
    if (score > 0 && (!best || score > best.score)) best = { id: p.id, score };
  }
  return best?.id;
}
