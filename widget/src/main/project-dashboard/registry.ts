/**
 * aden-hub registry parsing: projects.yaml validation and WAITING_ON_ADEN.md.
 * Pure functions — fetching lives in adenHub.ts.
 */
import { parseYamlSubset, YamlError, type YamlValue } from './yamlSubset';
import type { ProjectConfig, RegistryEntryError, RegistryStatus } from './types';

export const REGISTRY_STATUSES: RegistryStatus[] = ['active', 'waiting_on_aden', 'blocked', 'paused', 'done'];
const STRING_FIELDS = ['name', 'one_line_goal', 'next_step', 'blocker', 'owner', 'repo', 'drive_doc', 'live_url', 'local_folder', 'last_checked'] as const;
const KNOWN_FIELDS = new Set<string>(['id', 'status', 'evidence', 'plan_keywords', ...STRING_FIELDS]);

export interface RegistryParseResult {
  projects: ProjectConfig[];
  errors: RegistryEntryError[];
  /** Whole-file problem (bad YAML / wrong shape); projects is empty when set. */
  fatal?: string;
}

const REPO_RE = /^(?:https?:\/\/github\.com\/)?([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+?)(?:\.git)?\/?$/;

export function normaliseRepo(repo: string | undefined): string | undefined {
  if (!repo) return undefined;
  const m = REPO_RE.exec(repo.trim());
  return m ? `${m[1]}/${m[2]}` : undefined;
}

function asText(v: YamlValue): string | undefined {
  if (v === null || v === undefined) return undefined;
  if (typeof v === 'boolean') return String(v);
  if (typeof v === 'string') return v;
  return undefined;
}

/** Validate one registry entry. Returns the project (when usable) and its problems. */
export function validateProjectEntry(raw: YamlValue, index: number): { project?: ProjectConfig; errors: string[] } {
  const errors: string[] = [];
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { errors: ['entry is not a mapping of fields'] };
  const id = asText(raw.id);
  let idOk = false;
  if (!id) errors.push('missing id');
  else if (!/^[a-z0-9][a-z0-9_.-]{0,63}$/i.test(id)) errors.push(`id "${id}" must be letters, digits, - _ . (max 64)`);
  else idOk = true;
  const p: ProjectConfig = { id: id || `entry-${index + 1}`, name: '' };
  for (const f of STRING_FIELDS) {
    const v = raw[f];
    if (v === undefined || v === null) continue;
    const s = asText(v);
    if (s === undefined) { errors.push(`${f} must be text`); continue; }
    (p as unknown as Record<string, string>)[f] = s.trim();
  }
  if (!p.name) { if (id) p.name = id; errors.push('missing name'); }
  const st = asText(raw.status);
  if (raw.status !== undefined && raw.status !== null) {
    if (st && (REGISTRY_STATUSES as string[]).includes(st)) p.status = st as RegistryStatus;
    else errors.push(`status "${st ?? typeof raw.status}" must be one of ${REGISTRY_STATUSES.join(' | ')}`);
  }
  if (p.repo) {
    const n = normaliseRepo(p.repo);
    if (n) p.repo = n; else { errors.push(`repo "${p.repo}" must be owner/name or a github.com URL`); delete p.repo; }
  }
  if (p.live_url && !/^https?:\/\//i.test(p.live_url)) { errors.push(`live_url "${p.live_url}" must start with http:// or https://`); delete p.live_url; }
  const ev = raw.evidence;
  if (ev !== undefined && ev !== null) {
    if (typeof ev === 'string') p.evidence = ev;
    else if (Array.isArray(ev) && ev.every(e => typeof e === 'string')) p.evidence = ev as string[];
    else errors.push('evidence must be text or a list of text');
  }
  const kw = raw.plan_keywords;
  if (kw !== undefined && kw !== null) {
    if (Array.isArray(kw) && kw.every(e => typeof e === 'string')) p.plan_keywords = kw as string[];
    else errors.push('plan_keywords must be a list of text');
  }
  for (const k of Object.keys(raw)) if (!KNOWN_FIELDS.has(k)) errors.push(`unknown field "${k}" (ignored)`);
  // An entry with a valid id is still shown; bad fields are dropped and
  // reported so the card carries an error badge instead of crashing.
  if (idOk && errors.length) p.configErrors = errors.slice();
  return { project: idOk ? p : undefined, errors };
}

/** Parse projects.yaml. Accepts a top-level list or a `projects:` key. Never throws. */
export function parseProjectsYaml(src: string): RegistryParseResult {
  let doc: YamlValue;
  try {
    doc = parseYamlSubset(src);
  } catch (err) {
    const msg = err instanceof YamlError ? err.message : 'could not read YAML';
    return { projects: [], errors: [], fatal: `projects.yaml is not valid YAML (${msg})` };
  }
  let list: YamlValue = doc;
  if (doc && typeof doc === 'object' && !Array.isArray(doc)) list = doc.projects ?? null;
  if (!Array.isArray(list)) return { projects: [], errors: [], fatal: 'projects.yaml must be a list of projects (or have a top-level "projects:" list)' };
  const projects: ProjectConfig[] = [];
  const errors: RegistryEntryError[] = [];
  const seen = new Set<string>();
  list.forEach((entry, i) => {
    const { project, errors: errs } = validateProjectEntry(entry, i);
    const all = [...errs];
    if (project && seen.has(project.id)) { all.push(`duplicate id "${project.id}" (entry skipped)`); }
    if (all.length) {
      const id = entry && typeof entry === 'object' && !Array.isArray(entry) ? asText(entry.id) : undefined;
      errors.push({ index: i, id, errors: all });
    }
    if (project && !seen.has(project.id)) { seen.add(project.id); projects.push(project); }
  });
  return { projects, errors };
}

export interface WaitingFileItem { text: string; project?: string }

/**
 * WAITING_ON_ADEN.md → open items. Bullets ("- ", "* ", "1. ") and unchecked
 * task boxes count; checked boxes ("- [x]") and struck-through items are done
 * and skipped. A "## Heading" names the project for the bullets under it.
 */
export function parseWaitingMarkdown(src: string, maxItems = 50): WaitingFileItem[] {
  const out: WaitingFileItem[] = [];
  let heading: string | undefined;
  let inFence = false;
  for (const raw of src.replace(/\r/g, '').split('\n')) {
    const line = raw.trim();
    if (line.startsWith('```')) { inFence = !inFence; continue; }
    if (inFence || !line) continue;
    const h = /^#{2,6}\s+(.+?)\s*#*$/.exec(line);
    if (h) { heading = h[1].trim(); continue; }
    if (/^#\s/.test(line)) { heading = undefined; continue; }
    const b = /^(?:[-*+]|\d+[.)])\s+(.*)$/.exec(line);
    if (!b) continue;
    let text = b[1].trim();
    const box = /^\[( |x|X)\]\s*(.*)$/.exec(text);
    if (box) { if (box[1] !== ' ') continue; text = box[2].trim(); }
    if (/^~~.*~~$/.test(text) || !text) continue;
    text = text.replace(/\*\*(.+?)\*\*/g, '$1').replace(/`([^`]+)`/g, '$1');
    out.push({ text: text.slice(0, 400), project: heading });
    if (out.length >= maxItems) break;
  }
  return out;
}
