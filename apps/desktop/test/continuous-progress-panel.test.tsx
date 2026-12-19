import { fixturePath as _hygiene_fixturePath } from "../scripts/lib/fixture-values.mjs"
// @vitest-environment happy-dom
import { act, Profiler } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { ContinuousProgressPanel } from '../src/renderer/src/components/ContinuousProgressPanel'
import { ContinuousProgressControl } from '../src/renderer/src/components/ContinuousProgressControl'
import { api } from '../src/renderer/src/lib/api'
import { useLauncherState } from '../src/renderer/src/lib/launcher-state'
import { composerDOM, composerSession } from './helpers/composer-dom-fixture'
import { deferred } from './helpers/deferred'
import { continuousProgressRequestDigest, type ContinuousProgressLoop } from '@agentmux/core'

const dom = composerDOM()
const confirmed = (loop: ContinuousProgressLoop) => ({ loop, diskDurability: 'confirmed' as const })
beforeEach(() => {
  useLauncherState.setState({ drafts: {}, persistenceIssue: null })
  vi.spyOn(api.schedule, 'list').mockResolvedValue({ schedules: [], executionScope: 'connected-host' })
})
const target = { hostId: 'local', agentSessionId: 'agent-1', providerId: 'codex', workspacePath: _hygiene_fixturePath("repo") }
const savedPrompt = 'Keep the original input.\nRead every line of this saved continuation.\nEnd of the saved prompt.'
const saved = (status: ContinuousProgressLoop['status'] = 'active'): ContinuousProgressLoop => ({
  ...target, loopId: 'original-loop', intervalMs: 1_020_000, prompt: savedPrompt, status,
  nextCheckAt: 60_000, lastTickAt: 1_000, lastDecision: 'Original decision\nwith its full reason.',
  taskSource: { root: _hygiene_fixturePath("tracker/root"), ownerId: 'f-current', readerPath: _hygiene_fixturePath("tracker/feature-tracker.sh") }
})
async function mount(loop: ContinuousProgressLoop) {
  vi.spyOn(api.continuousProgress, 'list').mockResolvedValue({ loops: [loop] })
  await dom.render(<ContinuousProgressControl session={composerSession()} />)
  await vi.waitFor(() => expect(dom.container.querySelector('[data-progress-state]')?.getAttribute('data-progress-state')).not.toBe('unconfirmed'))
}

async function openNewAutomation() {
  await act(async () => [...dom.container.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent === 'New automation')!.click())
  expect(dom.container.querySelector<HTMLElement>('[data-automation-view="overview"]')!.hidden).toBe(true)
  expect(dom.container.querySelector<HTMLElement>('[data-automation-view="editor"]')!.hidden).toBe(false)
}
async function showProgressEditor() {
  const form = dom.container.querySelector<HTMLFormElement>('form[aria-label="Continuous progress setup"]')!
  if (!form.closest('[hidden]')) return
  const edit = dom.container.querySelector<HTMLButtonElement>('[aria-label="Edit continuous progress"]')
  if (edit) await dom.click('[aria-label="Edit continuous progress"]')
  else {
    await openNewAutomation()
    await dom.click('[aria-label="Automation type"] input[value="progress"]')
  }
  expect(form.closest('[hidden]')).toBeNull()
}

describe('continuous progress panel', () => {
  it('keeps the same composing continuation field when a late read finds an existing loop', async () => {
    let resolve!: (loops: ContinuousProgressLoop[]) => void
    vi.spyOn(api.continuousProgress, 'list').mockReturnValue(new Promise(done => { resolve = loops => done({ loops }) }))
    await dom.render(<ContinuousProgressControl session={composerSession()} targetName="Original task agent" />)
    expect(dom.container.querySelector('.automation-target')!.textContent).toContain('Original task agent')
    expect(dom.container.querySelector('[data-progress-details="target"]')!.textContent).toContain(target.agentSessionId)
    await openNewAutomation()
    await dom.click('[aria-label="Automation type"] input[value="progress"]')
    const field = dom.container.querySelector<HTMLTextAreaElement>('form[aria-label="Continuous progress setup"] textarea')!
    await act(async () => {
      field.focus()
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(field, '候选输入')
      field.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true, data: '候选输入' }))
      field.dispatchEvent(new CompositionEvent('compositionupdate', { bubbles: true, data: '候选输入' }))
    })
    await act(async () => resolve([saved()]))
    expect(dom.container.querySelector('form[aria-label="Continuous progress setup"] textarea')).toBe(field)
    expect(document.activeElement).toBe(field)
    expect(field.value).toBe('候选输入')
    expect(dom.container.querySelector<HTMLButtonElement>('form[aria-label="Continuous progress setup"] button[type="submit"]')!.disabled).toBe(true)
    await act(async () => field.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, data: '确认后的续行提示' })))
    expect(dom.container.querySelector<HTMLButtonElement>('form[aria-label="Continuous progress setup"] button[type="submit"]')!.disabled).toBe(false)
  })

  async function edit(selector: string, value: string) {
    await showProgressEditor()
    const element = dom.container.querySelector<HTMLInputElement | HTMLTextAreaElement>('form[aria-label="Continuous progress setup"] ' + selector)!
    await act(async () => {
      const prototype = element.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype
      Object.getOwnPropertyDescriptor(prototype, 'value')!.set!.call(element, value)
      element.dispatchEvent(new Event('input', { bubbles: true }))
    })
  }
  const submit = async () => { await showProgressEditor(); await dom.click('form[aria-label="Continuous progress setup"] button[type="submit"]') }
  const draftKey = 'progress-update:' + JSON.stringify(Object.values(target))
  const held = () => useLauncherState.getState().drafts[draftKey]

  it.each(['create', 'update'])('keeps empty and invalid minutes editable before preparing a progress %s', async kind => {
    const epoch = vi.spyOn(api.sessions, 'readInputEpoch').mockResolvedValue(null)
    const create = vi.spyOn(api.continuousProgress, 'create').mockRejectedValue(new Error('Missing receipt'))
    const update = vi.spyOn(api.continuousProgress, 'update').mockRejectedValue(new Error('Missing receipt'))
    vi.spyOn(api.continuousProgress, 'list').mockResolvedValue({ loops: kind === 'update' ? [saved()] : [] })
    await dom.render(<ContinuousProgressControl session={composerSession()} />)
    await edit('textarea', 'Keep my settings')
    const form = dom.container.querySelector<HTMLFormElement>('form[aria-label="Continuous progress setup"]')!
    const button = form.querySelector<HTMLButtonElement>('button[type="submit"]')!
    for (const value of ['', '0.5', '9007199254740991']) {
      await edit('input[type="number"]', value)
      await act(async () => form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })))
      expect(epoch).not.toHaveBeenCalled()
      expect(create).not.toHaveBeenCalled()
      expect(update).not.toHaveBeenCalled()
      expect(held()?.progressRequest).toBeUndefined()
      expect(held()?.progressUpdate).toBeUndefined()
      expect(held()?.progressDraft).toMatchObject({ interval: value, prompt: 'Keep my settings' })
      expect(button.disabled).toBe(true)
      expect(form.textContent).toContain('at least one minute')
    }
    await edit('input[type="number"]', '1.5')
    expect(button.disabled).toBe(false)
    await submit()
    expect(kind === 'create' ? create : update).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ intervalMs: 90_000 }))
    if (kind === 'update') {
      const original = held()!.progressUpdate!
      await edit('input[type="number"]', '')
      await submit()
      expect(update.mock.calls).toEqual([[original], [original]])
      expect(held()?.progressDraft?.interval).toBe('')
    }
  })

  it('claims creation before reading the epoch across reopened editors and releases only that draft', async () => {
    const first = deferred<string | null>()
    const reader = vi.spyOn(api.sessions, 'readInputEpoch').mockReturnValueOnce(first.promise).mockResolvedValue('later')
    vi.spyOn(api.continuousProgress, 'list').mockResolvedValue({ loops: [] })
    const create = vi.spyOn(api.continuousProgress, 'create').mockImplementation(async input =>
      confirmed({ ...input.target, loopId: input.operationId, intervalMs: input.intervalMs, prompt: input.prompt,
        status: 'active', nextCheckAt: 60_000, creationOperationId: input.operationId, inputEpoch: input.inputEpoch! }))
    const open = async (id = target.agentSessionId) => {
      await dom.render(null)
      await dom.render(<ContinuousProgressControl session={composerSession(id)} />)
      await showProgressEditor()
    }
    await open()
    await edit('textarea', 'Shared text')
    await submit()
    await vi.waitFor(() => expect(reader).toHaveBeenCalledOnce())
    await open()
    await submit()
    await open('independent')
    await edit('textarea', 'Shared text')
    await submit()
    expect(create.mock.calls.map(([input]) => input.target.agentSessionId)).toEqual(['independent'])
    await open()
    await submit()
    expect(reader).toHaveBeenCalledTimes(2)
    expect(held()?.progressRequest).toBeUndefined()
    await act(async () => first.resolve('first'))
    expect(create.mock.calls.map(([input]) => [input.target.agentSessionId, input.inputEpoch])).toEqual([
      ['independent', 'later'], [target.agentSessionId, 'first']
    ])
    expect(held()?.progressRequest).toBeUndefined()
    expect(held()?.progressDraft).toBeUndefined()
    await open()
    await edit('textarea', 'Shared text')
    await submit()
    expect(reader).toHaveBeenCalledTimes(3)
    expect(new Set(create.mock.calls.map(([input]) => input.operationId)).size).toBe(3)
  })

  it('releases the preparation after persistence so a kept unknown creation can coexist with a new intent', async () => {
    vi.spyOn(api.sessions, 'readInputEpoch').mockResolvedValue(null)
    vi.spyOn(api.continuousProgress, 'list').mockResolvedValue({ loops: [] })
    const lost = deferred<never>()
    const create = vi.spyOn(api.continuousProgress, 'create').mockReturnValueOnce(lost.promise)
      .mockImplementation(async input => confirmed({ ...input.target, loopId: 'new-loop', intervalMs: input.intervalMs,
        prompt: input.prompt, status: 'active', nextCheckAt: 60_000, creationOperationId: input.operationId }))
    await dom.render(<ContinuousProgressControl session={composerSession()} />)
    await edit('textarea', 'Earlier intent')
    await submit()
    await vi.waitFor(() => expect(create).toHaveBeenCalledOnce())
    const original = held()!.progressRequest!
    await dom.render(null)
    await dom.render(<ContinuousProgressControl session={composerSession()} />)
    await act(async () => [...dom.container.querySelectorAll('button')].find(button => button.textContent === 'Keep unknown request and edit')!.click())
    await edit('textarea', 'Independent intent')
    await submit()
    await act(async () => { lost.reject(new Error('Earlier response missing')); await lost.promise.catch(() => {}) })
    expect(create).toHaveBeenCalledTimes(2)
    expect(create.mock.calls[1]![0].operationId).not.toBe(original.input.operationId)
    expect(held()?.unconfirmedProgressRequests).toEqual([original])
    expect(held()?.progressRequest).toBeUndefined()
    expect(dom.container.textContent).toContain('Original result remains unconfirmed.')
    expect(dom.container.textContent).toContain(original.input.operationId)
    expect(dom.container.querySelector('[data-progress-state]')?.getAttribute('data-progress-state')).toBe('active')
    expect(dom.container.querySelector('.continuous-progress-panel__summary')?.textContent).toContain('Next check')
  })

  it('checks only the retained operation and keeps an independent pending creation and its draft', async () => {
    const list = vi.spyOn(api.continuousProgress, 'list').mockResolvedValue({ loops: [] })
    vi.spyOn(api.sessions, 'readInputEpoch').mockResolvedValue(null)
    const create = vi.spyOn(api.continuousProgress, 'create').mockRejectedValue(new Error('Lost reply'))
    await dom.render(<ContinuousProgressControl session={composerSession()} />)
    await edit('textarea', 'First intent')
    await submit()
    const original = held()!.progressRequest!
    const keep = () => act(async () => [...dom.container.querySelectorAll('button')].find(button => button.textContent === 'Keep unknown request and edit')!.click())
    await keep()
    await edit('textarea', 'Another retained intent')
    await submit()
    const other = held()!.progressRequest!
    await keep()
    await edit('textarea', 'Next intent')
    await submit()
    const next = held()!
    expect(next.progressDraftOperationId).toBe(create.mock.calls[2]![0].operationId)
    const check = [...dom.container.querySelectorAll('button')].find(button => button.textContent === 'Check retained request')!
    expect(check).toBeDefined()
    await act(async () => { check.closest('details')!.open = true })
    const receipt = { target, operationId: original.input.operationId, requestDigest: continuousProgressRequestDigest(original.input) }
    list.mockClear()
    list.mockRejectedValueOnce(new Error('Original Host unavailable'))
      .mockResolvedValueOnce({ loops: [] })
      .mockResolvedValueOnce({ loops: [], creationReceipt: { ...receipt, requestDigest: continuousProgressRequestDigest(next.progressRequest!.input) } })
      .mockResolvedValueOnce({ loops: [], creationReceipt: receipt })
    for (const notice of ['Original Host unavailable', 'still unconfirmed', 'still unconfirmed']) {
      await act(async () => check.click())
      expect(held()).toEqual(next)
      expect(check.closest('details')!.textContent).toContain(notice)
    }
    await act(async () => check.click())
    expect(held()?.unconfirmedProgressRequests).toEqual([other])
    expect(held()?.progressRequest).toBe(next.progressRequest)
    expect(held()?.progressDraft).toBe(next.progressDraft)
    expect(held()?.progressDraftOperationId).toBe(next.progressDraftOperationId)
    expect(list.mock.calls).toEqual(Array(4).fill([target, original.input.operationId]))
    expect(create).toHaveBeenCalledTimes(3)
  })

  it.each(['saved', 'reverted'] as const)('keeps an unsubmitted task source after a second prompt update and reopening when %s', async mode => {
    const creation = deferred<void>(), updating = deferred<void>()
    vi.spyOn(api.sessions, 'readInputEpoch').mockResolvedValue(null)
    const list = vi.spyOn(api.continuousProgress, 'list').mockResolvedValue({ loops: [] })
    const create = vi.spyOn(api.continuousProgress, 'create').mockImplementation(async input => {
      await creation.promise
      return confirmed({ ...input.target, loopId: 'created', intervalMs: input.intervalMs, prompt: input.prompt,
        status: 'active', nextCheckAt: 60_000, revision: 1, creationOperationId: input.operationId })
    })
    const reopen = async () => {
      await dom.render(null)
      await useLauncherState.persist.rehydrate()
      await dom.render(<ContinuousProgressControl session={composerSession()} />)
      await showProgressEditor()
    }
    await reopen()
    await edit('textarea', 'First draft')
    await submit()
    await vi.waitFor(() => expect(create).toHaveBeenCalledOnce())
    await reopen()
    await dom.click('[aria-label="Optional task source"] summary')
    await dom.click('[aria-label="Optional task source"] input[type="checkbox"]')
    await edit('[aria-label="Feature ID"]', 'f-new')
    const source = held()?.progressDraft?.source
    expect(source).toMatchObject({ enabled: true, id: 'f-new' })
    await act(async () => { creation.resolve(); await create.mock.results[0]!.value })
    expect(held()?.progressRequest).toBeUndefined()
    const { loop } = await create.mock.results[0]!.value
    list.mockResolvedValue({ loops: [loop] })
    await reopen()
    const updated = { ...loop, prompt: 'Second version', revision: 2 }
    const update = vi.spyOn(api.continuousProgress, 'update').mockImplementation(async () => {
      await updating.promise
      return confirmed(updated)
    })
    await edit('textarea', updated.prompt)
    await submit()
    await vi.waitFor(() => expect(update).toHaveBeenCalledOnce())
    expect(create.mock.calls[0]![0]).not.toHaveProperty('taskSource')
    expect(update.mock.calls[0]![0]).not.toHaveProperty('taskSource')
    if (mode === 'reverted') {
      await edit('textarea', 'Temporary edit')
      await edit('textarea', updated.prompt)
    }
    await act(async () => { updating.resolve(); await update.mock.results[0]!.value })
    list.mockResolvedValue({ loops: [updated] })
    await reopen()
    expect(held()?.progressUpdate).toBeUndefined()
    expect(held()?.progressDraft).toEqual(mode === 'saved' ? { source } : { source, prompt: updated.prompt, expectedLoop: updated })
    const retained = dom.container.querySelector('[aria-label="Task source draft"]')
    expect(retained?.closest('[hidden]')).toBeNull()
    expect(retained?.textContent).toContain('f-new')
    expect(retained?.querySelector('input')).toBeNull()
    list.mockResolvedValue({ loops: [{ ...updated, status: 'stopped' }] })
    await reopen()
    expect(dom.container.querySelector<HTMLInputElement>('[aria-label="Feature ID"]')?.value).toBe('f-new')
    expect(create).toHaveBeenCalledOnce()
  })

  it.each([true, false])('clears only the task source included in the confirmed creation when binding is %s', async enabled => {
    vi.spyOn(api.sessions, 'readInputEpoch').mockResolvedValue(null)
    vi.spyOn(api.continuousProgress, 'list').mockResolvedValue({ loops: [] })
    const create = vi.spyOn(api.continuousProgress, 'create').mockImplementation(async input =>
      confirmed({ ...input.target, loopId: 'created', intervalMs: input.intervalMs, prompt: input.prompt, status: 'active',
        nextCheckAt: 60_000, creationOperationId: input.operationId, ...(input.taskSource && { taskSource: input.taskSource }) }))
    await dom.render(<ContinuousProgressControl session={composerSession()} />)
    await edit('textarea', 'First draft')
    await dom.click('[aria-label="Optional task source"] summary')
    const toggle = '[aria-label="Optional task source"] input[type="checkbox"]'
    await dom.click(toggle)
    await edit('[aria-label="Feature ID"]', 'f-test')
    await edit('[aria-label="Tracker root"]', _hygiene_fixturePath('tracker'))
    await edit('[aria-label="Public Tracker script"]', _hygiene_fixturePath('tracker/reader'))
    if (!enabled) await dom.click(toggle)
    const source = held()?.progressDraft?.source
    await submit()
    expect(create.mock.calls[0]![0].taskSource?.ownerId).toBe(enabled ? 'f-test' : undefined)
    expect(held()?.progressRequest).toBeUndefined()
    expect(held()?.progressDraft).toEqual(enabled ? undefined : { source })
  })

  it.each(['unchanged', 'interval', 'source', 'during preparation', 'reverted'])('settles only the submitted creation draft after remount: %s', async mode => {
    const epoch = deferred<string | null>()
    const reply = deferred<void>()
    vi.spyOn(api.sessions, 'readInputEpoch').mockReturnValue(epoch.promise)
    vi.spyOn(api.continuousProgress, 'list').mockResolvedValue({ loops: [] })
    const create = vi.spyOn(api.continuousProgress, 'create').mockImplementation(async input => {
      await reply.promise
      return confirmed({ ...input.target, loopId: 'created', prompt: input.prompt, intervalMs: input.intervalMs,
        status: 'active', nextCheckAt: 60_000, creationOperationId: input.operationId })
    })
    const render = () => dom.render(<ContinuousProgressControl session={composerSession()} />)
    await render()
    await edit('textarea', 'First draft')
    await submit()
    await vi.waitFor(() => expect(api.sessions.readInputEpoch).toHaveBeenCalledOnce())
    if (mode === 'during preparation') await edit('textarea', 'Edited before dispatch')
    await act(async () => epoch.resolve(null))
    await vi.waitFor(() => expect(create).toHaveBeenCalledOnce())
    expect(create.mock.calls[0]![0].prompt).toBe('First draft')
    await dom.render(null)
    await useLauncherState.persist.rehydrate()
    await render()
    if (mode === 'interval') await edit('input[type="number"]', '65')
    if (mode === 'source') {
      await showProgressEditor()
      await dom.click('[aria-label="Optional task source"] summary')
      await dom.click('[aria-label="Optional task source"] input[type="checkbox"]')
      await edit('[aria-label="Feature ID"]', 'f-new')
    }
    if (mode === 'reverted') {
      await edit('textarea', 'Second draft')
      await edit('textarea', 'First draft')
    }
    const before = held()?.progressDraft
    expect(before).toBeDefined()
    expect(held()?.progressRequest?.dispatch).toBe('started')
    await act(async () => { reply.resolve(); await create.mock.results[0]!.value })
    await vi.waitFor(() => expect(held()?.progressRequest).toBeUndefined())
    expect(held()?.progressDraft).toEqual(mode === 'unchanged' ? undefined : before)
    expect(dom.draft()).toBe('Keep my draft')
  })

  it.each(['success', 'refusal'] as const)('does not settle another update when the old %s arrives after review', async outcome => {
    const original = saved()
    const reply = deferred<ReturnType<typeof confirmed>>()
    const update = vi.spyOn(api.continuousProgress, 'update').mockReturnValueOnce(reply.promise)
      .mockRejectedValueOnce(new Error('New reply missing'))
    await mount(original)
    await edit('textarea', 'First update')
    await submit()
    await vi.waitFor(() => expect(update).toHaveBeenCalledOnce())
    await dom.render(null)
    await mount(original)
    await showProgressEditor()
    await act(async () => [...dom.container.querySelectorAll('button')].find(button => button.textContent === 'Review latest settings')!.click())
    await edit('textarea', 'New update')
    await submit()
    const pending = held()?.progressUpdate
    expect(pending?.prompt).toBe('New update')
    expect(pending?.operationId).not.toBe(update.mock.calls[0]![0].operationId)
    const before = held()?.progressDraft
    await act(async () => {
      if (outcome === 'success') reply.resolve(confirmed({ ...original, prompt: 'First update', revision: 1 }))
      else reply.reject(Object.assign(new Error('Earlier rejection'), { code: 'CONTROL_REQUEST_CONFLICT' }))
      await reply.promise.catch(() => {})
    })
    expect(held()?.progressUpdate).toEqual(pending)
    expect(held()?.progressDraft).toEqual(before)
    update.mockResolvedValueOnce(confirmed({ ...original, prompt: 'New update', revision: 1 }))
    await submit()
    expect(update.mock.calls[2]![0]).toEqual(pending)
    expect(held()?.progressDraft).toBeUndefined()
    expect(held()?.progressUpdate).toBeUndefined()
  })

  it('keeps the same unconfirmed operation when the first attempt is refused after a retry', async () => {
    const original = saved()
    const reply = deferred<ReturnType<typeof confirmed>>()
    const update = vi.spyOn(api.continuousProgress, 'update').mockReturnValueOnce(reply.promise)
      .mockRejectedValueOnce(new Error('Retry response lost'))
    await mount(original)
    await edit('textarea', 'Original update')
    await submit()
    await vi.waitFor(() => expect(update).toHaveBeenCalledOnce())
    await dom.render(null)
    await mount(original)
    await submit()
    expect(update.mock.calls[1]).toEqual(update.mock.calls[0])
    await act(async () => {
      reply.reject(Object.assign(new Error('First refusal'), { code: 'CONTROL_PERMISSION_DENIED' }))
      await reply.promise.catch(() => {})
    })
    expect(held()?.progressUpdate).toEqual(update.mock.calls[0]![0])
    expect(held()?.progressDraft?.prompt).toBe('Original update')
  })

  it.each(['unchanged', 'reverted', 'legacy'])('retries a restored update without reclaiming the %s draft', async mode => {
    const original = saved()
    const update = vi.spyOn(api.continuousProgress, 'update').mockRejectedValueOnce(new Error('Reply missing'))
      .mockRejectedValueOnce(Object.assign(new Error('Retry refused'), { code: 'CONTROL_PERMISSION_DENIED' }))
    await mount(original)
    await edit('textarea', 'Submitted')
    await submit()
    const request = held()!.progressUpdate!
    if (mode === 'reverted') {
      await edit('textarea', 'Revised')
      await edit('textarea', 'Submitted')
    }
    await dom.render(null)
    if (mode === 'legacy') {
      const { progressDraftOperationId, ...legacy } = held()!
      expect(progressDraftOperationId).toBe(request.operationId)
      useLauncherState.setState({ drafts: { [draftKey]: legacy } })
    }
    await useLauncherState.persist.rehydrate()
    await mount(original)
    await submit()
    expect(held()?.progressUpdate).toEqual(request)
    expect(held()?.progressDraft?.prompt).toBe(request.prompt)
    update.mockResolvedValueOnce(confirmed({ ...original, prompt: request.prompt, revision: 1 }))
    await submit()
    expect(update.mock.calls).toEqual([[request], [request], [request]])
    expect(held()?.progressUpdate).toBeUndefined()
    expect(held()?.progressDraft?.prompt).toBe(mode === 'unchanged' ? undefined : request.prompt)
  })

  it.each([
    { winner: 'first', order: 'success first' },
    { winner: 'first', order: 'failure first' },
    { winner: 'retry', order: 'success first' },
    { winner: 'retry', order: 'failure first' }
  ])('shares the confirmed $winner save across both editors with $order', async ({ winner, order }) => {
    const original = saved('paused')
    const accepted = { ...original, prompt: 'Confirmed by Host', revision: 1 }
    const success = deferred<ReturnType<typeof confirmed>>(), failure = deferred<never>()
    const list = vi.spyOn(api.continuousProgress, 'list').mockResolvedValue({ loops: [original] })
    const update = vi.spyOn(api.continuousProgress, 'update')
      .mockReturnValueOnce(winner === 'first' ? success.promise : failure.promise)
      .mockReturnValueOnce(winner === 'retry' ? success.promise : failure.promise)
    await dom.render(<><ContinuousProgressControl session={composerSession()} />
      <section aria-label="Peer"><ContinuousProgressControl session={composerSession()} /></section></>)
    await edit('textarea', accepted.prompt)
    await submit()
    await vi.waitFor(() => expect(update).toHaveBeenCalledOnce())
    await dom.click('[aria-label="Peer"] [aria-label="Edit continuous progress"]')
    await dom.click('[aria-label="Peer"] form[aria-label="Continuous progress setup"] button[type="submit"]')
    expect(update.mock.calls[1]).toEqual(update.mock.calls[0])
    const lose = () => act(async () => { failure.reject(new Error('Reply lost')); await failure.promise.catch(() => {}) })
    if (order === 'failure first') {
      await lose()
      expect(dom.container.textContent).toContain('Reply lost')
      expect(held()?.progressUpdate).toEqual(update.mock.calls[0]![0])
    }
    await act(async () => success.resolve(confirmed(accepted)))
    expect(held()?.progressUpdate).toBeUndefined()
    expect(held()?.progressDraft).toBeUndefined()
    const submits = dom.container.querySelectorAll<HTMLButtonElement>('form[aria-label="Continuous progress setup"] button[type="submit"]')
    expect([...submits].map(button => button.disabled)).toEqual([false, false])
    if (order === 'success first') await lose()
    const views = dom.container.querySelectorAll('[data-progress-state]')
    expect(views).toHaveLength(2)
    for (const view of views) {
      expect(view.textContent).not.toContain('Reply lost')
      expect(view.getAttribute('data-progress-state')).toBe('paused')
      expect(view.querySelector('[data-progress-details="configuration"]')?.textContent).toContain(accepted.prompt)
      const form = view.querySelector<HTMLFormElement>('form[aria-label="Continuous progress setup"]')!
      expect(form.textContent).toContain('Changes saved.')
      expect(form.querySelector('textarea')!.value).toBe(accepted.prompt)
      expect(form.querySelector<HTMLButtonElement>('button[type="submit"]')!.disabled).toBe(false)
    }
    expect(list).toHaveBeenCalledTimes(2)
    expect(update).toHaveBeenCalledTimes(2)
    update.mockResolvedValueOnce(confirmed({ ...accepted, revision: 2 }))
    await dom.click('[aria-label="Peer"] form[aria-label="Continuous progress setup"] button[type="submit"]')
    expect(update.mock.calls[2]![0].expectedLoop).toEqual(accepted)
  })

  it('ignores a failed review after the original update is confirmed in the other editor', async () => {
    const original = saved()
    const reply = deferred<ReturnType<typeof confirmed>>(), review = deferred<never>()
    const list = vi.spyOn(api.continuousProgress, 'list').mockResolvedValue({ loops: [original] })
    vi.spyOn(api.continuousProgress, 'update').mockReturnValueOnce(reply.promise)
    await dom.render(<><ContinuousProgressControl session={composerSession()} />
      <section aria-label="Peer"><ContinuousProgressControl session={composerSession()} /></section></>)
    await edit('textarea', 'New settings')
    await submit()
    const peer = dom.container.querySelector('[aria-label="Peer"]')!
    await dom.click('[aria-label="Peer"] [aria-label="Edit continuous progress"]')
    list.mockReturnValueOnce(review.promise)
    await act(async () => [...peer.querySelectorAll('button')].find(button => button.textContent === 'Review latest settings')!.click())
    expect(list).toHaveBeenCalledTimes(3)
    await act(async () => reply.resolve(confirmed({ ...original, prompt: 'New settings', revision: 1 })))
    await act(async () => { review.reject(new Error('Old review failed')); await review.promise.catch(() => {}) })
    expect(peer.textContent).not.toContain('Old review failed')
    expect(peer.textContent).toContain('Changes saved.')
    expect(held()?.progressUpdate).toBeUndefined()
  })

  it.each(['success', 'failure', 'reopen'])('retires an older conflict review after a newer save on %s', async outcome => {
    const original = saved()
    const latest = { ...original, prompt: 'Another author', revision: 2 }
    const accepted = { ...latest, prompt: 'Newly saved draft', revision: 3 }
    const delayed = deferred<{ loops: ContinuousProgressLoop[] }>()
    const refusal = Object.assign(new Error('Changed settings'), { code: 'CONTROL_REQUEST_CONFLICT' })
    const update = vi.spyOn(api.continuousProgress, 'update').mockRejectedValue(refusal)
    await mount(original)
    await edit('textarea', 'Before review')
    await submit()
    const list = vi.mocked(api.continuousProgress.list).mockResolvedValue({ loops: [latest] })
    list.mockReturnValueOnce(delayed.promise)
    const review = () => act(async () => [...dom.container.querySelectorAll('button')].find(button => button.textContent === 'Review latest settings')!.click())
    await review()
    expect(list).toHaveBeenCalledTimes(2)
    if (outcome === 'reopen') {
      await dom.render(null)
      await dom.render(<ContinuousProgressControl session={composerSession()} />)
      await submit()
    }
    await review()
    await edit('textarea', accepted.prompt)
    update.mockResolvedValueOnce(confirmed(accepted))
    await submit()
    expect(update.mock.calls.at(-1)![0].expectedLoop).toEqual(latest)
    expect(held()?.progressDraft).toBeUndefined()
    list.mockResolvedValue({ loops: [accepted] })
    await act(async () => {
      if (outcome === 'failure') delayed.reject(new Error('Earlier review failed'))
      else delayed.resolve({ loops: [latest] })
      await delayed.promise.catch(() => {})
    })
    expect(held()?.progressDraft).toBeUndefined()
    expect(dom.container.textContent).not.toContain('Earlier review failed')
    expect(dom.container.textContent).toContain('Changes saved.')
    expect(dom.container.querySelector('[data-progress-details="configuration"]')?.textContent).toContain(accepted.prompt)
    await dom.render(null)
    await useLauncherState.persist.rehydrate()
    await dom.render(<ContinuousProgressControl session={composerSession()} />)
    await showProgressEditor()
    expect(dom.container.querySelector<HTMLTextAreaElement>('form[aria-label="Continuous progress setup"] textarea')!.value).toBe(accepted.prompt)
  })

  it.each([1, 20])('publishes a save without reading or rendering %i unrelated editors', async count => {
    const original = saved()
    const reads = vi.spyOn(api.continuousProgress, 'list').mockResolvedValue({ loops: [original] })
    const accepted = { ...original, prompt: 'Only the original editor changes', revision: 1 }
    const receipt = deferred<ReturnType<typeof confirmed>>()
    const update = vi.spyOn(api.continuousProgress, 'update').mockReturnValue(receipt.promise)
    const commits = vi.fn()
    await dom.render(<>
      <ContinuousProgressControl session={composerSession()} />
      <Profiler id="unrelated" onRender={commits}>
        {Array.from({ length: count }, (_, index) => <ContinuousProgressControl key={index} session={composerSession(`other-${index}`)} visible={false} />)}
      </Profiler>
    </>)
    expect(commits).toHaveBeenCalled()
    await edit('textarea', accepted.prompt)
    await submit()
    expect(update).toHaveBeenCalledOnce()
    commits.mockClear()
    await act(async () => receipt.resolve(confirmed(accepted)))
    expect(dom.container.querySelector('[data-progress-details="configuration"]')?.textContent).toContain(accepted.prompt)
    expect(reads).toHaveBeenCalledExactlyOnceWith(target)
    expect(commits).not.toHaveBeenCalled()
  })

  it('shares the edited fields between live editors while a retry awaits the same operation', async () => {
    const original = saved()
    const reply = deferred<ReturnType<typeof confirmed>>()
    vi.spyOn(api.continuousProgress, 'list').mockResolvedValue({ loops: [original] })
    const update = vi.spyOn(api.continuousProgress, 'update').mockReturnValueOnce(reply.promise)
      .mockRejectedValueOnce(new Error('Retry reply lost'))
    await dom.render(<><ContinuousProgressControl session={composerSession()} />
      <section aria-label="Other window"><ContinuousProgressControl session={composerSession()} /></section></>)
    await edit('textarea', 'Submitted')
    await submit()
    await vi.waitFor(() => expect(update).toHaveBeenCalledOnce())
    const peer = '[aria-label="Other window"] '
    await dom.click(peer + '[aria-label="Edit continuous progress"]')
    const form = peer + 'form[aria-label="Continuous progress setup"] '
    const text = dom.container.querySelector<HTMLTextAreaElement>(form + 'textarea')!
    expect(text.value).toBe('Submitted')
    await dom.click(form + 'button[type="submit"]')
    expect(update.mock.calls[1]).toEqual(update.mock.calls[0])
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(text, 'From second editor')
      text.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await edit('input[type="number"]', '42')
    const accepted = { ...original, prompt: 'Submitted', revision: 1 }
    await act(async () => reply.resolve(confirmed(accepted)))
    expect(held()?.progressUpdate).toBeUndefined()
    expect(held()?.progressDraft).toMatchObject({ prompt: 'From second editor', interval: '42', expectedLoop: accepted })
    expect(text.value).toBe('From second editor')
    update.mockResolvedValueOnce(confirmed({ ...accepted, prompt: 'From second editor', revision: 2, intervalMs: 2_520_000 }))
    await dom.click(form + 'button[type="submit"]')
    expect(update.mock.calls[2]![0]).toMatchObject({ expectedLoop: accepted, prompt: 'From second editor', intervalMs: 2_520_000 })
    expect(held()?.progressDraft).toBeUndefined()
  })

  it.each(['active', 'paused'] as const)('edits and saves the original %s loop without a second creation or state action', async status => {
    const original = saved(status), updated = { ...original, intervalMs: 3_600_000, prompt: '检查最新成果', revision: 1 }
    const update = vi.spyOn(api.continuousProgress, 'update').mockResolvedValue(confirmed(updated))
    const create = vi.spyOn(api.continuousProgress, 'create'), action = vi.spyOn(api.continuousProgress, 'action')
    await mount(original)
    await showProgressEditor()
    expect(dom.container.querySelector<HTMLElement>('[data-automation-view="overview"]')!.hidden).toBe(true)
    expect(dom.container.querySelector<HTMLElement>('[data-automation-view="editor"]')!.hidden).toBe(false)
    const chooser = dom.container.querySelector<HTMLElement>('[aria-label="Automation type"]')
    expect(chooser === null || chooser.closest('[hidden]') !== null).toBe(true)
    expect(dom.container.querySelector<HTMLTextAreaElement>('form[aria-label="Continuous progress setup"] textarea')!.value).toBe(savedPrompt)
    expect(dom.container.querySelector<HTMLInputElement>('form[aria-label="Continuous progress setup"] input[type="number"]')!.value).toBe('17')
    await edit('input[type="number"]', '60'); await edit('textarea', '检查最新成果')
    await submit()
    expect(update).toHaveBeenCalledExactlyOnceWith({ target, loopId: original.loopId, expectedLoop: original, intervalMs: 3_600_000, prompt: '检查最新成果', operationId: expect.any(String) })
    expect(create).not.toHaveBeenCalled(); expect(action).not.toHaveBeenCalled()
    expect(dom.container.textContent).toContain('Changes saved.')
    if (status === 'paused') expect(dom.container.textContent).toContain('remains paused')
    expect(useLauncherState.getState().drafts['progress-update:' + JSON.stringify(Object.values(target))]?.progressUpdate).toBeUndefined()
  })

  it('shows a later observation failure in the current editor without hiding the confirmed save receipt', async () => {
    const original = saved('paused')
    await mount(original)
    const updated = { ...original, prompt: 'Confirmed update', revision: 1 }
    vi.spyOn(api.continuousProgress, 'update').mockResolvedValue(confirmed(updated))
    await edit('textarea', updated.prompt); await submit()
    const editor = dom.container.querySelector<HTMLElement>('[data-automation-view="editor"]')!
    expect(editor.hidden).toBe(false)
    expect([...editor.querySelectorAll('[role="status"]')].filter(node => !node.closest('[hidden]')).map(node => node.textContent).join(' ')).toContain('Changes saved.')
    vi.mocked(api.continuousProgress.list).mockRejectedValueOnce(new Error('Current observation unavailable'))
    await act(async () => document.dispatchEvent(new Event('visibilitychange')))
    await vi.waitFor(() => {
      const notices = [...editor.querySelectorAll('[role="status"]')].filter(node => !node.closest('[hidden]'))
      expect(notices.length).toBeGreaterThan(0)
      expect(notices.map(node => node.textContent).join(' ')).toContain('Current observation unavailable')
      expect(notices.map(node => node.textContent).join(' ')).toContain('Changes saved.')
    })
    expect(editor.querySelector<HTMLTextAreaElement>('form[aria-label="Continuous progress setup"] textarea')!.value).toBe(updated.prompt)
    expect(dom.draft()).toBe('Keep my draft')
  })

  it('keeps the exact failed save through observations and retries without sending a newer draft', async () => {
    await mount(saved())
    const update = vi.spyOn(api.continuousProgress, 'update').mockRejectedValueOnce(new Error('Save reply lost'))
    await edit('textarea', 'Original requested update'); await submit()
    const request = structuredClone(update.mock.calls[0]![0])
    await edit('textarea', 'A newer unsaved draft')
    await act(async () => document.dispatchEvent(new Event('visibilitychange')))
    expect(update).toHaveBeenCalledTimes(1)
    expect(dom.container.textContent).toContain('Previous save is unconfirmed')
    expect(dom.container.textContent).toContain('Save reply lost')
    update.mockResolvedValueOnce(confirmed({ ...saved(), prompt: request.prompt, revision: 1 }))
    await submit()
    expect(update).toHaveBeenLastCalledWith(request)
    expect(dom.container.querySelector<HTMLTextAreaElement>('form[aria-label="Continuous progress setup"] textarea')!.value).toBe('A newer unsaved draft')
    expect(dom.container.querySelector<HTMLButtonElement>('form[aria-label="Continuous progress setup"] button[type="submit"]')!.textContent).toBe('Save changes')
  })

  it('keeps a draft after a configuration conflict and only adopts a fresh baseline on explicit review', async () => {
    await mount(saved())
    const update = vi.spyOn(api.continuousProgress, 'update').mockRejectedValueOnce(Object.assign(new Error('Original configuration changed'), { code: 'CONTROL_REQUEST_CONFLICT' }))
    await edit('textarea', 'My retained update'); await submit()
    const latest = { ...saved(), prompt: 'Someone else changed it', revision: 2 }
    vi.mocked(api.continuousProgress.list).mockResolvedValue({ loops: [latest] })
    const review = [...dom.container.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent === 'Review latest settings')!
    await act(async () => review.click())
    expect(dom.container.querySelector<HTMLTextAreaElement>('form[aria-label="Continuous progress setup"] textarea')!.value).toBe('My retained update')
    expect(dom.container.querySelector('.continuous-progress-control__prompt')!.textContent).toBe(latest.prompt)
    update.mockResolvedValueOnce(confirmed({ ...latest, prompt: 'My retained update', revision: 3 }))
    await submit()
    expect(update.mock.calls[1]![0].expectedLoop).toEqual(latest)
    expect(update.mock.calls[1]![0].operationId).not.toBe(update.mock.calls[0]![0].operationId)
  })

  it('keeps one original request action available through a configuration conflict and a pending read', async () => {
    const original = saved()
    await mount(original)
    vi.spyOn(api.continuousProgress, 'update').mockRejectedValueOnce(Object.assign(new Error('Original configuration changed'), { code: 'CONTROL_REQUEST_CONFLICT' }))
    await edit('textarea', 'My retained update'); await submit()
    expect(dom.container.textContent).toContain('Review latest settings')
    const key = 'progress-update:' + JSON.stringify([target.hostId, target.agentSessionId, target.providerId, target.workspacePath])
    const request = { kind: 'action' as const, dispatch: 'started' as const,
      input: { target, loopId: original.loopId, action: 'pause' as const, expectedLoop: original, operationId: 'retained-original-action' } }
    // Restore the original request at the existing private launcher-document seam.
    await act(async () => { useLauncherState.getState().setProgressRequest(key, request) })
    const notice = dom.container.querySelector<HTMLElement>('[aria-label="Original progress request"]')!
    const matches = [...dom.container.querySelectorAll<HTMLButtonElement>('button')].filter(button => button.textContent === 'Check original request')
    expect(matches).toHaveLength(1)
    const inspect = matches[0]!
    expect(inspect.closest('[aria-label="Original progress request"]')).toBe(notice)
    expect(inspect.closest('[hidden]')).toBeNull()
    expect(notice.querySelectorAll('.automation-button--primary')).toHaveLength(1)
    expect(dom.container.querySelector<HTMLButtonElement>('form[aria-label="Continuous progress setup"] button[type="button"]')?.textContent).toBe('Review latest settings')
    let release!: (loops: ContinuousProgressLoop[]) => void
    const reading = new Promise<ContinuousProgressLoop[]>(done => { release = done })
    vi.mocked(api.continuousProgress.list).mockImplementation(async (_target, operationId) => ({ loops: operationId === request.input.operationId ? await reading : [original] }))
    await act(async () => inspect.click())
    expect([...notice.querySelectorAll<HTMLButtonElement>('button')].every(button => button.disabled)).toBe(true)
    await act(async () => release([original]))
    await vi.waitFor(() => expect(inspect.disabled).toBe(false))
    expect(api.continuousProgress.list).toHaveBeenCalledWith(target, request.input.operationId)
    expect(useLauncherState.getState().drafts[key]?.progressRequest).toEqual(request)
    expect(dom.container.querySelector<HTMLTextAreaElement>('form[aria-label="Continuous progress setup"] textarea')!.value).toBe('My retained update')
  })

  it('retains an unknown original request when a newer configuration supersedes its receipt and lets the user explicitly save again', async () => {
    await mount(saved())
    const update = vi.spyOn(api.continuousProgress, 'update').mockRejectedValueOnce(new Error('Lost original reply'))
    await edit('textarea', 'Original unknown change'); await submit()
    const original = structuredClone(update.mock.calls[0]![0])
    update.mockRejectedValueOnce(Object.assign(new Error('The original update was superseded'), { code: 'CONTROL_REQUEST_CONFLICT' }))
    await submit()
    await edit('textarea', 'My next explicit change')
    const latest = { ...saved(), prompt: 'Another client updated', revision: 4 }
    vi.mocked(api.continuousProgress.list).mockResolvedValue({ loops: [latest] })
    await act(async () => [...dom.container.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent === 'Review latest settings')!.click())
    expect(dom.container.textContent).toContain(original.operationId)
    expect(dom.container.textContent).toContain('The previous save remains unconfirmed below.')
    expect(dom.container.querySelector<HTMLTextAreaElement>('form[aria-label="Continuous progress setup"] textarea')!.value).toBe('My next explicit change')
    update.mockResolvedValueOnce(confirmed({ ...latest, prompt: 'My next explicit change', revision: 5 }))
    await submit()
    expect(update.mock.calls[2]![0].expectedLoop).toEqual(latest)
    expect(update.mock.calls[2]![0].operationId).not.toBe(original.operationId)
    expect(Object.values(useLauncherState.getState().drafts).flatMap(draft => draft.unconfirmedProgressUpdates ?? [])).toEqual([original])
  })

  it('keeps a newer draft separately from its pending request across a different target and remount', async () => {
    await mount(saved())
    const update = vi.spyOn(api.continuousProgress, 'update').mockRejectedValueOnce(new Error('Save reply lost'))
    await edit('textarea', 'Original request'); await submit()
    const request = structuredClone(update.mock.calls[0]![0])
    await edit('textarea', 'New unsaved draft'); await edit('input[type="number"]', '60')
    await dom.render(<div />)
    vi.mocked(api.continuousProgress.list).mockResolvedValue({ loops: [] })
    const other = composerSession(); other.control = { ...other.control, agentSessionId: 'another-agent' }
    await dom.render(<ContinuousProgressControl session={other} />)
    expect(dom.container.querySelector<HTMLTextAreaElement>('form[aria-label="Continuous progress setup"] textarea')!.value).not.toBe('New unsaved draft')
    await mount(saved())
    expect(dom.container.querySelector<HTMLTextAreaElement>('form[aria-label="Continuous progress setup"] textarea')!.value).toBe('New unsaved draft')
    expect(dom.container.querySelector<HTMLInputElement>('form[aria-label="Continuous progress setup"] input[type="number"]')!.value).toBe('60')
    update.mockResolvedValueOnce(confirmed({ ...saved(), prompt: request.prompt, revision: 1 }))
    await submit()
    expect(update).toHaveBeenLastCalledWith(request)
    expect(dom.container.querySelector<HTMLTextAreaElement>('form[aria-label="Continuous progress setup"] textarea')!.value).toBe('New unsaved draft')
  })

  it('keeps the draft and an explicit retry when the original save request cannot be retained locally', async () => {
    await mount(saved())
    await edit('textarea', 'Retained in the editor')
    const update = vi.spyOn(api.continuousProgress, 'update')
    const remember = vi.spyOn(window.localStorage, 'setItem').mockImplementation(() => { throw new Error('Storage is unavailable') })
    await submit()
    expect(remember).toHaveBeenCalled(); expect(update).not.toHaveBeenCalled()
    expect(dom.container.querySelector<HTMLTextAreaElement>('form[aria-label="Continuous progress setup"] textarea')!.value).toBe('Retained in the editor')
    expect(dom.container.textContent).toContain('save request could not be retained')
    expect(dom.container.textContent).not.toContain('Previous save is unconfirmed')
    expect(Object.values(useLauncherState.getState().drafts).some(draft => !!draft.progressUpdate)).toBe(false)
    expect(Object.values(useLauncherState.getState().drafts).flatMap(draft => draft.unconfirmedProgressUpdates ?? [])).toEqual([expect.objectContaining({ prompt: 'Retained in the editor', notDispatched: true })])
    expect(dom.container.querySelector<HTMLButtonElement>('form[aria-label="Continuous progress setup"] button[type="submit"]')!.disabled).toBe(false)
    remember.mockRestore()
    await edit('textarea', 'The next explicit value')
    update.mockResolvedValueOnce(confirmed({ ...saved(), prompt: 'The next explicit value', revision: 1 }))
    await submit()
    expect(update.mock.calls[0]![0].prompt).toBe('The next explicit value')
  })

  it('retains untouched saved values when reviewing an unknown save and reopening the editor', async () => {
    await mount(saved())
    vi.spyOn(api.continuousProgress, 'update').mockRejectedValueOnce(new Error('Reply lost'))
    await submit()
    await act(async () => [...dom.container.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent === 'Review latest settings')!.click())
    await dom.render(<div />); await mount(saved())
    expect(dom.container.querySelector<HTMLTextAreaElement>('form[aria-label="Continuous progress setup"] textarea')!.value).toBe(savedPrompt)
    expect(dom.container.querySelector<HTMLInputElement>('form[aria-label="Continuous progress setup"] input[type="number"]')!.value).toBe('17')
  })

  it('creates a minute schedule for this Agent and keeps its draft while changing the automation type', async () => {
    vi.spyOn(api.continuousProgress, 'list').mockResolvedValue({ loops: [] })
    const create = vi.spyOn(api.schedule, 'create').mockRejectedValue(new Error('Original receipt unconfirmed'))
    await dom.render(<ContinuousProgressControl session={composerSession()} />)
    await openNewAutomation()
    const interval = dom.container.querySelector<HTMLInputElement>('[aria-label="Repeat interval in minutes"]')!
    const message = dom.container.querySelector<HTMLTextAreaElement>('[aria-label="Arranged message"]')!
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(interval, '1')
      interval.dispatchEvent(new Event('input', { bubbles: true }))
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(message, 'Check for the original result')
      message.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await dom.click('[aria-label="Automation type"] input[value="progress"]')
    expect(message.closest('[hidden]')).not.toBeNull()
    await dom.click('[aria-label="Automation type"] input[value="schedule"]')
    expect(message.closest('[hidden]')).toBeNull()
    expect(dom.container.querySelector('[aria-label="Arranged message"]')).toBe(message)
    expect(message.value).toBe('Check for the original result')
    const form = message.closest('form')!
    const submit = () => act(async () => { form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })) })
    const reveal = vi.spyOn(HTMLElement.prototype, 'scrollIntoView')
    await submit()
    expect(create).not.toHaveBeenCalled()
    const review = form.querySelector('.automation-review')
    expect(review?.textContent).toContain(message.value)
    expect(review?.textContent).toContain(target.agentSessionId)
    expect(reveal.mock.contexts).toContain(review)
    await submit()
    expect(create).toHaveBeenCalledOnce()
    const notice = dom.container.querySelector('.schedule-create .calendar-schedules__notice')
    expect(notice?.textContent).toContain('Original receipt unconfirmed')
    expect(reveal.mock.contexts).toContain(notice)
    expect(create.mock.calls[0]![0]).toMatchObject({ target, everyMs: 60000, prompt: 'Check for the original result', operationId: expect.any(String) })
    expect(message.value).toBe('Check for the original result')
  })

  it('returns from an isolated editor to its original entry without replacing the unsaved prompt', async () => {
    await mount(saved('paused'))
    const overview = dom.container.querySelector<HTMLElement>('[data-automation-view="overview"]')!
    const editor = dom.container.querySelector<HTMLElement>('[data-automation-view="editor"]')!
    const open = dom.container.querySelector<HTMLButtonElement>('[aria-label="Edit continuous progress"]')!
    const field = editor.querySelector<HTMLTextAreaElement>('form[aria-label="Continuous progress setup"] textarea')!
    expect(overview.hidden).toBe(false); expect(editor.hidden).toBe(true)
    await showProgressEditor()
    expect(overview.hidden).toBe(true); expect(editor.hidden).toBe(false)
    await edit('textarea', 'Keep this original draft after returning')
    await dom.render(<ContinuousProgressControl session={composerSession()} visible={false} />)
    expect(open.isConnected).toBe(false)
    await dom.render(<ContinuousProgressControl session={composerSession()} />)
    const currentEntry = dom.container.querySelector<HTMLButtonElement>('[aria-label="Edit continuous progress"]')!
    expect(currentEntry).not.toBe(open)
    await dom.click('[aria-label="Back to automations"]')
    expect(overview.hidden).toBe(false); expect(editor.hidden).toBe(true)
    await vi.waitFor(() => expect(document.activeElement).toBe(currentEntry))
    await showProgressEditor()
    expect(editor.querySelector('form[aria-label="Continuous progress setup"] textarea')).toBe(field)
    expect(field.value).toBe('Keep this original draft after returning')
    expect(dom.draft()).toBe('Keep my draft')
    expect(api.continuousProgress.list).toHaveBeenCalledTimes(2)
  })

  it('keeps an invalid fractional interval editable without creating an unknown operation', async () => {
    vi.spyOn(api.continuousProgress, 'list').mockResolvedValue({ loops: [] })
    const create = vi.spyOn(api.schedule, 'create')
    await dom.render(<ContinuousProgressControl session={composerSession()} />)
    await openNewAutomation()
    const interval = dom.container.querySelector<HTMLInputElement>('[aria-label="Repeat interval in minutes"]')!
    const message = dom.container.querySelector<HTMLTextAreaElement>('[aria-label="Arranged message"]')!
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(interval, '1.5')
      interval.dispatchEvent(new Event('input', { bubbles: true }))
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(message, 'Keep this message')
      message.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await act(async () => message.closest('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })))
    expect(create).not.toHaveBeenCalled()
    expect(message.value).toBe('Keep this message')
    expect(interval.disabled).toBe(false)
    expect(dom.container.textContent).toContain('whole number of minutes')
  })

  it('shows provider, split status, next check and actions', () => {
    const html = renderToStaticMarkup(<ContinuousProgressPanel loop={{ loopId: 'l', providerLabel: 'Codex', executionState: 'working', loopState: 'active', nextCheckAt: Date.now(), lastDecision: 'Skipped while busy' }} />)
    expect(html).toContain('Continuous progress · Codex')
    expect(html).toContain('<dt>Loop</dt><dd>active</dd>')
    expect(html).toContain('<dt>Agent execution</dt><dd>working</dd>')
    expect(html).toContain('Pause continuous progress')
    expect(html).toContain('Check now')
    expect(html).toContain('Stop loop')
    expect(html).toContain('Skipped while busy')
  })

  it.each(['active', 'paused', 'stopped'] as const)('keeps the exact saved configuration and target readable for %s', async status => {
    await mount(saved(status))
    const config = dom.container.querySelector<HTMLDetailsElement>('[data-progress-details="configuration"]')!
    expect(config).not.toBeNull()
    expect(config.querySelector('summary')!.textContent).toBe('Saved configuration')
    await act(async () => { config.open = true })
    expect(config.textContent).toContain('17 minutes')
    expect(config.querySelector('.continuous-progress-control__prompt')!.textContent).toBe(savedPrompt)
    expect([...config.querySelectorAll('dd')].map(el => el.textContent)).toEqual(['17 minutes', 'f-current', _hygiene_fixturePath("tracker/root"), _hygiene_fixturePath("tracker/feature-tracker.sh")])
    const details = dom.container.querySelector<HTMLDetailsElement>('[data-progress-details="target"]')!
    await act(async () => { details.open = true })
    expect([...details.querySelectorAll('dd')].map(el => el.textContent)).toEqual(['codex', 'Codex (codex)', 'local', 'agent-1', _hygiene_fixturePath("repo")])
    expect(dom.container.querySelector('.continuous-progress-panel__decision p')!.textContent).toBe('Original decision\nwith its full reason.')
    expect(dom.container.querySelector('[aria-label="Continuation settings"]')).not.toBeNull()
    if (status !== 'stopped') {
      expect(dom.container.querySelector<HTMLButtonElement>('form[aria-label="Continuous progress setup"] button[type="submit"]')!.disabled).toBe(false)
      expect(dom.container.querySelector<HTMLButtonElement>('form[aria-label="Continuous progress setup"] button[type="submit"]')!.textContent).toBe('Save changes')
    }
    expect(dom.container.querySelector('[aria-label="Check continuous progress now"]')?.hasAttribute('disabled') ?? true).toBe(status !== 'active')
    expect([...dom.container.querySelectorAll('.continuous-progress-panel__summary dt')].map(el => el.textContent)).toEqual(status === 'active'
      ? ['Loop', 'Agent execution', 'Next check', 'Last check'] : ['Loop', 'Agent execution', 'Last check'])
    expect(api.continuousProgress.list).toHaveBeenCalledExactlyOnceWith(target)
  })

  it('puts unconfirmed ahead of the last known active loop and makes no next-check promise', async () => {
    const loop = { ...saved(), lastOutcome: 'unknown' as const }
    vi.spyOn(api.continuousProgress, 'list').mockResolvedValue({ loops: [loop] })
    await dom.render(<ContinuousProgressControl session={composerSession()} />)
    await vi.waitFor(() => expect(dom.container.querySelector('[data-progress-details="configuration"]')).not.toBeNull())
    expect(dom.container.querySelector('[data-progress-details="interval"] > summary')!.textContent).toContain('Continuous progress Unconfirmed')
    expect(dom.container.querySelector('[role="status"]')!.textContent).toContain('Manual input follows terminal readiness.')
    expect([...dom.container.querySelectorAll('.continuous-progress-panel__summary dt')].map(el => el.textContent)).toEqual(['Last known loop status', 'Agent execution', 'Last check'])
    expect(dom.container.querySelector('.continuous-progress-panel__summary')!.textContent).toContain('active')
  })

  it('keeps native details toggles within Progress rather than reopening the shared mailbox', async () => {
    const ownerToggle = vi.fn()
    vi.spyOn(api.continuousProgress, 'list').mockResolvedValue({ loops: [saved()] })
    await dom.render(<div onToggle={ownerToggle}><ContinuousProgressControl session={composerSession()} /></div>)
    await vi.waitFor(() => expect(dom.container.querySelector('[data-progress-details="configuration"]')).not.toBeNull())
    const details = [...dom.container.querySelectorAll<HTMLDetailsElement>('[data-progress-details], [aria-label="Optional task source"]')]
    expect(details).toHaveLength(4)
    await act(async () => {
      for (const detail of details) {
        detail.open = true
        const toggle = new Event('toggle'); Object.defineProperty(toggle, 'newState', { value: 'open' })
        detail.dispatchEvent(toggle)
      }
    })
    expect(ownerToggle).not.toHaveBeenCalled()
    expect(api.continuousProgress.list).toHaveBeenCalledTimes(1)
  })

  it('calls the original target, loop and action once and retains the busy/error boundary', async () => {
    await mount(saved())
    let finish!: (loop: ContinuousProgressLoop) => void
    const action = vi.spyOn(api.continuousProgress, 'action').mockImplementationOnce(() => new Promise(resolve => { finish = loop => resolve(confirmed(loop)) }))
    const pause = dom.container.querySelector<HTMLButtonElement>('[aria-label="Pause continuous progress"]')!
    await act(async () => pause.click())
    await vi.waitFor(() => expect(action).toHaveBeenCalledExactlyOnceWith(target, 'original-loop', 'pause', saved(), expect.any(String)))
    expect([...dom.container.querySelectorAll<HTMLButtonElement>('.continuous-progress-panel__actions button')].map(el => el.disabled)).toEqual([true, true, true])
    await act(async () => pause.click())
    expect(action).toHaveBeenCalledTimes(1)
    const receipt = (loop: ContinuousProgressLoop, call: Parameters<typeof api.continuousProgress.action>): ContinuousProgressLoop => ({ ...loop, revision: (call[3].revision ?? 0) + 1,
      lastMutation: { operationId: call[4], action: call[2], expectedRevision: call[3].revision ?? 0, requestDigest: continuousProgressRequestDigest({ target: call[0], loopId: call[1], action: call[2], expectedLoop: call[3], operationId: call[4] }), phase: 'settled' } })
    const paused = receipt(saved('paused'), action.mock.calls[0]!)
    await act(async () => finish(paused))
    await vi.waitFor(() => expect(dom.container.querySelector<HTMLButtonElement>('[aria-label="Resume and check continuous progress"]')!.disabled).toBe(false))
    expect(dom.container.querySelector('[aria-label="Check continuous progress now"]')).toBeNull()
    expect(dom.container.querySelector('[aria-label="Resume and check continuous progress"]')!.textContent).toBe('Resume and check')
    let resumed!: ContinuousProgressLoop
    action.mockImplementationOnce(async (...call) => confirmed(resumed = receipt(saved(), call)))
    await dom.click('[aria-label="Resume and check continuous progress"]')
    await vi.waitFor(() => expect(action).toHaveBeenLastCalledWith(target, 'original-loop', 'resume', paused, expect.any(String)))
    await vi.waitFor(() => expect(dom.container.querySelector<HTMLButtonElement>('[aria-label="Check continuous progress now"]')!.disabled).toBe(false))
    action.mockRejectedValueOnce(new Error('Original action failure reason'))
    await dom.click('[aria-label="Check continuous progress now"]')
    await vi.waitFor(() => expect(action).toHaveBeenLastCalledWith(target, 'original-loop', 'check', resumed, expect.any(String)))
    expect(dom.container.querySelector('.continuous-progress-panel [role="status"]')!.textContent).toContain('Original action failure reason')
    expect(dom.container.querySelector('.continuous-progress-panel__summary')!.textContent).toContain('Last known loop status')
    const reads = vi.mocked(api.continuousProgress.list).mock.calls.length
    await act(async () => document.dispatchEvent(new Event('visibilitychange')))
    expect(api.continuousProgress.list).toHaveBeenCalledTimes(reads + 1)
    expect(dom.container.querySelector('.continuous-progress-panel [role="status"]')).not.toBeNull()
    expect(dom.container.querySelector('.continuous-progress-panel [role="status"]')!.textContent).toContain('Original action failure reason')
    // A missing original receipt stays unknown; explicitly return to the exact
    // known loop before an independent stop, retaining the original request.
    vi.mocked(api.continuousProgress.list).mockImplementation(async (_target, operationId) => ({ loops: operationId ? [] : [resumed] }))
    await act(async () => [...dom.container.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent === 'Return to original loop')!.click())
    await vi.waitFor(() => expect(Object.values(useLauncherState.getState().drafts).some(draft => draft.progressRequest)).toBe(false))
    expect(Object.values(useLauncherState.getState().drafts).flatMap(draft => draft.unconfirmedProgressRequests ?? [])).toHaveLength(1)
    action.mockImplementationOnce(async (...call) => confirmed(receipt(saved('stopped'), call)))
    await dom.click('[aria-label="Stop continuous progress"]')
    await vi.waitFor(() => expect(action).toHaveBeenCalledTimes(4))
    expect(action.mock.calls.map(call => call.slice(0, 3))).toEqual([[target, 'original-loop', 'pause'], [target, 'original-loop', 'resume'], [target, 'original-loop', 'check'], [target, 'original-loop', 'stop']])
    expect(dom.container.querySelector('form')).not.toBeNull()
  })

  it('shows a pending check and its skipped outcome without treating completion as delivery', async () => {
    await mount(saved())
    let finish!: (loop: ContinuousProgressLoop) => void
    const action = vi.spyOn(api.continuousProgress, 'action').mockImplementationOnce(() => new Promise(resolve => { finish = loop => resolve(confirmed(loop)) }))
    await dom.click('[aria-label="Check continuous progress now"]')
    await vi.waitFor(() => expect(action).toHaveBeenCalledOnce())
    expect(dom.container.querySelector('.continuous-progress-panel')!.getAttribute('aria-busy')).toBe('true')
    expect(dom.container.querySelector('.continuous-progress-panel [role="status"]')!.textContent).toBe('Checking this Agent…')
    const call = action.mock.calls[0]!
    await act(async () => finish({ ...saved(), lastOutcome: 'skipped', lastDecision: 'working', revision: 1,
      lastMutation: { operationId: call[4], action: 'check', expectedRevision: 0, requestDigest: continuousProgressRequestDigest({ target: call[0], loopId: call[1], action: call[2], expectedLoop: call[3], operationId: call[4] }), phase: 'settled' } }))
    expect(dom.container.querySelector('.continuous-progress-panel')!.getAttribute('aria-busy')).toBe('false')
    expect(dom.container.querySelector('.continuous-progress-panel [role="status"]')!.textContent).toBe('Check complete. No continuation prompt was sent.')
    expect(dom.container.querySelector('.continuous-progress-panel__decision')!.textContent).toContain('The Agent is still working.')
    expect(dom.container.querySelector('.continuous-progress-panel')!.textContent).not.toContain('Host accepted')
  })
})
