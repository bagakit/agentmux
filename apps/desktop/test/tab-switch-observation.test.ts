import { expect, it, vi } from 'vitest'
import type { RendererTabSwitchTarget, RendererTabSwitchTerminal } from '@agentmux/core/control'
import { createTabSwitchObservation, tabSwitchIdentity } from '../src/renderer/src/lib/tab-switch-observation'
import { trustedRendererEventTimestamp } from '../src/renderer/src/lib/renderer-event-clock'

const target: RendererTabSwitchTarget = { presentationId: 'space', displayWorkspaceId: 'workspace', groupId: 'left', tabId: 'tab', regionId: 'region' }
const terminal: RendererTabSwitchTerminal = { sessionId: 'session', runId: 'run', readySinceAt: 1,
  visible: true, revealed: true, liveReady: true, acceptsInput: true, readOnly: false, replaying: false }
const agent = { hostId: 'original-host', id: terminal.sessionId,
  control: { kind: 'agent' as const, hostId: 'original-host', agentSessionId: 'original-sid', run: { runId: terminal.runId } } }
const shell = { ...agent, control: { kind: 'terminal' as const, hostId: agent.hostId, runId: terminal.runId, run: agent.control.run } }
const original = tabSwitchIdentity(agent)
const ready = { ...original, ...terminal }
function fixture() {
  let time = 100, next = 0
  const frames = new Map<number, FrameRequestCallback>(), all = new Map<number, FrameRequestCallback>()
  const cancel = vi.fn((id: number) => { frames.delete(id) })
  const costs = createTabSwitchObservation(() => time, () => 1_000 + time, cb => { frames.set(++next, cb); all.set(next, cb); return next }, cancel)
  return { costs, frames, all, cancel, advance(ms: number) { time += ms }, setTime(value: number) { time = value }, frame() { const [id, cb] = frames.entries().next().value!; frames.delete(id); cb(time) } }
}

it('uses the original handler start and only the trusted original Window event clock', () => {
  const view = {} as Window, other = {} as Window
  expect(trustedRendererEventTimestamp({ isTrusted: true, view, timeStamp: 80 }, view)).toBe(80)
  expect(trustedRendererEventTimestamp({ isTrusted: false, view, timeStamp: 80 }, view)).toBeNull()
  expect(trustedRendererEventTimestamp({ isTrusted: true, view: other, timeStamp: 80 }, view)).toBeNull()
  const f = fixture(); f.advance(20)
  const id = f.costs.begin(target, 'other', null, 80, 100)
  f.costs.selected(target, 'already-selected-handler'); f.advance(5); f.costs.actionEnded(id, 'returned')
  expect(f.costs.snapshot()[0]).toMatchObject({ eventAtMonoMs: 80, handlerStartMonoMs: 100, inputDelayMs: 20,
    selectedMs: 20, selectedSource: 'already-selected-handler', elapsedMs: 20, actionEndedMs: 25, actionResult: 'returned' })
})

it('keeps original action tails after reentry, completion and eviction without moving them to newer targets', () => {
  const f = fixture(), other = { ...target, tabId: 'nested' }
  const first = f.costs.begin(target, 'activity', null, null)
  f.advance(2); f.costs.selected(target, 'layout-effect')
  const nested = f.costs.begin(other, 'unknown', null, null)
  f.advance(7); f.costs.actionEnded(first, 'threw')
  f.costs.selected(other, 'layout-effect'); f.costs.selected(other, 'already-selected-handler')
  f.costs.actionEnded(nested, 'returned'); f.costs.actionEnded(first, 'returned')
  expect(f.costs.snapshot()).toMatchObject([
    { id: first, state: 'observed', elapsedMs: 2, actionEndedMs: 9, actionResult: 'threw', selectedSource: 'layout-effect' },
    { id: nested, actionEndedMs: 7, actionResult: 'returned', selectedSource: 'layout-effect' }
  ])
  for (let i = 0; i < 16; i++) f.costs.begin(target, 'unknown', null, null)
  const before = f.costs.snapshot(); f.costs.actionEnded(first, 'returned')
  expect(f.costs.snapshot()).toEqual(before)
  expect(JSON.stringify(before)).not.toContain('Error')
})

it('observes an already ready retained Terminal without requiring a new attach or revealed transition', () => {
  const f = fixture(), placement = vi.fn(() => true), read = vi.fn(() => ready)
  const off = f.costs.registerPlacement(target, placement), offTerminal = f.costs.registerTerminal(target, read)
  f.costs.begin(target, 'terminal', original, 80); f.advance(3); f.costs.selected(target, 'layout-effect')
  expect(f.costs.snapshot()[0]).toMatchObject({ inputDelayMs: 20, selectedMs: 3, placedMs: 0, terminalMs: 0, inputReadyMs: 0, frameMs: null, state: 'pending', terminal })
  f.advance(7); f.frame(); f.advance(9); f.frame()
  expect(f.costs.snapshot()[0]).toMatchObject({ frameMs: 19, state: 'observed', terminal: { runId: 'run', readySinceAt: 1 } })
  const before = read.mock.calls.length
  for (let n = 0; n < 100; n++) f.costs.observe({ ...target, regionId: 'unrelated' })
  expect(read).toHaveBeenCalledTimes(before)
  const detached = f.costs.snapshot(); detached[0]!.target.tabId = 'mutated'; detached[0]!.terminal!.acceptsInput = false
  expect(f.costs.snapshot()[0]).toMatchObject({ target, terminal })
  off(); offTerminal(); offTerminal(); expect(f.frames.size).toBe(0)
})

it.each([
  ['Host', agent, { ...agent, hostId: 'other' }],
  ['control Host', agent, { ...agent, control: { ...agent.control, hostId: 'other' } }],
  ['Agent Session', agent, { ...agent, control: { ...agent.control, agentSessionId: 'other' } }],
  ['terminal control', shell, { ...shell, control: { ...shell.control, runId: 'other' } }],
  ['control kind', agent, { ...shell, control: { ...shell.control, runId: agent.control.agentSessionId } }],
  ['display Session', agent, { ...agent, id: 'other' }],
  ['Run', agent, { ...agent, control: { ...agent.control, run: { runId: 'other' } } }]
] as const)('rejects a changed %s on the first reader at the same Region', (_, before, after) => {
  const f = fixture()
  f.costs.begin(target, 'terminal', tabSwitchIdentity(before), null)
  f.costs.selected(target, 'layout-effect')
  f.advance(56); f.costs.registerPlacement(target, () => true)
  f.advance(2000); f.costs.registerTerminal(target, () => ({ ...terminal, ...tabSwitchIdentity(after) }))
  expect(f.costs.snapshot()[0]).toMatchObject({ state: 'superseded', placedMs: 56, terminal: null,
    terminalVisibleMs: null, terminalMs: null, inputReadyMs: null, frameMs: null })
  expect(f.frames.size).toBe(0)
})

it('keeps unconfirmed click identity unknown even if a later terminal is ready', () => {
  const f = fixture()
  f.costs.begin(target, 'terminal', null, null)
  f.costs.selected(target, 'layout-effect')
  f.costs.registerPlacement(target, () => true)
  f.costs.registerTerminal(target, () => ready)
  expect(f.costs.snapshot()[0]).toMatchObject({ state: 'pending', pendingStage: 'terminal', placedMs: 0, terminal: null, inputReadyMs: null })
  expect(f.frames.size).toBe(0)
})

it('keeps missing placement unknown and separates local display from a later open input gate', () => {
  const f = fixture(); let placed = false, facts = { ...ready, acceptsInput: false, liveReady: false, replaying: true }
  f.costs.registerPlacement(target, () => placed); f.costs.registerTerminal(target, () => facts)
  f.costs.begin(target, 'terminal', original, null); f.costs.selected(target, 'layout-effect')
  expect(f.costs.snapshot()[0]).toMatchObject({ inputDelayMs: null, placedMs: null, frameMs: null, inputReadyMs: null })
  expect(f.frames.size).toBe(0)
  f.advance(15_000); placed = true; f.costs.observe(target); f.frame(); f.frame()
  expect(f.costs.snapshot()[0]).toMatchObject({ state: 'pending', elapsedMs: 15_000, pendingStage: 'input-gate', placedMs: 15_000, frameMs: 15_000, inputReadyMs: null, terminal: { acceptsInput: false, replaying: true } })
  f.advance(2_000); facts = { ...ready }; f.costs.observe(target)
  expect(f.costs.snapshot()[0]).toMatchObject({ state: 'observed', elapsedMs: 17_000, pendingStage: null, inputReadyMs: 17_000, terminal })
  f.advance(5_000)
  expect(f.costs.snapshot()[0]!.elapsedMs).toBe(17_000)
})

it('does not cross-complete quick switches, duplicate Groups or a covered retained host', () => {
  const f = fixture(), other = { ...target, groupId: 'right' }
  f.costs.registerPlacement(target, () => true); f.costs.registerTerminal(target, () => ready)
  f.costs.registerPlacement(other, () => false); f.costs.registerTerminal(other, () => ({ ...ready, visible: false }))
  f.costs.begin(target, 'terminal', original, 90); f.costs.selected(other, 'layout-effect')
  expect(f.costs.snapshot()[0]!.selectedMs).toBeNull()
  f.costs.selected(target, 'layout-effect'); const stale = [...f.all.values()][0]!
  f.costs.begin(other, 'terminal', original, 95); f.costs.selected(other, 'layout-effect'); stale(100); f.costs.observe(target)
  expect(f.costs.snapshot().map(r => [r.state, r.frameMs, r.placedMs])).toEqual([['superseded', null, 0], ['pending', null, null]])
  expect(f.frames.size).toBe(0)
  f.costs.begin(target, 'terminal', original, 99); f.costs.selected(target, 'layout-effect'); f.frame(); const oldSecond = [...f.all.values()].at(-1)!
  f.costs.begin(target, 'terminal', original, 99); f.costs.selected(target, 'layout-effect'); oldSecond(101)
  expect(f.frames.size).toBe(1); f.frame(); f.frame()
  expect(f.costs.snapshot().at(-1)!.state).toBe('observed')
})

it('keeps Activity and other surfaces explicit and bounds history without reading unrelated owners', () => {
  const f = fixture(), read = vi.fn(() => ready)
  for (let n = 0; n < 100; n++) f.costs.registerTerminal({ ...target, tabId: `unrelated-${n}` }, read)
  for (let n = 0; n < 50; n++) { f.costs.begin(target, n % 2 ? 'activity' : 'other', null, -1); f.costs.selected(target, 'layout-effect') }
  const records = f.costs.snapshot()
  expect(records).toHaveLength(16); expect(records[0]!.id).toBe(35)
  expect(f.costs.omitted()).toBe(34)
  expect(f.costs.omitted()).toBe(34)
  expect(records.every(r => r.state === 'observed' && r.terminal === null && r.frameMs === null && r.inputReadyMs === null && r.inputDelayMs === null)).toBe(true)
  expect(read).not.toHaveBeenCalled(); expect(f.frames.size).toBe(0)
})

it('cancels departing owners, refuses ambiguous presentation readers, and ignores old callbacks', () => {
  const f = fixture(); f.costs.registerPlacement(target, () => true)
  const off = f.costs.registerTerminal(target, () => ready), duplicate = f.costs.registerTerminal(target, () => ready)
  f.costs.begin(target, 'terminal', original, 200_000); f.costs.selected(target, 'layout-effect')
  expect(f.costs.snapshot()[0]).toMatchObject({ inputDelayMs: null, terminal: null, terminalMs: null })
  duplicate(); f.costs.observe(target); const callback = [...f.all.values()].at(-1)!
  off(); callback(100); expect(f.costs.snapshot()[0]!.frameMs).toBeNull(); expect(f.frames.size).toBe(0)
})

it.each(['sessionId', 'runId'] as const)('keeps original facts when %s changes after a local frame but before the input gate opens', field => {
  const f = fixture(), facts = { ...ready, acceptsInput: false }
  f.costs.registerPlacement(target, () => true)
  const off = f.costs.registerTerminal(target, () => facts)
  f.costs.begin(target, 'terminal', original, 90)
  expect(f.costs.snapshot()[0]!.terminal).toEqual({ ...terminal, acceptsInput: false })
  f.costs.selected(target, 'layout-effect'); f.frame(); f.frame()
  const before = f.costs.snapshot()[0]!
  expect(before).toMatchObject({ state: 'pending', pendingStage: 'input-gate', inputReadyMs: null })
  off(); f.advance(1000)
  const replacement = { ...ready, [field]: `replacement-${field}`, readySinceAt: 1100 }
  f.costs.registerTerminal(target, () => replacement)
  expect(f.costs.snapshot()[0]).toEqual({ ...before, state: 'superseded', pendingStage: null })
  f.costs.observe(target)
  expect(f.costs.snapshot()[0]).toEqual({ ...before, state: 'superseded', pendingStage: null })
  expect(f.frames.size).toBe(0)
})

it('exposes each pending phase and monotonic elapsed without reading owners or advancing frames in a snapshot', () => {
  const f = fixture(); let placed = false, facts = { ...ready, visible: false, acceptsInput: false }
  const placement = vi.fn(() => placed), terminal = vi.fn(() => facts)
  f.costs.registerPlacement(target, placement); f.costs.registerTerminal(target, terminal)
  f.costs.begin(target, 'terminal', original, 90)
  expect(f.costs.snapshot()[0]).toMatchObject({ pendingStage: 'selection', elapsedMs: 0 })
  f.advance(10); f.costs.selected(target, 'layout-effect')
  expect(f.costs.snapshot()[0]).toMatchObject({ pendingStage: 'placement', elapsedMs: 10 })
  placed = true; f.costs.observe(target)
  expect(f.costs.snapshot()[0]).toMatchObject({ pendingStage: 'terminal', placedMs: 10, terminalVisibleMs: null, terminalMs: null })
  f.advance(10); facts = { ...facts, visible: true, revealed: false }; f.costs.observe(target)
  expect(f.costs.snapshot()[0]).toMatchObject({ pendingStage: 'terminal', terminalVisibleMs: 20, terminalMs: null, inputReadyMs: null })
  f.advance(10); facts = { ...facts, revealed: true }; f.costs.observe(target)
  expect(f.costs.snapshot()[0]).toMatchObject({ pendingStage: 'frame', terminalVisibleMs: 20, terminalMs: 30 })
  const calls = [placement.mock.calls.length, terminal.mock.calls.length], stages = f.costs.snapshot()[0]!
  f.advance(15_000)
  expect(f.costs.snapshot()[0]).toEqual({ ...stages, elapsedMs: 15_030 })
  f.setTime(105)
  expect(f.costs.snapshot()[0]!.elapsedMs).toBe(15_030)
  expect([placement.mock.calls.length, terminal.mock.calls.length]).toEqual(calls)
  expect(f.frames.size).toBe(1)
  f.setTime(15_130); f.frame(); f.frame()
  expect(f.costs.snapshot()[0]).toMatchObject({ state: 'pending', pendingStage: 'input-gate', elapsedMs: 15_030 })
})

it('supersedes a gate wait after its local frame and freezes it against later observations', () => {
  const f = fixture(); let facts = { ...ready, acceptsInput: false }
  f.costs.registerPlacement(target, () => true); f.costs.registerTerminal(target, () => facts)
  f.costs.begin(target, 'terminal', original, 90); f.costs.selected(target, 'layout-effect'); f.frame(); f.frame()
  f.advance(15_000); f.costs.begin({ ...target, tabId: 'next' }, 'unknown', null, null)
  const previous = f.costs.snapshot()[0]!
  expect(previous).toMatchObject({ state: 'superseded', elapsedMs: 15_000, pendingStage: null, frameMs: 0, inputReadyMs: null })
  f.advance(2_000); facts = ready; f.costs.observe(target)
  expect(f.costs.snapshot()[0]).toEqual(previous)
  expect(f.costs.snapshot()[1]).toMatchObject({ state: 'pending', pendingStage: 'selection', elapsedMs: 2_000 })
})

it.each(['placement', 'terminal'] as const)('freezes an incomplete observation when its last %s owner departs', kind => {
  const f = fixture(), offPlacement = f.costs.registerPlacement(target, () => true)
  const offTerminal = f.costs.registerTerminal(target, () => ({ ...ready, acceptsInput: false }))
  f.costs.begin(target, 'terminal', original, 90); f.costs.selected(target, 'layout-effect'); f.frame(); f.frame(); f.advance(1_000)
  const off = kind === 'placement' ? offPlacement : offTerminal
  off(); off()
  const ended = f.costs.snapshot()[0]!
  expect(ended).toMatchObject({ state: 'superseded', pendingStage: null, elapsedMs: 1_000, inputReadyMs: null })
  f.advance(5_000)
  f.costs.registerPlacement(target, () => true); f.costs.registerTerminal(target, () => ready); f.costs.observe(target)
  expect(f.costs.snapshot()[0]).toEqual(ended); expect(f.frames.size).toBe(0)
})

it.each(['placement', 'terminal'] as const)('removing a duplicate %s owner resumes without terminating the matching owner', kind => {
  const f = fixture(), read = () => ({ ...ready, acceptsInput: false })
  f.costs.registerPlacement(target, () => true); f.costs.registerTerminal(target, read)
  const duplicate = kind === 'placement' ? f.costs.registerPlacement(target, () => true) : f.costs.registerTerminal(target, () => read())
  f.costs.begin(target, 'terminal', original, null); f.costs.selected(target, 'layout-effect'); f.advance(1_000)
  expect(f.frames.size).toBe(0)
  duplicate()
  expect(f.costs.snapshot()[0]).toMatchObject({ state: 'pending', pendingStage: 'frame', elapsedMs: 1_000 })
  f.frame(); f.frame()
  expect(f.costs.snapshot()[0]).toMatchObject({ state: 'pending', pendingStage: 'input-gate', frameMs: 1_000 })
})

it('observes authoritative readOnly after a frame without inventing input acceptance', () => {
  const f = fixture(), facts = { ...ready, readOnly: true, acceptsInput: false }
  f.costs.registerPlacement(target, () => true); f.costs.registerTerminal(target, () => facts)
  f.costs.begin(target, 'terminal', original, null); f.costs.selected(target, 'layout-effect'); f.advance(50); f.frame(); f.frame()
  expect(f.costs.snapshot()[0]).toMatchObject({ state: 'observed', pendingStage: null, elapsedMs: 50, inputReadyMs: null, terminal: { ...terminal, readOnly: true, acceptsInput: false } })
  f.advance(1_000); expect(f.costs.snapshot()[0]!.elapsedMs).toBe(50)
})

it('keeps unknown mode pending and Activity independent from ambiguous Terminal owners', () => {
  const f = fixture(), read = vi.fn(() => ({ ...ready, readOnly: true }))
  f.costs.registerTerminal(target, read); f.costs.registerTerminal(target, () => read())
  f.costs.begin(target, 'unknown', null, null); f.costs.selected(target, 'layout-effect'); f.advance(100)
  expect(f.costs.snapshot()[0]).toMatchObject({ state: 'pending', pendingStage: 'terminal', elapsedMs: 100, terminal: null })
  f.costs.begin(target, 'activity', null, null)
  expect(f.costs.snapshot()[1]).toMatchObject({ state: 'pending', pendingStage: 'selection' })
  f.advance(10); f.costs.selected(target, 'layout-effect'); f.advance(100)
  expect(f.costs.snapshot()[1]).toMatchObject({ state: 'observed', pendingStage: null, elapsedMs: 10, terminal: null, inputReadyMs: null })
  expect(read).not.toHaveBeenCalled(); expect(f.frames.size).toBe(0)
})

it('does not settle from an earlier open gate or an ambiguous readOnly reader', () => {
  const f = fixture(); let facts = ready
  f.costs.registerPlacement(target, () => true); f.costs.registerTerminal(target, () => facts)
  f.costs.begin(target, 'terminal', original, null); f.costs.selected(target, 'layout-effect')
  facts = { ...ready, acceptsInput: false }; f.frame(); f.frame()
  expect(f.costs.snapshot()[0]).toMatchObject({ state: 'pending', pendingStage: 'input-gate', inputReadyMs: 0 })
  const duplicate = f.costs.registerTerminal(target, () => ({ ...ready, readOnly: true }))
  f.costs.observe(target)
  expect(f.costs.snapshot()[0]).toMatchObject({ state: 'pending', pendingStage: 'terminal' })
  duplicate()
  expect(f.costs.snapshot()[0]).toMatchObject({ state: 'pending', pendingStage: 'input-gate' })
  facts = ready; f.costs.observe(target)
  expect(f.costs.snapshot()[0]).toMatchObject({ state: 'observed', pendingStage: null })
})

it('rejects a changed Run first observed by the second local-frame callback', () => {
  const f = fixture(); let facts = { ...ready, acceptsInput: false }
  f.costs.registerPlacement(target, () => true); f.costs.registerTerminal(target, () => facts)
  f.costs.begin(target, 'terminal', original, 90); f.costs.selected(target, 'layout-effect'); f.frame()
  facts = { ...ready, runId: 'replacement-run' }; f.advance(1000); f.frame()
  expect(f.costs.snapshot()[0]).toMatchObject({ state: 'superseded', frameMs: null, inputReadyMs: null,
    terminal: { runId: 'run', acceptsInput: false } })
  expect(f.frames.size).toBe(0)
})

it('measures bounded recorder work without reading unrelated retained terminals', () => {
  const frames: FrameRequestCallback[] = [], unrelated = vi.fn(() => ready)
  const costs = createTabSwitchObservation(() => performance.now(), Date.now, callback => { frames.push(callback); return frames.length }, () => {})
  costs.registerPlacement(target, () => true); costs.registerTerminal(target, () => ready)
  for (let n = 0; n < 100; n++) costs.registerTerminal({ ...target, tabId: `unrelated-${n}` }, unrelated)
  const count = 3000, start = performance.now()
  for (let n = 0; n < count; n++) {
    costs.begin(target, 'terminal', original, performance.now()); costs.selected(target, 'layout-effect')
    frames.shift()!(performance.now()); frames.shift()!(performance.now())
  }
  const durationMs = performance.now() - start
  expect(unrelated).not.toHaveBeenCalled(); expect(frames).toHaveLength(0)
  expect(costs.snapshot()).toHaveLength(16); expect(costs.omitted()).toBe(count - 16)
  console.info('RECORDER_COST=' + JSON.stringify({ count, durationMs, perClickMs: durationMs / count,
    boundary: 'Recorder and one controlled current-state reader; excludes DOM layout, native render and whole UI cost.', unrelatedReaders: 100, unrelatedReads: 0 }))
})
