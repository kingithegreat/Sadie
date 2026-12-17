/**
 * When should a scheduled automation next run?
 *
 * The timers used to be plain setInterval(ms) armed at boot, so every app
 * restart reset the clock: a "every 24 hours" automation on a PC restarted
 * daily, or an app reopened each morning, never fired at all. The schedule
 * now counts from the last run (or, before the first run, from when the
 * automation was created), so a run that came due while HomeBot was closed
 * happens shortly after it starts again — once, not once per missed slot.
 */

/** Never fire sooner than this after arming (lets the app settle at boot). */
export const MIN_SCHEDULE_DELAY_MS = 5_000;

export function nextScheduledDelayMs(
  auto: { lastRun?: string; createdAt?: string },
  intervalMs: number,
  now: number = Date.now(),
): number {
  const parse = (v?: string) => {
    const t = v ? Date.parse(v) : NaN;
    return Number.isFinite(t) ? t : NaN;
  };
  let base = parse(auto.lastRun);
  if (!Number.isFinite(base)) base = parse(auto.createdAt);
  if (!Number.isFinite(base) || base > now) return intervalMs;
  const due = base + intervalMs - now;
  return Math.min(intervalMs, Math.max(MIN_SCHEDULE_DELAY_MS, due));
}
