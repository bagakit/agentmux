// @vitest-environment happy-dom
import { seedStoredDemand } from '../../../test/fixtures/stored-demand.mjs'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { AppConfig } from '../src/shared/contracts'
import { WorkbenchUserStateStore } from '../src/main/workbench-user-state'
vi.hoisted(() => vi.stubGlobal('__AGENTMUX_WEB_PREVIEW__', true))

async function loadWorkbench() {
  vi.resetModules()
  window.localStorage.clear()
  vi.stubGlobal('__AGENTMUX_WEB_PREVIEW__', true)
  const { api } = await import('../src/renderer/src/lib/api')
  vi.stubGlobal('__AGENTMUX_WEB_PREVIEW__', false)
  const store = await import('../src/renderer/src/store')
  const { GlobalBoardSurface: Board } = await import('../src/renderer/src/components/GlobalBoardSurface')
  const { openHostGoalDiscussionFixture } = await import('./helpers/host-goal-discussion-fixture')
  return { api, store, Board, openHostGoalDiscussionFixture }
}
let collected: Awaited<ReturnType<typeof loadWorkbench>> | undefined = await loadWorkbench()
let { api, store, Board, openHostGoalDiscussionFixture } = collected
let fixture: Awaited<ReturnType<typeof openHostGoalDiscussionFixture>>
let root: Root, container: HTMLDivElement, user: WorkbenchUserStateStore
let cleanup: AsyncDisposableStack, starting: Promise<void>
const config = { version: 9, hosts: [{ id: 'local', kind: 'local', label: 'Private Host' }],
  workspaces: [{ id: '__scratch__', name: 'Private Mote', path: '.', hostId: 'local', kind: 'scratch' }],
  executors: { private: { label: 'Private Agent', providerId: 'codex', command: 'codex', args: [], env: {}, injectAgentMuxGuide: false } },
  appearance: { terminalTheme: 'graphite' } } as unknown as AppConfig
beforeEach(() => {
  cleanup = new AsyncDisposableStack()
  starting = startCase()
  return starting
})
async function startCase() {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  cleanup.defer(() => { vi.restoreAllMocks(); vi.unstubAllEnvs() })
  if (!collected) ({ api, store, Board, openHostGoalDiscussionFixture } = await loadWorkbench())
  collected = undefined
  const directory = await mkdtemp(join(tmpdir(), 'amux-goal-edit-user-'))
  cleanup.defer(() => rm(directory, { recursive: true, force: true }))
  user = new WorkbenchUserStateStore(join(directory, 'workbench-user-state.json'))
  await user.write(JSON.stringify({ state: {}, version: 1 }))
  vi.spyOn(api.ui, 'readWorkbenchState').mockImplementation(() => user.read())
  vi.spyOn(api.ui, 'importWorkbenchState').mockImplementation(value => user.importIfAbsent(value))
  vi.spyOn(api.ui, 'writeWorkbenchState').mockImplementation(value => user.write(value))
  vi.spyOn(api.ui, 'requestStorageFlush').mockResolvedValue(undefined)
  store.useAppStore.setState({ config, demands: {}, selectedDemandId: null, sessions: [], tabs: {}, layouts: {}, mainSurface: 'board' })
  fixture = await openHostGoalDiscussionFixture(config)
  cleanup.defer(fixture.dispose)
  await seedStoredDemand(fixture.host.demands, { id: 'original', title: 'Saved title', description: 'Saved intent', status: 'backlog', sessionIds: [] })
  await store.useAppStore.getState().refreshDemand('original')
  store.useAppStore.setState({ selectedDemandId: 'original', mainSurface: 'board' })
  fixture.host.clear()
  container = cleanup.adopt(document.createElement('div'), element => element.remove())
  document.body.append(container)
  root = cleanup.adopt(createRoot(container), async mounted => { await act(async () => mounted.unmount()) })
  await mount()
}
afterEach(async () => {
  await starting.catch(() => {})
  await cleanup.disposeAsync()
})
const state = () => store.useAppStore.getState()
async function mount() { await act(async () => root.render(<Board />)) }
function field(label: string) { const input = container.querySelector<HTMLInputElement | HTMLTextAreaElement>(`[aria-label="${label}"]`); expect(input).not.toBeNull(); return input! }
async function fill(label: string, value: string) {
  const input = field(label)
  await act(async () => { const proto = input instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype
    Object.getOwnPropertyDescriptor(proto, 'value')!.set!.call(input, value); input.dispatchEvent(new Event('input', { bubbles: true })); input.dispatchEvent(new Event('change', { bubbles: true })) })
  expect(field(label).value).toBe(value)
  return input
}
async function click(label: string) { await act(async () => { const button = [...container.querySelectorAll('button')].find(button => button.textContent?.trim() === label || button.getAttribute('aria-label') === label); expect(button).toBeTruthy(); button!.click() }) }
async function properties() { await act(async () => { const node = container.querySelector<HTMLDetailsElement>('.goals-properties')!; node.open = true; node.dispatchEvent(new Event('toggle')) }) }
async function blur(input: HTMLElement) { await act(async () => input.dispatchEvent(new FocusEvent('focusout', { bubbles: true }))) }
async function openGoalActions() {
  const trigger = container.querySelector<HTMLButtonElement>('[aria-label="Goal actions"]')!
  await act(async () => {
    trigger.focus()
    trigger.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }))
  })
  await vi.waitFor(() => expect(document.querySelector('[role="menu"][aria-label="Goal actions"]')).not.toBeNull())
}
async function requestDelete() {
  await openGoalActions()
  const item = document.querySelector<HTMLElement>('[role="menuitem"].goals-delete-action')
  expect(item?.textContent).toBe('Delete goal')
  await act(async () => item!.click())
  expect(document.querySelector('.confirmation-dialog__subject')?.textContent).toContain('Saved title')
  const confirm = document.querySelector<HTMLButtonElement>('[role="dialog"] [data-confirm-label="Delete goal"]')
  expect(confirm?.disabled).toBe(false)
  return confirm!
}
async function confirmDelete() {
  const confirm = await requestDelete()
  await act(async () => confirm.click())
}
async function settle() { await act(async () => { await fixture.host.settle() }) }
const originalDetail = () => container.querySelector('[data-goal-detail-id="original"]')
const deletion = () => originalDetail()?.querySelector('[data-goal-deletion]')?.textContent
async function leaveGoals() {
  const detail = originalDetail()
  expect(detail).not.toBeNull()
  await act(async () => { state().setMainSurface('workbench'); root.render(null) })
  expect(detail!.isConnected).toBe(false)
  expect(container.querySelector('[data-desktop-goals-view]')).toBeNull()
}
async function returnToGoals() {
  await act(async () => { state().setMainSurface('board'); root.render(<Board />) })
  expect(originalDetail()).not.toBeNull()
}
async function addOtherGoal(title: string) {
  await act(async () => {
    await seedStoredDemand(fixture.host.demands, { id: 'other', title, status: 'backlog', sessionIds: [] })
    await vi.waitFor(() => expect(state().demands.other?.title).toBe(title))
  })
}
async function openGoal(id: string) {
  const row = container.querySelector<HTMLElement>(`[data-demand-id="${id}"]`)
  expect(row).not.toBeNull()
  await act(async () => row!.click())
  expect(state().selectedDemandId).toBe(id)
}

it('keeps native Goal text and tags through failed saves, owner reads and a remounted surface', async () => {
  const release = fixture.host.failAll('demand.update', new Error('The original save is unavailable'))
  const title = await fill('Goal title', 'My unconfirmed title'); await blur(title)
  await vi.waitFor(() => expect(state().goalEditDrafts.original?.title?.issue).toContain('unavailable'))
  await click('Edit goal description'); await fill('Goal description', 'My original intent\nincluding unsaved words')
  await properties(); await fill('Goal tags', '  raw tag , second ,  ')
  release()
  await act(async () => { await state().updateDemand('original', { priority: 'high' }); await state().refreshDemand('original') })
  expect(field('Goal tags').value).toBe('  raw tag , second ,  ')
  expect(field('Goal description').value).toBe('My original intent\nincluding unsaved words')
  await act(async () => { store.useAppStore.setState({ mainSurface: 'workbench' }); root.render(null) })
  await store.prepareRendererUpdate()
  const saved = JSON.parse((await user.read())!)
  expect(saved.state.goalEditDrafts.original).toMatchObject({ title: { value: 'My unconfirmed title' },
    description: { value: 'My original intent\nincluding unsaved words' }, tags: { value: '  raw tag , second ,  ' } })
  // A remounted consumer reads the same draft owner. The separate Electron proof
  // covers a fresh process reading these bytes without another input or reseed.
  store.useAppStore.setState({ mainSurface: 'board' }); await mount(); await properties()
  expect(field('Goal title').value).toBe('My unconfirmed title')
  expect(field('Goal tags').value).toBe('  raw tag , second ,  ')
  expect(field('Goal description').value).toBe('My original intent\nincluding unsaved words')
  expect((await fixture.host.demands.get('original'))?.description).toBe('Saved intent')
})

it('a late save ACK clears only its submitted Goal field version and a lost receipt retains new text', async () => {
  const held = fixture.host.once('demand.update', { kind: 'hold-receipt' })
  cleanup.defer(held.release)
  const title = await fill('Goal title', 'First version'); await blur(title); await held.committed
  await fill('Goal title', 'Newer unsent version')
  await act(async () => { held.release(); await fixture.host.settle() })
  await vi.waitFor(() => expect(state().goalEditDrafts.original?.title?.value).toBe('Newer unsent version'))
  expect(field('Goal title').value).toBe('Newer unsent version')
  fixture.host.once('demand.update', { kind: 'lose-receipt', error: new Error('Original write receipt is unknown') })
  await blur(field('Goal title'))
  await vi.waitFor(() => expect(state().goalEditDrafts.original?.title?.issue).toContain('unknown'))
  await act(async () => { await state().refreshDemand('original') })
  expect(field('Goal title').value).toBe('Newer unsent version')
  await click('Retry save')
  await vi.waitFor(() => expect(state().goalEditDrafts.original).toBeUndefined())
  expect((await fixture.host.demands.get('original'))?.title).toBe('Newer unsent version')
})

it('Done focus transfer and click share one original save instead of a late false failure', async () => {
  await click('Edit goal description'); await fill('Goal description', 'An explicitly saved intent')
  const held = fixture.host.once('demand.update', { kind: 'hold-request' })
  cleanup.defer(held.release)
  await act(async () => {
    field('Goal description').focus()
    const done = [...container.querySelectorAll('button')].find(button => button.textContent === 'Done')!
    done.focus(); done.click()
  })
  await held.reached
  expect(fixture.host.executed('demand.update')).toHaveLength(1)
  await act(async () => { held.release(); await fixture.host.settle() })
  await vi.waitFor(() => expect(state().goalEditDrafts.original).toBeUndefined())
  expect(fixture.host.executed('demand.update')).toHaveLength(1)
  expect(container.textContent).not.toContain('Changes are not saved')
  expect((await fixture.host.demands.get('original'))?.description).toBe('An explicitly saved intent')
})

it('names both titles and the exact unsaved fields before deleting one goal', async () => {
  await fill('Goal title', 'Unpublished new name')
  await click('Edit goal description')
  await fill('Goal description', 'Private draft text')
  await properties()
  await fill('Goal tags', 'draft tag')
  const confirm = await requestDelete()
  const dialog = confirm.closest('[role="dialog"]')!
  expect(dialog.querySelector('[data-confirmation-object="saved-title"]')?.textContent).toBe('Saved title')
  expect(dialog.querySelector('[data-confirmation-object="draft-title"]')?.textContent, 'Confirmation identifies the visible unsaved title').toBe('Unpublished new name')
  expect(dialog.textContent).toContain('Unsaved title for this goal')
  expect(dialog.textContent, 'The deletion warning lists the affected drafts').toContain('unsaved title, description and tags')
  expect(dialog.textContent).not.toContain('Private draft text')
  expect(fixture.host.executed('demand.delete')).toHaveLength(0)
  await act(async () => confirm.click())
  await settle()
  expect(state().goalEditDrafts.original).toBeUndefined()
  expect(fixture.host.executed('demand.delete')).toHaveLength(1)
})

it('warns about unsaved text even without a renamed goal and keeps it on cancel', async () => {
  await click('Edit goal description')
  await fill('Goal description', 'Keep this draft')
  const confirm = await requestDelete()
  const dialog = confirm.closest('[role="dialog"]')!
  expect(dialog.textContent).toContain('unsaved description')
  expect(dialog.textContent).not.toContain('unsaved title')
  await act(async () => dialog.querySelector<HTMLButtonElement>('.confirmation-dialog__cancel')!.click())
  expect(field('Goal description').value).toBe('Keep this draft')
  expect(fixture.host.executed('demand.delete')).toHaveLength(0)
})

it('restores the original deletion check after leaving Goals and reloading the private workbench document', async () => {
  await fill('Goal title', 'Original pending name')
  fixture.host.once('demand.delete', { kind: 'reject', error: new Error('Lost reply near the Host') })
  await confirmDelete()
  await settle()
  expect(deletion()).toContain('Lost reply near the Host')
  await leaveGoals()
  await returnToGoals()
  expect(deletion(), 'Leaving Goals must keep the original check available').toContain('Check deletion')
  await leaveGoals()
  await store.prepareRendererUpdate()
  const documentState = JSON.parse((await user.read())!).state
  const request = fixture.host.executed('demand.delete')[0]!
  const goal = state().demands.original!
  const key = JSON.stringify([goal.id, goal.createdAt, goal.address!.runtimeId, goal.address!.namespace])
  expect(documentState.goalDeletions, 'Only the original identity and operation are durable').toEqual({ [key]: { requestId: request.requestId } })
  await act(async () => store.useAppStore.persist.rehydrate())
  await returnToGoals()
  expect(deletion()).toContain('Check deletion')
  expect(deletion()).not.toContain('Lost reply near the Host')
  expect(field('Goal title').value).toBe('Original pending name')
  await click('Check deletion')
  await settle()
  expect(deletion()).toContain('This goal still exists')
  expect(fixture.host.executed('demand.delete'), 'Restoring a pending deletion cannot replay it').toHaveLength(1)
  await store.prepareRendererUpdate()
  expect(JSON.parse((await user.read())!).state.goalDeletions).toEqual({})
})

it('keeps the original detail and draft after a rejected deletion and permits a fresh confirmation', async () => {
  const title = await fill('Goal title', 'Keep until explicit delete')
  const detail = originalDetail()
  const original = state().demands.original
  const refusal = Object.assign(new Error('Permission denied'), { controlFailure: { disposition: 'not_applied' } })
  fixture.host.once('demand.delete', { kind: 'reject', error: refusal })
  await confirmDelete()
  await settle()
  expect(state().selectedDemandId, 'Rejected deletion keeps the original selection').toBe('original')
  expect(state().demands.original).toEqual(original)
  expect(originalDetail()).toBe(detail)
  expect(field('Goal title')).toBe(title)
  expect(title.value).toBe('Keep until explicit delete')
  expect(deletion()).toContain('Permission denied')
  expect((await fixture.host.demands.get('original'))?.title).toBe('Saved title')
  expect(fixture.host.executed('demand.delete')).toHaveLength(1)
  await confirmDelete()
  await settle()
  expect(fixture.host.executed('demand.delete')).toHaveLength(2)
  expect(await fixture.host.demands.get('original')).toBeNull()
  expect(originalDetail()).toBeNull()
  expect(state().selectedDemandId).toBeNull()
  expect(state().goalEditDrafts.original).toBeUndefined()
})

it('does not submit deletion to a replacement owner while confirmation is open', async () => {
  const confirm = await requestDelete()
  cleanup.defer(fixture.host.failAll('demand.show', new Error('Original owner temporarily disconnected')))
  await settle()
  const original = state().demands.original!
  const replacement = { ...original, address: { ...original.address!, namespace: 'replacement' } }
  expect(original.address?.runtimeId).toBeTruthy()
  await act(async () => {
    store.useAppStore.setState({ demands: { original: replacement } })
    expect(state().demands.original?.address?.namespace).toBe('replacement')
    confirm.click()
  })
  await settle()
  expect(fixture.host.executed('demand.delete'), 'A changed owner invalidates only the open confirmation').toHaveLength(0)
  expect((await fixture.host.demands.get('original'))?.title).toBe('Saved title')
  expect(state().selectedDemandId).toBe('original')
  expect(state().demands.original?.address?.namespace).toBe('replacement')
  expect(deletion()).toContain('The selected goal changed')
})

it('does not settle a newer deletion reference with an older receipt for the same goal', async () => {
  await fill('Goal title', 'Do not discard with the old receipt')
  cleanup.defer(fixture.host.failAll('demand.show', new Error('Goal observation unavailable')))
  const held = fixture.host.once('demand.delete', { kind: 'hold-receipt' })
  cleanup.defer(held.release)
  await confirmDelete()
  await held.committed
  await leaveGoals()
  await store.prepareRendererUpdate()
  const saved = JSON.parse((await user.read())!).state.goalDeletions
  const [key] = Object.keys(saved)
  expect(saved[key!]).toEqual({ requestId: fixture.host.executed('demand.delete')[0]!.requestId })
  const next = { requestId: 'later-confirmation', phase: 'unknown' as const }
  store.useAppStore.setState({ goalDeletions: { [key!]: next } })
  held.release()
  await settle()
  expect(state().goalDeletions[key!], 'A late receipt cannot settle a later request').toBe(next)
  await returnToGoals()
  expect(deletion()).toContain('Check deletion')
  expect(field('Goal title').value).toBe('Do not discard with the old receipt')
  expect(fixture.host.executed('demand.delete')).toHaveLength(1)
})

it.each(['confirmed', 'lost'])('retires the pending check when the owner reports absence before a %s receipt', async receipt => {
  await fill('Goal title', 'Keep until the original receipt')
  const held = fixture.host.once('demand.delete', { kind: 'hold-receipt' })
  cleanup.defer(held.release)
  const execute = fixture.host.execute.getMockImplementation()!
  fixture.host.execute.mockImplementation(async request => {
    const result = await execute(request)
    if (request.operation === 'demand.delete' && receipt === 'lost') throw new Error('Lost after the owner read')
    return result
  })
  await confirmDelete()
  await act(async () => {
    await held.committed
    await vi.waitFor(() => expect(state().demands.original).toBeUndefined())
  })
  expect(state().selectedDemandId).toBeNull()
  expect(fixture.host.executed('demand.show').at(-1)).toMatchObject({ demandId: 'original' })
  expect(state().goalEditDrafts.original?.title?.value).toBe('Keep until the original receipt')
  await store.prepareRendererUpdate()
  expect(JSON.parse((await user.read())!).state.goalDeletions, 'Confirmed absence retires the saved deletion check').toEqual({})
  await act(async () => { held.release(); await fixture.host.settle() })
  expect(state().goalDeletions).toEqual({})
  if (receipt === 'lost') expect(state().goalEditDrafts.original?.title?.value).toBe('Keep until the original receipt')
  else expect(state().goalEditDrafts.original).toBeUndefined()
  expect(fixture.host.executed('demand.delete')).toHaveLength(1)
})

it('settles only the checked operation when two same-name goals have missing replies', async () => {
  await addOtherGoal('Saved title')
  for (const id of ['original', 'other']) {
    if (id === 'other') {
      await click('Back to goals')
      await openGoal(id)
      expect(container.querySelector('[data-goal-deletion]')).toBeNull()
    }
    fixture.host.once('demand.delete', { kind: 'reject' })
    await confirmDelete()
    await settle()
    expect(container.querySelector(`[data-goal-detail-id="${id}"] [data-goal-deletion="unknown"]`)).not.toBeNull()
  }
  const requests = fixture.host.executed('demand.delete')
  expect(requests.map(request => request.demandId)).toEqual(['original', 'other'])
  await click('Back to goals')
  await openGoal('original')
  await click('Check deletion')
  await settle()
  expect(deletion()).toContain('This goal still exists')
  await leaveGoals()
  await store.prepareRendererUpdate()
  const persisted = JSON.parse((await user.read())!).state.goalDeletions
  expect(Object.values(persisted), 'Checking one goal retains only the other outstanding request').toEqual([{ requestId: requests[1]!.requestId }])
  await act(async () => store.useAppStore.persist.rehydrate())
  await returnToGoals()
  expect(container.querySelector('[data-goal-deletion]')).toBeNull()
  await click('Back to goals')
  await openGoal('other')
  expect(container.querySelector('[data-goal-deletion]')?.textContent).toContain('Check deletion')
  expect(fixture.host.executed('demand.delete')).toHaveLength(2)
})

it('keeps a newer edit and the next Goal focused across a late deletion receipt', async () => {
  await addOtherGoal('Other saved goal')
  await fill('Goal title', 'Keep until explicit delete')
  const resumeReads = fixture.host.failAll('demand.show', new Error('Goal observation unavailable'))
  cleanup.defer(resumeReads)
  const held = fixture.host.once('demand.delete', { kind: 'hold-receipt' })
  cleanup.defer(held.release)
  await confirmDelete()
  await held.committed
  expect(state().selectedDemandId, 'An outstanding receipt must keep the workface').toBe('original')
  expect(deletion()).toContain('Deleting')
  await leaveGoals()
  await returnToGoals()
  expect(deletion(), 'An in-flight deletion survives a real unmount').toContain('Deleting')
  await fill('Goal title', 'A later original edit')
  await click('Back to goals')
  await openGoal('other')
  const otherTitle = await fill('Goal title', 'Other original text')
  await act(async () => otherTitle.focus())
  await act(async () => { held.release(); await fixture.host.settle() })
  expect(state().selectedDemandId, 'The original receipt must not close the new detail').toBe('other')
  expect(document.activeElement).toBe(otherTitle)
  expect(state().demands.original).toBeUndefined()
  expect(state().goalDeletions).toEqual({})
  expect(container.querySelector('[data-goal-deletion]')).toBeNull()
  expect(state().goalEditDrafts.original?.title?.value).toBe('A later original edit')
  expect(state().goalEditDrafts.other?.title?.value).toBe('Other original text')
  expect(fixture.host.executed('demand.delete')).toHaveLength(1)
  expect((await fixture.host.demands.get('other'))?.title).toBe('Other saved goal')
})

it.each(['receipt', 'goal', 'owner'] as const)('retains the original detail on a mismatched deletion %s', async mismatch => {
  const owner = state().demands.original!.address!
  expect(owner.runtimeId).toBeTruthy()
  await fill('Goal title', 'Inspect the original before leaving')
  const resumeReads = fixture.host.failAll('demand.show', new Error('Goal observation unavailable'))
  cleanup.defer(resumeReads)
  const execute = fixture.host.execute.getMockImplementation()!
  fixture.host.execute.mockImplementation(async request => {
    const result = await execute(request)
    if (result.operation !== 'demand.delete') return result
    if (mismatch === 'receipt') return { ...result, receipt: { ...result.receipt, demandId: 'other' } }
    if (mismatch === 'goal') return { ...result, demand: { ...result.demand, id: 'other' } }
    return { ...result, demand: { ...result.demand, address: { ...owner, namespace: 'other' } } }
  })
  await confirmDelete()
  await settle()
  expect(await fixture.host.demands.get('original')).toBeNull()
  expect(state().selectedDemandId, `A mismatched ${mismatch} cannot remove the original projection`).toBe('original')
  expect(field('Goal title').value).toBe('Inspect the original before leaving')
  expect(deletion()).toContain('Check deletion')
  resumeReads()
  await click('Check deletion')
  await settle()
  expect(fixture.host.executed('demand.delete')).toHaveLength(1)
  expect(state().selectedDemandId).toBeNull()
  expect(state().goalEditDrafts.original?.title?.value).toBe('Inspect the original before leaving')
})

it.each(['lost', 'confirmed'])('only a matching confirmed deletion clears its original drafts with a %s receipt', async receipt => {
  const { editGoalDraft } = await import('../src/renderer/src/lib/goal-edit-drafts')
  await act(async () => { editGoalDraft('original', 'title', 'Original edit'); editGoalDraft('other', 'tags', 'Other original text') })
  const resumeReads = fixture.host.failAll('demand.show', new Error('Owner read unavailable'))
  cleanup.defer(resumeReads)
  if (receipt === 'lost') fixture.host.once('demand.delete', { kind: 'lose-receipt' })
  await confirmDelete()
  await settle()
  expect(fixture.host.executed('demand.delete')).toHaveLength(1)
  expect(await fixture.host.demands.list()).toEqual([])
  if (receipt === 'lost') {
    expect(state().selectedDemandId, 'Losing the receipt keeps the original goal available for inspection').toBe('original')
    expect(field('Goal title').value).toBe('Original edit')
    expect(deletion()).toContain('Check deletion')
    await click('Back to goals')
    await openGoal('original')
    expect(deletion()).toContain('Check deletion')
    await click('Check deletion')
    await settle()
    expect(fixture.host.executed('demand.delete'), 'Checking a lost receipt never repeats deletion').toHaveLength(1)
    expect(deletion()).toContain('Owner read unavailable')
    expect(field('Goal title').value).toBe('Original edit')
    resumeReads()
    const before = fixture.host.executed('demand.show').length
    await click('Check deletion')
    await settle()
    expect(fixture.host.executed('demand.delete'), 'Checking a lost receipt never repeats deletion').toHaveLength(1)
    expect(fixture.host.bodies('demand.show').slice(before), 'Check deletion reads only the original goal').toEqual([{ operation: 'demand.show', demandId: 'original' }])
    expect(state().goalEditDrafts.original?.title?.value).toBe('Original edit')
  } else expect(state().goalEditDrafts.original).toBeUndefined()
  expect(state().selectedDemandId).toBeNull()
  expect(state().demands.original).toBeUndefined()
  expect(originalDetail()).toBeNull()
  expect(state().goalEditDrafts.other?.tags?.value).toBe('Other original text')
})

it('checks an unknown deletion without a second write and requires another explicit confirmation when the goal remains', async () => {
  await fill('Goal title', 'Retained while disconnected')
  fixture.host.once('demand.delete', { kind: 'reject' })
  await confirmDelete()
  await settle()
  expect(deletion()).toContain('Check deletion')
  await openGoalActions()
  expect(document.querySelector('[role="menuitem"].goals-delete-action')).toBeNull()
  const check = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(item => item.textContent === 'Check deletion')
  expect(check).toBeDefined()
  await act(async () => check!.click())
  await settle()
  expect(fixture.host.executed('demand.show').at(-1)).toMatchObject({ demandId: 'original' })
  expect(fixture.host.executed('demand.delete')).toHaveLength(1)
  expect(deletion()).toContain('This goal still exists')
  expect(field('Goal title').value).toBe('Retained while disconnected')
  await confirmDelete()
  await settle()
  expect(fixture.host.executed('demand.delete')).toHaveLength(2)
  expect(state().selectedDemandId).toBeNull()
  expect(await fixture.host.demands.get('original')).toBeNull()
})
