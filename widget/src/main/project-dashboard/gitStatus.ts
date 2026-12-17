/**
 * Local source — `git status --porcelain=v2 --branch` per configured folder.
 * Read-only: no fetch, so ahead/behind is relative to the last fetch.
 */
import { execFile } from 'child_process';
import type { LocalGitStatus } from './types';

export function parsePorcelainV2(folder: string, out: string): LocalGitStatus {
  const st: LocalGitStatus = { folder, ahead: 0, behind: 0, changed: 0, untracked: 0 };
  for (const line of out.split(/\r?\n/)) {
    if (!line) continue;
    if (line.startsWith('# branch.head ')) {
      const b = line.slice(14).trim();
      st.branch = b === '(detached)' ? 'detached HEAD' : b;
    } else if (line.startsWith('# branch.upstream ')) {
      st.upstream = line.slice(18).trim();
    } else if (line.startsWith('# branch.ab ')) {
      const m = /\+(\d+)\s+-(\d+)/.exec(line);
      if (m) { st.ahead = Number(m[1]); st.behind = Number(m[2]); }
    } else if (line.startsWith('1 ') || line.startsWith('2 ') || line.startsWith('u ')) {
      st.changed++;
    } else if (line.startsWith('? ')) {
      st.untracked++;
    }
  }
  return st;
}

export type GitRunner = (args: string[], cwd: string) => Promise<string>;

export const defaultGitRunner: GitRunner = (args, cwd) => new Promise((resolve, reject) => {
  execFile('git', args, { cwd, timeout: 10_000, windowsHide: true, maxBuffer: 4 * 1024 * 1024, env: { ...process.env, GIT_OPTIONAL_LOCKS: '0', GIT_TERMINAL_PROMPT: '0' } }, (err, stdout) => {
    if (err) reject(err); else resolve(String(stdout));
  });
});

export async function localGitStatus(folder: string, run: GitRunner = defaultGitRunner): Promise<LocalGitStatus> {
  try {
    const st = parsePorcelainV2(folder, await run(['status', '--porcelain=v2', '--branch'], folder));
    try { st.lastCommitDate = (await run(['log', '-1', '--format=%cI'], folder)).trim() || undefined; } catch { /* empty repo */ }
    return st;
  } catch (err) {
    const code = (err as NodeJS.ErrnoException)?.code;
    const msg = code === 'ENOENT' ? 'folder or git not found' : /not a git repository/i.test(String((err as Error)?.message)) ? 'not a git repository' : 'git status failed';
    return { folder, ahead: 0, behind: 0, changed: 0, untracked: 0, error: msg };
  }
}
