import type { RendererTabSwitchCost, RendererTabSwitchTarget, RendererTabSwitchTerminal } from '@agentmux/core/control'
import type { TerminalSessionSnapshot } from '../../../shared/contracts'

const key = (target: RendererTabSwitchTarget) => JSON.stringify([target.presentationId, target.displayWorkspaceId, target.groupId, target.tabId, target.regionId])

/** A display Session can be an alias. Keep only the original control identity for the lifetime of the click. */
export function tabSwitchIdentity({ id, hostId, control }: Pick<TerminalSessionSnapshot, 'id' | 'hostId' | 'control'>) {
  return { sessionId: id, runId: control.run.runId, hostId, controlHostId: control.hostId, kind: control.kind,
    controlId: control.kind === 'agent' ? control.agentSessionId : control.runId }
}
type Identity = ReturnType<typeof tabSwitchIdentity>
export type TabSwitchReader = () => (RendererTabSwitchTerminal & Identity) | null
export function tabSwitchIdentityChanged(original: Identity, facts: Identity): boolean {
  return original.hostId !== facts.hostId || original.controlHostId !== facts.controlHostId ||
    original.kind !== facts.kind || original.controlId !== facts.controlId ||
    original.sessionId !== facts.sessionId || original.runId !== facts.runId
}

/** A local frame and an open input gate are observations, never paint or input acknowledgements. */
export function createTabSwitchObservation(now = () => performance.now(), wall = Date.now,
  requestFrame = (callback: FrameRequestCallback) => requestAnimationFrame(callback),
  cancelFrame = (id: number) => cancelAnimationFrame(id)) {
  const records: RendererTabSwitchCost[] = []
  const placements = new Map<string, Set<() => boolean>>()
  const terminals = new Map<string, Set<TabSwitchReader>>()
  let serial = 0, active: { record: RendererTabSwitchCost; key: string; start: number; original: Identity | null } | null = null
  let frame: number | null = null
  const cancel = () => { if (frame !== null) cancelFrame(frame); frame = null }
  const elapsed = () => active!.record.elapsedMs = Math.max(active!.record.elapsedMs, 0, now() - active!.start)
  const finish = (state: 'observed' | 'superseded') => {
    if (!active) return
    elapsed(); active.record.state = state; active.record.pendingStage = null
    cancel(); active = null
  }
  const matches = (target: RendererTabSwitchTarget) => active && active.record.target.tabId === target.tabId &&
    active.record.target.regionId === target.regionId && active.record.target.groupId === target.groupId &&
    active.record.target.displayWorkspaceId === target.displayWorkspaceId && active.record.target.presentationId === target.presentationId
  function readOne<T>(readers: Map<string, Set<() => T>>, target: string): T | undefined {
    const matches = readers.get(target)
    // An ambiguous occurrence is unknown; another retained View cannot sign for it.
    if (matches?.size !== 1) return undefined
    try { return matches.values().next().value!() } catch { return undefined }
  }
  function readTerminal(): RendererTabSwitchTerminal | undefined {
    // The first reader can arrive after an independent Resume at the same Region.
    if (!active?.original) return
    const original = active.original
    const current = readOne(terminals, active.key)
    if (!current) return
    if (tabSwitchIdentityChanged(original, current)) {
      finish('superseded'); return
    }
    const { hostId, controlHostId, kind, controlId, ...facts } = current
    return facts
  }
  function observe(): void {
    if (!active || active.record.state !== 'pending' || active.record.mode !== 'terminal') return
    const record = active.record
    const facts = readTerminal()
    if (active?.record !== record) return
    const placed = readOne(placements, active.key) === true
    if (placed) record.placedMs ??= elapsed()
    if (facts) {
      record.terminal = facts
      if (facts.visible) record.terminalVisibleMs ??= elapsed()
      if (facts.visible && facts.revealed) record.terminalMs ??= elapsed()
      if (facts.visible && facts.revealed && facts.acceptsInput) record.inputReadyMs ??= elapsed()
    }
    record.pendingStage = record.selectedMs === null ? 'selection' : !placed ? 'placement' :
      !facts?.visible || !facts.revealed ? 'terminal' : record.frameMs === null ? 'frame' : 'input-gate'
    if (record.frameMs !== null && placed && facts?.visible && facts.revealed && (facts.acceptsInput || facts.readOnly)) { finish('observed'); return }
    if (record.selectedMs === null || !placed || !facts?.visible || !facts.revealed || record.frameMs !== null || frame !== null) return
    frame = requestFrame(() => {
      if (active?.record !== record) return
      frame = requestFrame(() => {
        if (active?.record !== record) return
        frame = null
        const current = readTerminal()
        if (active?.record !== record) return
        const placed = readOne(placements, active.key) === true
        if (!placed || !current?.visible || !current.revealed) {
          record.pendingStage = !placed ? 'placement' : 'terminal'; return
        }
        record.terminal = current; record.frameMs = elapsed(); record.pendingStage = 'input-gate'
        if (current.acceptsInput) record.inputReadyMs ??= elapsed()
        if (current.acceptsInput || current.readOnly) finish('observed')
      })
    })
  }
  function register<T>(readers: Map<string, Set<() => T>>, target: RendererTabSwitchTarget, read: () => T) {
    const address = key(target), owners = readers.get(address) ?? new Set<() => T>()
    owners.add(read); readers.set(address, owners)
    if (active?.key === address) observe()
    let disposed = false
    return () => {
      if (disposed) return
      disposed = true; owners.delete(read)
      if (owners.size === 0) readers.delete(address)
      if (active?.key === address) {
        if (owners.size === 0) finish('superseded')
        else { cancel(); observe() }
      }
    }
  }
  return {
    begin(target: RendererTabSwitchTarget, mode: RendererTabSwitchCost['mode'], original: Identity | null, eventTimestamp: number | null, start = now(),
      source: RendererTabSwitchCost['source'] = 'tab-click') {
      finish('superseded')
      const eventAtMonoMs = eventTimestamp !== null && Number.isFinite(eventTimestamp) && eventTimestamp > 0 && eventTimestamp <= start
        ? eventTimestamp : null
      const inputDelayMs = eventAtMonoMs === null ? null : start - eventAtMonoMs
      const record: RendererTabSwitchCost = { id: ++serial, source, target: { ...target }, handlerAt: wall(), inputDelayMs,
        eventAtMonoMs, handlerStartMonoMs: start, actionEndedMs: null, actionResult: null, selectedSource: null,
        selectedMs: null, placedMs: null, terminalVisibleMs: null, terminalMs: null, frameMs: null, inputReadyMs: null,
        elapsedMs: 0, pendingStage: 'selection', state: 'pending', mode, terminal: null }
      if (records.length === 16) records.shift()
      records.push(record); active = { record, key: key(target), start, original }
      observe()
      return record.id
    },
    actionEnded(id: number, result: NonNullable<RendererTabSwitchCost['actionResult']>) {
      const record = records.find(record => record.id === id)
      if (!record || record.actionEndedMs !== null) return
      // A nested selection may already have finished or superseded this occurrence.
      record.actionEndedMs = Math.max(0, now() - record.handlerStartMonoMs)
      record.actionResult = result
    },
    selected(target: RendererTabSwitchTarget, source: NonNullable<RendererTabSwitchCost['selectedSource']>) {
      if (!active || !matches(target)) return
      if (active.record.selectedMs === null) { active.record.selectedMs = elapsed(); active.record.selectedSource = source }
      // The selected mode is a fact at this click. Activity is not a failed Terminal load.
      if (active.record.mode === 'activity' || active.record.mode === 'other') { finish('observed'); return }
      active.record.pendingStage = 'terminal'
      observe()
    },
    observe(target: RendererTabSwitchTarget) { if (matches(target)) observe() },
    registerPlacement(target: RendererTabSwitchTarget, read: () => boolean) { return register(placements, target, read) },
    registerTerminal(target: RendererTabSwitchTarget, read: TabSwitchReader) { return register(terminals, target, read) },
    omitted(): number { return serial - records.length },
    snapshot(): RendererTabSwitchCost[] {
      if (active) elapsed()
      return records.map(record => ({ ...record, target: { ...record.target }, terminal: record.terminal ? { ...record.terminal } : null }))
    }
  }
}
export const tabSwitchObservation = createTabSwitchObservation()
