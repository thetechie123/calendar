export async function runNotificationLanes({ administrator, ...priorityLanes }) {
  const started = Date.now();
  async function runLane(name, run) {
    const start = Date.now();
    try {
      const result = await run();
      const ok = result !== false && result?.success !== false && !result?.errors;
      return [name, { ok, elapsedMs: Date.now() - start, result }];
    } catch {
      return [name, { ok: false, elapsedMs: Date.now() - start, reason: 'lane_exception' }];
    }
  }
  const results = await Promise.all(Object.entries(priorityLanes).map(([name, run]) => runLane(name, run)));
  if (administrator) results.push(await runLane('administrator', administrator));
  return {
    ok: results.every(([, lane]) => lane.ok),
    elapsedMs: Date.now() - started,
    lanes: Object.fromEntries(results),
  };
}
