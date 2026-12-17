import { nextScheduledDelayMs, MIN_SCHEDULE_DELAY_MS } from '../automation-schedule';

describe('scheduled automations survive an app restart', () => {
  const H = 3_600_000;
  const now = Date.parse('2026-12-15T12:00:00Z');

  test('counts from the last run, not from when the app started', () => {
    // Ran 40 minutes ago on an hourly schedule → next run in 20 minutes.
    expect(nextScheduledDelayMs({ lastRun: new Date(now - 40 * 60_000).toISOString() }, H, now)).toBe(20 * 60_000);
  });

  test('a run that came due while the app was closed happens shortly after start — once', () => {
    expect(nextScheduledDelayMs({ lastRun: new Date(now - 30 * H).toISOString() }, 24 * H, now)).toBe(MIN_SCHEDULE_DELAY_MS);
  });

  test('before the first run, counts from creation', () => {
    expect(nextScheduledDelayMs({ createdAt: new Date(now - 10 * 60_000).toISOString() }, H, now)).toBe(50 * 60_000);
  });

  test('missing, unparseable or future timestamps fall back to one full interval', () => {
    expect(nextScheduledDelayMs({}, H, now)).toBe(H);
    expect(nextScheduledDelayMs({ lastRun: 'garbage' }, H, now)).toBe(H);
    expect(nextScheduledDelayMs({ lastRun: new Date(now + H).toISOString() }, H, now)).toBe(H);
  });

  test('never longer than one interval, never sooner than the settle delay', () => {
    expect(nextScheduledDelayMs({ lastRun: new Date(now - 1).toISOString() }, H, now)).toBeLessThanOrEqual(H);
    expect(nextScheduledDelayMs({ lastRun: new Date(now - H + 10).toISOString() }, H, now)).toBe(MIN_SCHEDULE_DELAY_MS);
  });
});
