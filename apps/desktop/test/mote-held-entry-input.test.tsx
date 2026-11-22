// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const closes: Array<() => unknown | Promise<unknown>> = []
beforeEach(() => { vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true) })
afterEach(async () => { for (const close of closes.splice(0).reverse()) await close(); vi.unstubAllGlobals() })

it('a hold saved by an open that no longer exists returns to the draft instead of being sent', async () => {
  const { useLauncherState } = await import('../src/renderer/src/lib/launcher-state')
  const { useMoteHeldEntryInput } = await import('../src/renderer/src/lib/mote-entry-hold')
  const key = 'mote-main-start:stale-hold'
  useLauncherState.getState().setDraft(key, 'prompt', 'Earlier open')
  useLauncherState.getState().holdPrompt(key, 'stale-op', 'closed-window-open')
  expect(useLauncherState.getState().drafts[key]?.heldPrompt?.operationId).toBe('stale-op')
  const element = document.createElement('div'); document.body.append(element)
  const root = createRoot(element)
  let seen: ReturnType<typeof useMoteHeldEntryInput> | undefined
  function Probe() { seen = useMoteHeldEntryInput(key, true); return null }
  await act(async () => root.render(<Probe />))
  closes.push(async () => { await act(async () => root.unmount()); element.remove() })
  expect(seen!.held).toBeNull()
  expect(useLauncherState.getState().drafts[key]).toMatchObject({ prompt: 'Earlier open' })
  expect(useLauncherState.getState().drafts[key]?.heldPrompt).toBeUndefined()
})

it('hiding the open that held a message returns it to the draft', async () => {
  const { useLauncherState } = await import('../src/renderer/src/lib/launcher-state')
  const { useMoteHeldEntryInput } = await import('../src/renderer/src/lib/mote-entry-hold')
  const key = 'mote-main-start:hidden-hold'
  useLauncherState.getState().setDraft(key, 'prompt', 'Typed while reading')
  const element = document.createElement('div'); document.body.append(element)
  const root = createRoot(element)
  let seen: ReturnType<typeof useMoteHeldEntryInput> | undefined
  function Probe({ active }: { active: boolean }) { seen = useMoteHeldEntryInput(key, active); return null }
  await act(async () => root.render(<Probe active />))
  closes.push(async () => { await act(async () => root.unmount()); element.remove() })
  await act(async () => seen!.hold())
  expect(seen!.held?.prompt).toBe('Typed while reading')
  expect(useLauncherState.getState().drafts[key]?.prompt).toBe('')
  await act(async () => root.render(<Probe active={false} />))
  expect(useLauncherState.getState().drafts[key]).toMatchObject({ prompt: 'Typed while reading' })
  expect(useLauncherState.getState().drafts[key]?.heldPrompt).toBeUndefined()
})
