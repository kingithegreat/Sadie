/**
 * Dashboard settings (<userData>/project-dashboard.json) and snapshot cache
 * (<userData>/project-dashboard-cache.json). Neither file may hold a secret:
 * settings only name credentials, and the cache is checked against every
 * token used during the refresh before it is written (fail closed).
 */
import fs from 'fs';
import path from 'path';
import { normaliseRepo } from './registry';
import type { DashboardSettings, DashboardSnapshot, ProjectConfig } from './types';

export const DEFAULT_PROJECTS: ProjectConfig[] = [
  { id: 'sadie', name: 'HomeBot (Sadie)', one_line_goal: 'Desktop assistant + Media Studio', repo: 'kingithegreat/Sadie', plan_keywords: ['HomeBot', 'Sadie', 'Creator Suite', 'Media Studio', 'Clip Studio'] },
  { id: 'nuvu-radio', name: 'Nuvu Radio', one_line_goal: 'Online radio station', repo: 'kingithegreat/nuvu-radio', live_url: 'https://nuvu-radio.vercel.app', plan_keywords: ['Nuvu', 'Radio Station'] },
  { id: 'business-flow', name: 'Business Flow', repo: 'kingithegreat/bussnessbuilder', plan_keywords: ['Business Flow', 'BusinessFlow', 'bussnessbuilder'] },
  { id: 'comand', name: 'comand', repo: 'kingithegreat/comand' },
  { id: 'website', name: 'kingithegreat.github.io', repo: 'kingithegreat/kingithegreat.github.io', live_url: 'https://kingithegreat.github.io' },
  { id: 'mission-control', name: 'Mission Control', repo: 'kingithegreat/mission-control', plan_keywords: ['mission-control', 'Mission Control'] },
];

export function defaultSettings(): DashboardSettings {
  return {
    projects: DEFAULT_PROJECTS.map(p => ({ ...p, plan_keywords: p.plan_keywords ? [...p.plan_keywords] : undefined })),
    github: { owner: 'kingithegreat', credentialName: 'GitHub' },
    drive: { credentialName: 'Google Drive', planDocName: 'HomeBot — Current Plan' },
    hub: { repo: 'kingithegreat/aden-hub', enabled: true },
    staleDays: 14,
    ollamaSummaries: false,
    ollamaModel: 'llama3.2',
  };
}

const s = (v: unknown, max = 400): string | undefined => (typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : undefined);

/** Coerce untrusted input (renderer or disk) into settings. Unknown keys are dropped. */
export function sanitiseSettings(input: unknown): DashboardSettings {
  const d = defaultSettings();
  const o = input && typeof input === 'object' ? (input as Record<string, unknown>) : {};
  const out: DashboardSettings = { ...d };
  if (Array.isArray(o.projects)) {
    const seen = new Set<string>();
    out.projects = [];
    for (const raw of o.projects.slice(0, 100)) {
      if (!raw || typeof raw !== 'object') continue;
      const r = raw as Record<string, unknown>;
      const name = s(r.name, 120);
      let id = s(r.id, 64)?.toLowerCase().replace(/[^a-z0-9_.-]+/g, '-') || name?.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
      if (!id || !name) continue;
      while (seen.has(id)) id = `${id}-2`;
      seen.add(id);
      const p: ProjectConfig = { id, name };
      const goal = s(r.one_line_goal); if (goal) p.one_line_goal = goal;
      const repo = normaliseRepo(s(r.repo, 200)); if (repo) p.repo = repo;
      const doc = s(r.drive_doc, 300); if (doc) p.drive_doc = doc;
      const url = s(r.live_url, 300); if (url && /^https?:\/\//i.test(url)) p.live_url = url;
      const folder = s(r.local_folder, 500); if (folder) p.local_folder = folder;
      const next = s(r.next_step); if (next) p.next_step = next;
      const blocker = s(r.blocker); if (blocker) p.blocker = blocker;
      const owner = s(r.owner, 80); if (owner) p.owner = owner;
      if (typeof r.status === 'string' && ['active', 'waiting_on_aden', 'blocked', 'paused', 'done'].includes(r.status)) p.status = r.status as ProjectConfig['status'];
      const kw = Array.isArray(r.plan_keywords) ? r.plan_keywords : typeof r.plan_keywords === 'string' ? r.plan_keywords.split(',') : [];
      const kws = kw.map(k => s(k, 60)).filter((k): k is string => !!k).slice(0, 20);
      if (kws.length) p.plan_keywords = kws;
      out.projects.push(p);
    }
  }
  const gh = (o.github && typeof o.github === 'object' ? o.github : {}) as Record<string, unknown>;
  out.github = { owner: s(gh.owner, 80) ?? d.github.owner, credentialName: s(gh.credentialName, 80) ?? d.github.credentialName };
  const dr = (o.drive && typeof o.drive === 'object' ? o.drive : {}) as Record<string, unknown>;
  out.drive = { credentialName: s(dr.credentialName, 80) ?? d.drive.credentialName, planDocName: s(dr.planDocName, 200) ?? d.drive.planDocName };
  const docId = s(dr.planDocId, 300); if (docId) out.drive.planDocId = docId;
  const hub = (o.hub && typeof o.hub === 'object' ? o.hub : {}) as Record<string, unknown>;
  out.hub = { repo: normaliseRepo(s(hub.repo, 200)) ?? d.hub.repo, enabled: hub.enabled !== false };
  const sd = Number(o.staleDays); if (Number.isFinite(sd) && sd >= 1 && sd <= 365) out.staleDays = Math.round(sd);
  out.ollamaSummaries = o.ollamaSummaries === true;
  const model = s(o.ollamaModel, 80); if (model && /^[\w.:/-]+$/.test(model)) out.ollamaModel = model;
  return out;
}

/** Field names that must never appear in settings or cache files. */
const SECRET_KEY_RE = /^(token|access_?token|refresh_?token|client_?secret|password|secret|api_?key|authorization|pat)$/i;

/** Throws when `json` contains a secret value or a secret-looking key. */
export function assertNoSecrets(json: string, secrets: Array<string | undefined>): void {
  for (const sec of secrets) {
    if (sec && sec.length >= 6 && json.includes(sec)) throw new Error('refusing to write: a credential value would be stored in plain text');
  }
  const walk = (v: unknown): void => {
    if (Array.isArray(v)) { v.forEach(walk); return; }
    if (v && typeof v === 'object') {
      for (const [k, val] of Object.entries(v)) {
        if (SECRET_KEY_RE.test(k) && val !== undefined && val !== null && val !== '') throw new Error(`refusing to write: secret-looking field "${k}"`);
        walk(val);
      }
    }
  };
  walk(JSON.parse(json));
  // Common token shapes (GitHub PATs, Google OAuth tokens) as a last guard.
  if (/\b(gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|ya29\.[A-Za-z0-9_-]{20,}|1\/\/0[A-Za-z0-9_-]{20,})/.test(json)) {
    throw new Error('refusing to write: text that looks like an access token');
  }
}

function writeAtomic(file: string, json: string): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp-${process.pid}`;
  fs.writeFileSync(tmp, json, { encoding: 'utf8', mode: 0o600 });
  fs.renameSync(tmp, file);
}

export class DashboardFiles {
  constructor(private readonly dir: string) {}
  get settingsPath(): string { return path.join(this.dir, 'project-dashboard.json'); }
  get cachePath(): string { return path.join(this.dir, 'project-dashboard-cache.json'); }

  loadSettings(): DashboardSettings {
    try { return sanitiseSettings(JSON.parse(fs.readFileSync(this.settingsPath, 'utf8'))); }
    catch { return defaultSettings(); }
  }

  saveSettings(input: unknown): DashboardSettings {
    const clean = sanitiseSettings(input);
    const json = JSON.stringify(clean, null, 2);
    assertNoSecrets(json, []);
    writeAtomic(this.settingsPath, json);
    return clean;
  }

  loadCache(): DashboardSnapshot | undefined {
    try {
      const v = JSON.parse(fs.readFileSync(this.cachePath, 'utf8')) as DashboardSnapshot;
      return v && typeof v.refreshedAt === 'string' && Array.isArray(v.cards) ? v : undefined;
    } catch { return undefined; }
  }

  saveCache(snap: DashboardSnapshot, secrets: Array<string | undefined>): void {
    const json = JSON.stringify(snap);
    assertNoSecrets(json, secrets);
    writeAtomic(this.cachePath, json);
  }
}
