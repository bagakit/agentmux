// A private probe sends one character at a time on a new document. The
// Renderer numbers *all* user requests from one. Neither arrival order in
// the snapshots nor wall clocks are a join key.
function sameWindow(a, b) {
  return a?.windowId === b.windowId && a.webContentsId === b.webContentsId && a.generation === b.generation
}

function request(snapshot, sequence, observerId) {
  if (!snapshot) return { state: 'missing' }
  // "slowest" is a second projection of some of the same entries.
  const matches = [...snapshot.recent, ...snapshot.active].filter(({ parent }) =>
    parent?.source === 'user' && parent.sequence === sequence && (!observerId || parent.observerId === observerId))
  if (matches.length > 1 || matches[0]?.parentMatch === 'ambiguous') return { state: 'ambiguous' }
  if (snapshot.omittedActive || snapshot.omittedRecent || matches[0]?.parentMatch === 'unknown-omitted') {
    return { state: 'unknown-omitted' }
  }
  const row = matches[0]
  if (!row || row.parentMatch !== 'unique' || !row.parent.observerId) return { state: 'missing' }
  return row.result === 'completed' ? { state: 'matched', row } : { state: row.result }
}

function stages(row, names) {
  return { id: row.id, totalMs: row.totalMs,
    phases: Object.fromEntries(names.map(name => [name, row.phases[name] ?? null])) }
}

export function correlateInputTrace(run, target, observation) {
  const { mainPid, daemonInstanceId, previousKeys } = target
  const { diagnostics, renderer, window, scope } = observation
  const focus = run.renderer?.focus
  if (scope?.kind !== 'unix-host' || scope.hostId !== 'local' || scope.mainPid !== mainPid ||
      !window || window.windowId !== focus?.windowId || window.webContentsId !== focus.contentsId) return { state: 'wrong-owner' }
  if (diagnostics?.state !== 'available' || renderer?.state !== 'available') {
    return { state: 'unavailable', diagnostics: diagnostics?.state, renderer: renderer?.state }
  }
  const { main, hosts } = diagnostics.data
  if (main.processId !== mainPid || !sameWindow(renderer.data.window, window)) return { state: 'wrong-owner' }
  const local = hosts.filter(host => host.hostId === 'local')
  if (local.length !== 1 || !local[0].data) return { state: local.length > 1 ? 'ambiguous' : 'missing' }
  const host = local[0].data, perf = renderer.data.performance
  // An extra input, unobserved key or repeated emission invalidates the
  // sequence-to-key mapping. Never shift subsequent samples past a gap.
  if (run.appliedInputBytes !== run.requested || run.samples.length !== run.requested ||
      perf.inputRequests.user.started !== previousKeys + run.requested ||
      run.samples.some((s, i) => s.error || !Number.isFinite(s.dataAtRendererMs) ||
        s.keyEvents?.xtermKey?.count !== 1 || !s.keyEvents.xtermKey.target || !s.keyEvents.xtermKey.trusted ||
        (i && s.dataAtRendererMs <= run.samples[i - 1].dataAtRendererMs))) return { state: 'unconfirmed-sequence' }

  function match(sequence) {
    const source = request(perf.inputRequestDetails, sequence)
    if (!source.row) return { ...source, at: 'renderer' }
    const { observerId } = source.row.parent
    const received = request(main.input, sequence, observerId)
    if (!received.row) return { ...received, at: 'main' }
    const executed = request(host.input, sequence, observerId)
    if (!executed.row) return { ...executed, at: 'host' }
    const r = source.row, m = received.row, h = executed.row
    if (![r, m, h].every(row => row.runId === run.runId && row.sessionId === null) ||
        r.hostId !== 'local' || r.kind !== 'user' || m.hostId !== 'local' || m.kind !== 'user' ||
        m.sender?.webContentsId !== window.webContentsId || !sameWindow(m.sender.window, window) ||
        m.bytes !== 1 || h.kind !== 'terminal' || h.bytes !== 1 || !daemonInstanceId ||
        h.ownerInstanceId !== daemonInstanceId || (h.hostId !== null && h.hostId !== 'local')) return { state: 'wrong-owner' }
    // Duration nested in the original call. The residual also includes
    // work before the Core recorder starts and after it stops, not just IPC.
    const call = m.phases['host-call']
    return { state: 'matched', parent: r.parent,
      renderer: { id: r.id, totalMs: r.totalMs },
      main: stages(m, ['connected-client', 'host-call']),
      host: stages(h, ['runtime-prepare', 'queued', 'current-run', 'input-order', 'input-capacity',
        'target-resolution', 'input-authority', 'native-input']),
      hostCallOutsideRecorderMs: Number.isFinite(call) && Number.isFinite(h.totalMs) && call >= h.totalMs ? call - h.totalMs : null }
  }
  const traces = run.samples.map((_, i) => match(previousKeys + i + 1))
  const matched = traces.filter(trace => trace.state === 'matched').length
  run.samples.forEach((sample, i) => { sample.inputTrace = traces[i] })
  return { state: matched === traces.length ? 'matched' : 'partial', matched, requested: run.requested,
    mainPid, hostPid: host.processId, daemonInstanceId, window,
    sourceTimes: { diagnostics: diagnostics.observedAt, renderer: renderer.observedAt } }
}

// Use the already selected private Desktop endpoint, only AFTER the frame
// and load windows close. Opening frames can still have pending sources.
// Losing an auxiliary observation must not fail or delay a live key.
export async function observeInputTrace(control, run, target, signal = AbortSignal.timeout(3000)) {
  let subscription, latest
  const { promise, resolve } = Promise.withResolvers()
  const stop = () => resolve()
  const frame = value => {
    latest = value
    if (value?.diagnostics?.state === 'available' && value.renderer?.state === 'available') stop()
  }
  signal.addEventListener('abort', stop, { once: true })
  try {
    subscription = await control.subscribe('system.metrics.watch', {}, {
      signal, onInitial: initial => frame(initial.observation),
      onEvent: event => event.type === 'snapshot' ? frame(event.data) : stop(), onEnd: stop
    })
    if (!signal.aborted) await promise
    return latest ? correlateInputTrace(run, target, latest) : { state: 'unavailable' }
  } catch {
    return { state: 'unavailable' }
  } finally {
    signal.removeEventListener('abort', stop)
    await subscription?.dispose().catch(() => {})
  }
}
