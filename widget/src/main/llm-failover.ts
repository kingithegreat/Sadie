/**
 * Main-process AI Provider Auto-Failover & Speed Guard execution engine.
 *
 * Wraps provider execution with bounded timeouts, automatic retryable failover
 * across the prioritized provider chain, and local Ollama availability probing.
 */

import * as http from 'http';
import * as https from 'https';
import { DEFAULT_OLLAMA_URL } from '../shared/constants';
import {
  buildProviderFailoverChain,
  isRetryableProviderError,
  type FailoverAttempt,
  type FailoverSummary,
  type FailoverTarget,
} from '../shared/llm-failover';

/** Default speed-guard timeout per provider attempt (ms). */
export const DEFAULT_FAILOVER_TIMEOUT_MS = 20_000;

/** Strict timeout for probing local Ollama `/api/tags` (ms). */
export const OLLAMA_TAG_PROBE_TIMEOUT_MS = 2_500;

export interface FailoverExecutionOptions {
  timeoutMs?: number;
}

export interface FailoverExecutionResult<T> {
  value: T;
  summary: FailoverSummary;
}

export interface FailoverStatusResult {
  chain: FailoverTarget[];
  ollamaReachable: boolean;
  ollamaModels: string[];
  healthyCount: number;
}

export interface InspectFailoverOptions {
  timeoutMs?: number;
  activeCliProviders?: string[];
  probeOllamaFn?: (
    ollamaUrl: string,
    timeoutMs: number,
  ) => Promise<{ reachable: boolean; models: string[] }>;
}

export class FailoverExecutionError extends Error {
  readonly attempts: FailoverAttempt[];
  readonly retryable: boolean;

  constructor(message: string, attempts: FailoverAttempt[], retryable: boolean, cause?: unknown) {
    super(message);
    this.name = 'FailoverExecutionError';
    this.attempts = attempts;
    this.retryable = retryable;
    if (cause !== undefined) {
      (this as Error & { cause?: unknown }).cause = cause;
    }
  }
}

function extractErrorMessage(err: unknown): string {
  if (err instanceof Error && err.message.trim()) {
    return err.message.trim();
  }
  if (typeof err === 'string' && err.trim()) {
    return err.trim();
  }
  if (err && typeof err === 'object') {
    const msg = (err as Record<string, unknown>).message;
    if (typeof msg === 'string' && msg.trim()) {
      return msg.trim();
    }
  }
  return 'Unknown provider error';
}

function runWithTimeout<T>(
  operation: () => Promise<T>,
  targetLabel: string,
  timeoutMs: number,
): Promise<T> {
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
    return operation();
  }

  return new Promise<T>((resolve, reject) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      const err = new Error(`${targetLabel} aborted due to timeout after ${timeoutMs}ms`);
      err.name = 'TimeoutError';
      reject(err);
    }, timeoutMs);

    // Ensure the timer never keeps Node/Electron alive unnecessarily if unref is available.
    if (typeof timer.unref === 'function') {
      timer.unref();
    }

    Promise.resolve()
      .then(operation)
      .then(
        (result) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          resolve(result);
        },
        (err) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          reject(err);
        },
      );
  });
}

/**
 * Executes an LLM call across `targets` in priority order with bounded
 * speed-guard timeouts. Advances on retryable provider errors (`429`, `5xx`,
 * network/timeout failures) and stops immediately on non-retryable auth or
 * user-abort errors.
 */
export async function executeWithProviderFailover<T>(
  targets: FailoverTarget[],
  runner: (target: FailoverTarget) => Promise<T>,
  options?: FailoverExecutionOptions,
): Promise<FailoverExecutionResult<T>> {
  if (!Array.isArray(targets) || targets.length === 0) {
    throw new FailoverExecutionError(
      'No AI providers are configured or available in the failover chain.',
      [],
      false,
    );
  }

  const timeoutMs =
    typeof options?.timeoutMs === 'number' && options.timeoutMs > 0
      ? options.timeoutMs
      : DEFAULT_FAILOVER_TIMEOUT_MS;

  const attempts: FailoverAttempt[] = [];
  const firstTarget = targets[0];

  for (let index = 0; index < targets.length; index++) {
    const target = targets[index];
    const startedAt = Date.now();

    try {
      const value = await runWithTimeout(() => runner(target), target.label, timeoutMs);
      const latencyMs = Math.max(0, Date.now() - startedAt);
      attempts.push({
        targetId: target.id,
        label: target.label,
        ok: true,
        latencyMs,
      });

      const failedOver = index > 0;
      const summary: FailoverSummary = {
        usedTarget: target,
        failedOver,
        ...(failedOver ? { fallbackFrom: firstTarget.label } : {}),
        attempts,
      };
      return { value, summary };
    } catch (err) {
      const latencyMs = Math.max(0, Date.now() - startedAt);
      const retryable = isRetryableProviderError(err);
      const message = extractErrorMessage(err);

      attempts.push({
        targetId: target.id,
        label: target.label,
        ok: false,
        latencyMs,
        error: message,
        retryable,
      });

      if (!retryable) {
        throw new FailoverExecutionError(
          `Provider ${target.label} failed with non-retryable error: ${message}`,
          attempts,
          false,
          err,
        );
      }
    }
  }

  const detail = attempts
    .map((attempt) => `${attempt.label} (${attempt.error || 'failed'})`)
    .join('; ');
  throw new FailoverExecutionError(
    `All ${attempts.length} AI provider(s) failed: ${detail}`,
    attempts,
    true,
  );
}

function fetchJsonBounded(urlString: string, timeoutMs: number): Promise<unknown | null> {
  return new Promise((resolve) => {
    try {
      const parsed = new URL(urlString);
      const client = parsed.protocol === 'https:' ? https : http;
      let settled = false;

      const finish = (value: unknown | null): void => {
        if (settled) return;
        settled = true;
        clearTimeout(hardTimer);
        resolve(value);
      };

      const req = client.get(parsed, { timeout: timeoutMs }, (res) => {
        if (!res.statusCode || res.statusCode < 200 || res.statusCode >= 300) {
          res.resume();
          finish(null);
          return;
        }
        let raw = '';
        res.setEncoding('utf8');
        res.on('data', (chunk) => {
          if (raw.length < 512 * 1024) raw += chunk;
        });
        res.on('end', () => {
          try {
            finish(JSON.parse(raw));
          } catch {
            finish(null);
          }
        });
        res.on('error', () => finish(null));
      });

      const hardTimer = setTimeout(() => {
        req.destroy();
        finish(null);
      }, timeoutMs);
      if (typeof hardTimer.unref === 'function') {
        hardTimer.unref();
      }

      req.on('timeout', () => {
        req.destroy();
        finish(null);
      });
      req.on('error', () => finish(null));
    } catch {
      resolve(null);
    }
  });
}

/**
 * Probes local Ollama `/api/tags` with a strict timeout and returns reachability
 * plus installed model names. Never throws.
 */
export async function probeOllamaTags(
  ollamaUrl?: string,
  timeoutMs: number = OLLAMA_TAG_PROBE_TIMEOUT_MS,
): Promise<{ reachable: boolean; models: string[] }> {
  const base = (ollamaUrl || DEFAULT_OLLAMA_URL).trim().replace(/\/+$/, '');
  if (!base) {
    return { reachable: false, models: [] };
  }

  const data = await fetchJsonBounded(`${base}/api/tags`, timeoutMs);
  if (!data || typeof data !== 'object') {
    return { reachable: false, models: [] };
  }

  const rawModels = Array.isArray((data as { models?: unknown }).models)
    ? ((data as { models: unknown[] }).models)
    : [];

  const models: string[] = [];
  for (const item of rawModels) {
    if (!item || typeof item !== 'object') continue;
    const record = item as Record<string, unknown>;
    const name =
      typeof record.name === 'string' && record.name.trim()
        ? record.name.trim()
        : typeof record.model === 'string' && record.model.trim()
          ? record.model.trim()
          : '';
    if (name && !models.includes(name)) {
      models.push(name);
    }
  }

  return { reachable: true, models };
}

/**
 * Probes local Ollama `/api/tags` (2.5s timeout) and builds the effective
 * failover chain plus health summary for the given settings.
 */
export async function inspectFailoverStatus(
  settings: Record<string, unknown>,
  options?: InspectFailoverOptions,
): Promise<FailoverStatusResult> {
  const safeSettings =
    settings && typeof settings === 'object' ? settings : {};
  const configuredUrl =
    typeof safeSettings.ollamaUrl === 'string' && safeSettings.ollamaUrl.trim()
      ? safeSettings.ollamaUrl.trim()
      : DEFAULT_OLLAMA_URL;
  const timeoutMs =
    typeof options?.timeoutMs === 'number' && options.timeoutMs > 0
      ? options.timeoutMs
      : OLLAMA_TAG_PROBE_TIMEOUT_MS;

  const probeFn = options?.probeOllamaFn ?? probeOllamaTags;
  const { reachable: ollamaReachable, models: ollamaModels } = await probeFn(
    configuredUrl,
    timeoutMs,
  );

  const chain = buildProviderFailoverChain(safeSettings, {
    ollamaReachable,
    ollamaModels,
    activeCliProviders: options?.activeCliProviders,
  });

  const healthyCount = chain.filter((target) => {
    if (target.kind === 'ollama-local') {
      return ollamaReachable && ollamaModels.length > 0;
    }
    return true;
  }).length;

  return {
    chain,
    ollamaReachable,
    ollamaModels,
    healthyCount,
  };
}
