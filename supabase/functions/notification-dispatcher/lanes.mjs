export async function runNotificationLanes(lanes) {
  const started = Date.now();
  const results = await Promise.all(Object.entries(lanes).map(async ([name, run]) => {
    const start = Date.now();
    try {
      const result = await run();
      const ok = result !== false && result?.success !== false && !result?.errors;
      return [name, { ok, elapsedMs: Date.now() - start, result }];
    } catch {
      return [name, { ok: false, elapsedMs: Date.now() - start, reason: 'lane_exception' }];
    }
  }));
  return {
    ok: results.every(([, lane]) => lane.ok),
    elapsedMs: Date.now() - started,
    lanes: Object.fromEntries(results),
  };
}
