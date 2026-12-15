import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { isWithinHomeDir } from './home-boundary';

const SENSITIVE_HOME_SEGMENTS = new Set([
  '.ssh',
  '.aws',
  '.gnupg',
  '.kube',
  '.azure',
  '.docker',
  '.npmrc',
  '.netrc',
  '.git-credentials',
  '.pypirc',
]);

const SENSITIVE_SUBPATHS: readonly string[][] = [
  ['appdata', 'local', 'google', 'chrome', 'user data'],
  ['appdata', 'local', 'microsoft', 'edge', 'user data'],
  ['appdata', 'local', 'bravesoftware', 'brave-browser', 'user data'],
  ['appdata', 'roaming', 'mozilla', 'firefox', 'profiles'],
  ['appdata', 'roaming', 'homebot'],
  ['appdata', 'roaming', 'sadie-widget'],
  ['library', 'application support', 'google', 'chrome'],
  ['library', 'application support', 'firefox', 'profiles'],
  ['library', 'application support', 'homebot'],
  ['.config', 'google-chrome'],
  ['.config', 'homebot'],
];

const SAFE_ENV_TEMPLATE_RE = /^\.env\.(example|sample|template|dist)$/i;

/**
 * Resolve a path through symlinks/junctions by canonicalizing the target (if it
 * exists) or its nearest existing ancestor (for files about to be created).
 */
export function canonicalizeExistingAncestor(resolvedPath: string): string {
  try {
    return fs.realpathSync(resolvedPath);
  } catch {
    let cursor = resolvedPath;
    const suffixParts: string[] = [];
    while (true) {
      const parent = path.dirname(cursor);
      if (parent === cursor) return resolvedPath;
      suffixParts.unshift(path.basename(cursor));
      cursor = parent;
      try {
        const realAncestor = fs.realpathSync(cursor);
        return path.join(realAncestor, ...suffixParts);
      } catch {
        // Continue walking up to nearest existing directory.
      }
    }
  }
}

/**
 * Returns a human-readable denial reason if `resolvedPath` targets a sensitive
 * credential store, browser profile, HomeBot's own secret config, or `.env` file.
 */
export function isSensitivePath(resolvedPath: string, homeDir: string = os.homedir()): string | null {
  const baseName = path.basename(resolvedPath).toLowerCase();
  if ((baseName === '.env' || baseName.startsWith('.env.')) && !SAFE_ENV_TEMPLATE_RE.test(baseName)) {
    return 'Access denied: .env secret files are protected from automatic AI access';
  }

  const rel = path.relative(path.resolve(homeDir), path.resolve(resolvedPath));
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) return null;

  const parts = rel.split(path.sep).map((p) => p.toLowerCase()).filter(Boolean);
  if (parts.length === 0) return null;

  if (SENSITIVE_HOME_SEGMENTS.has(parts[0])) {
    return `Access denied: sensitive credential location (~/${parts[0]}) is protected`;
  }

  for (const blocked of SENSITIVE_SUBPATHS) {
    if (parts.length >= blocked.length && blocked.every((seg, idx) => parts[idx] === seg)) {
      return `Access denied: protected application/profile directory (${blocked.join('/')})`;
    }
  }

  return null;
}

/**
 * Confine a user/LLM-supplied filesystem path to the user's home directory,
 * rejecting symlink/junction escapes and sensitive credential/profile locations.
 */
export function resolveWithinHome(filePath: string): { resolved: string } | { error: string } {
  if (typeof filePath !== 'string' || filePath.length === 0) {
    return { error: 'Access denied: path must be within home directory' };
  }
  const home = os.homedir();
  const realHome = canonicalizeExistingAncestor(path.resolve(home));
  const resolved = path.resolve(filePath.replace(/^~/, home));
  if (!isWithinHomeDir(resolved, home)) {
    return { error: 'Access denied: path must be within home directory' };
  }
  const canonical = canonicalizeExistingAncestor(resolved);
  if (!isWithinHomeDir(canonical, realHome) && !isWithinHomeDir(canonical, home)) {
    return { error: 'Access denied: symlink or junction escapes home directory' };
  }
  const sensitiveReason = isSensitivePath(canonical, realHome) || isSensitivePath(resolved, home);
  if (sensitiveReason) {
    return { error: sensitiveReason };
  }
  return { resolved };
}
