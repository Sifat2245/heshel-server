type Timing = 'typingPermissionCheck' | 'messageSave' | 'socketDispatch' | 'deliveryReceipt';

const timings = new Map<Timing, { count: number; totalMs: number; maxMs: number }>();
let reportTimer: ReturnType<typeof setTimeout> | undefined;

export function recordMessengerTiming(name: Timing, durationMs: number) {
  const timing = timings.get(name) ?? { count: 0, totalMs: 0, maxMs: 0 };
  timing.count++;
  timing.totalMs += durationMs;
  timing.maxMs = Math.max(timing.maxMs, durationMs);
  timings.set(name, timing);

  if (reportTimer) return;
  reportTimer = setTimeout(() => {
    const summary = Object.fromEntries(Array.from(timings, ([name, { count, totalMs, maxMs }]) =>
      [name, { count, avgMs: Math.round(totalMs / count), maxMs: Math.round(maxMs) }]));
    console.info('[Messenger] Timings', JSON.stringify(summary));
    timings.clear();
    reportTimer = undefined;
  }, 60_000);
  reportTimer.unref();
}
