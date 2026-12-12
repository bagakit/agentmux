// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { expect, it, vi } from 'vitest'
import { createClientUiRoot as createRoot } from './helpers/client-ui-render'
import { StableWorkbenchView } from '../src/renderer/src/components/StableWorkbenchView'
import { tabSwitchObservation } from '../src/renderer/src/lib/tab-switch-observation'

const reference = { displayWorkspaceId: 'placement-workspace', groupId: 'left', tabId: 'tab', regionId: 'region' }
const target = { ...reference, presentationId: 'space' }
const original = { hostId: 'local', controlHostId: 'local', kind: 'terminal' as const, controlId: 'run', sessionId: 'session', runId: 'run' }
const terminal = { ...original, readySinceAt: 1, visible: true, revealed: true,
  liveReady: false, acceptsInput: false, readOnly: false, replaying: true }

it.each([true, false])('releases an exact destination claimed by a second View when the original home is present: %s', async homePresent => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const container = document.createElement('div'), original = document.createElement('div'), floating = document.createElement('div')
  original.id = 'original-tab-home'; floating.id = 'shared-float-destination'
  document.body.append(container, floating)
  if (homePresent) document.body.append(original)
  const root = createRoot(container)
  const render = (handoff: boolean) => act(async () => root.render(createElement('div', null,
    createElement(StableWorkbenchView, { key: 'primary', homeId: original.id, targetId: handoff ? null : floating.id,
      active: !handoff, visible: !handoff, retainedRegionId: reference.regionId, reference,
      ...(handoff ? { claimedDestinations: new Set([floating.id]) } : {}),
      children: createElement('output', { 'data-original-view': true }, 'Original work face') }),
    handoff ? createElement(StableWorkbenchView, { key: 'secondary', homeId: 'secondary-parking', targetId: floating.id,
      active: true, visible: true, retainedRegionId: reference.regionId, reference,
      children: createElement('output', null, 'Visible projection') }) : null)))
  try {
    await render(false)
    const retained = floating.querySelector('[data-original-view]')
    expect(retained).not.toBeNull()
    await render(true)
    expect(floating.children).toHaveLength(1)
    expect(floating.textContent).toBe('Visible projection')
    if (!homePresent) await act(async () => { document.body.append(original) })
    expect(original.querySelector('[data-original-view]')).toBe(retained)
  } finally {
    await act(async () => root.unmount())
    container.remove(); original.remove(); floating.remove()
    vi.unstubAllGlobals()
  }
})

it.each(['address', 'host'] as const)('retains the actual placement owner on reveal but terminates on %s replacement', async replacement => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const frames = new Map<number, FrameRequestCallback>(); let serial = 0
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => { frames.set(++serial, callback); return serial })
  vi.stubGlobal('cancelAnimationFrame', (id: number) => { frames.delete(id) })
  const home = document.createElement('div'), slot = document.createElement('div'), destination = document.createElement('div')
  slot.id = 'placement-home'; destination.id = 'placement-destination'; document.body.append(home, slot, destination)
  const root = createRoot(home), release = tabSwitchObservation.registerTerminal(target, () => terminal)
  const render = (visible: boolean, changed = false, moved = false) => act(async () => root.render(createElement(StableWorkbenchView, {
    key: changed && replacement === 'host' ? 'replacement-host' : 'original-host', homeId: slot.id,
    targetId: moved ? destination.id : null, active: false, visible, retainedRegionId: reference.regionId,
    reference: changed && replacement === 'address' ? { ...reference, regionId: 'replacement-region' } : reference,
    children: createElement('output', { 'data-placement-content': true }, 'retained content')
  })))
  const frame = () => { const [id, callback] = frames.entries().next().value!; frames.delete(id); callback(performance.now()) }
  try {
    await render(false)
    const content = slot.querySelector('output')
    expect(content).not.toBeNull()
    tabSwitchObservation.begin(target, 'terminal', original, performance.now()); tabSwitchObservation.selected(target, 'layout-effect')
    expect(tabSwitchObservation.snapshot().at(-1)).toMatchObject({ state: 'pending', pendingStage: 'placement' })
    await render(true)
    expect(slot.querySelector('output')).toBe(content)
    expect(tabSwitchObservation.snapshot().at(-1)).toMatchObject({ state: 'pending', pendingStage: 'frame' })
    frame(); frame()
    expect(tabSwitchObservation.snapshot().at(-1)).toMatchObject({ state: 'pending', pendingStage: 'input-gate' })
    // A spatial parent change retains this same exact placement owner and content.
    await render(true, false, true)
    expect(destination.querySelector('output')).toBe(content)
    expect(tabSwitchObservation.snapshot().at(-1)).toMatchObject({ state: 'pending', pendingStage: 'input-gate' })
    await render(true, true, true)
    const ended = tabSwitchObservation.snapshot().at(-1)!
    expect(ended).toMatchObject({ state: 'superseded', pendingStage: null, inputReadyMs: null })
    await render(true)
    tabSwitchObservation.observe(target)
    expect(tabSwitchObservation.snapshot().at(-1)).toEqual(ended)
    expect(frames.size).toBe(0)
  } finally {
    await act(async () => root.unmount()); release(); home.remove(); slot.remove(); destination.remove(); vi.unstubAllGlobals()
  }
})
