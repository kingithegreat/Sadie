/**
 * Project Dashboard — shared types (main process; the renderer mirrors the
 * snapshot shape in shared/types.ts). Nothing in a snapshot is secret: the
 * snapshot is cached to disk as-is and sent to the renderer.
 */

export type RegistryStatus = 'active' | 'waiting_on_aden' | 'blocked' | 'paused' | 'done';
export type DerivedStatus = 'on_track' | 'waiting_on_aden' | 'blocked' | 'stale' | 'paused' | 'done';

/** One project, in the aden-hub projects.yaml shape (in-app settings use the same). */
export interface ProjectConfig {
  id: string;
  name: string;
  one_line_goal?: string;
  status?: RegistryStatus;
  next_step?: string;
  blocker?: string;
  owner?: string;
  /** "owner/name" or a GitHub URL. */
  repo?: string;
  /** Google Doc id or URL. */
  drive_doc?: string;
  live_url?: string;
  local_folder?: string;
  last_checked?: string;
  evidence?: string | string[];
  /** In-app only: words that tie Current Plan rows to this project. */
  plan_keywords?: string[];
  /** Validation problems found while reading this entry (not persisted). */
  configErrors?: string[];
}

export interface DashboardSettings {
  projects: ProjectConfig[];
  github: { owner: string; credentialName: string };
  drive: { credentialName: string; planDocName: string; planDocId?: string };
  hub: { repo: string; enabled: boolean };
  staleDays: number;
  ollamaSummaries: boolean;
  ollamaModel?: string;
}

export type SourceId = 'github' | 'drive' | 'local' | 'live' | 'ollama' | 'hub';

export interface SourceState {
  id: SourceId;
  ok: boolean;
  /** Short badge text, e.g. "GitHub token missing". */
  badge?: string;
  detail?: string;
  /** e.g. 'authenticated' | 'unauthenticated' for GitHub. */
  mode?: string;
}

export interface CiSummary {
  state: 'success' | 'failure' | 'pending' | 'none';
  /** e.g. "12 passed, 1 failed". */
  detail?: string;
}

export interface PullSummary {
  number: number;
  title: string;
  url: string;
  draft: boolean;
  author?: string;
  updatedAt?: string;
  headSha?: string;
  ci?: CiSummary;
}

export interface RepoSummary {
  fullName: string;
  url: string;
  private: boolean;
  archived: boolean;
  defaultBranch: string;
  headSha?: string;
  lastCommit?: { sha: string; message: string; date: string; author?: string; url?: string };
  pushedAt?: string;
  openIssues: number;
  openPulls: PullSummary[];
  ci?: CiSummary;
  /** True when only the repo listing was read (rate-limit budget). */
  shallow?: boolean;
  error?: string;
}

export type PlanKind = 'NOW' | 'NEXT' | 'BLOCKED' | 'WAITING';

export interface PlanRow {
  kind: PlanKind;
  text: string;
  owner?: string;
  blocker?: string;
  /** Date of the plan section the row sits under, when one was found. */
  sectionDate?: string;
  /** How the row was recognised (header section, table, inline label). */
  via: 'section' | 'table' | 'inline';
}

export interface LocalGitStatus {
  folder: string;
  branch?: string;
  upstream?: string;
  ahead: number;
  behind: number;
  changed: number;
  untracked: number;
  lastCommitDate?: string;
  error?: string;
}

export interface LiveCheck {
  url: string;
  up: boolean;
  status?: number;
  ms?: number;
  error?: string;
}

export interface WaitingItem {
  projectId?: string;
  projectName?: string;
  kind: 'draft_pr' | 'plan_owner' | 'plan_blocked' | 'hub_file' | 'registry';
  text: string;
  url?: string;
  source: SourceId;
}

export interface RegistryEntryError {
  index: number;
  id?: string;
  errors: string[];
}

export interface ProjectCard {
  id: string;
  name: string;
  goal?: string;
  status: DerivedStatus;
  /** Why that status — each reason maps to a documented rule. */
  statusReasons: string[];
  lastActivity?: string;
  nextStep?: string;
  blocker?: string;
  owner?: string;
  repo?: RepoSummary;
  planRows: PlanRow[];
  local?: LocalGitStatus;
  live?: LiveCheck;
  summary?: string;
  links: { repo?: string; prs?: string; doc?: string; site?: string };
  configErrors?: string[];
}

export interface DashboardSnapshot {
  refreshedAt: string;
  projectSource: 'aden-hub' | 'in-app';
  projectSourceDetail?: string;
  sources: SourceState[];
  waiting: WaitingItem[];
  cards: ProjectCard[];
  otherRepos: RepoSummary[];
  registryErrors: RegistryEntryError[];
  /** Recent plan rows that matched no project (shown under "Current Plan — other"). */
  unassignedPlanRows?: PlanRow[];
  planDoc?: { name: string; url?: string; modifiedTime?: string };
}
