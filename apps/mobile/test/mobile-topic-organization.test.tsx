import { act } from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import { MobileApp } from '../src/MobileApp'
import { AgentMuxRpcService, type AgentMuxClient } from '@agentmux/core'
import { connectHostedAgentMux, type AgentMuxHostedClient, type AgentMuxHostedRpcPort, type AgentMuxRuntimeOwnerIdentity } from '@agentmux/core/hosted'
import { AgentMuxHostedRuntimeService } from '../../../packages/core/src/hosted-runtime-service'
import { AGENTMUX_RUNTIME_OWNER_PROTOCOL_VERSION } from '../../../packages/core/src/runtime-owner-protocol'
import { encodeHostedValue } from '../../../packages/core/src/hosted-value'
import { organizationCategory, organizationDraftScopeKey, type MobileTopicOrganizationDraft } from '../src/recovery/topic-organization-drafts'
import { AgentMuxSpatialStateStore } from '@agentmux/core/spatial-state'
import { dirname, join } from 'node:path'
import { mintObjectId } from '@agentmux/core/object-id'
import { createBrowserPlatform } from '../src/platform/browser'
import { DEVICE_WORKFACE_KEY, DeviceWorkfaceStore, getDeviceWorkface } from '../src/recovery/device-workface'
import { click, deferred, fixture, mount, mounted, waitForElement } from './conversation-fixture'
import { createTopicsOwnerFixture } from './topics-owner-fixture'

vi.mock('electron', () => ({ nativeImage: {} }))
const owners: Awaited<ReturnType<typeof createTopicsOwnerFixture>>[] = []
const writeMethods = new Set(['topic.category.create', 'topic.category.rename', 'topic.create', 'topic.move'])
const wait = async (verify: () => void) => vi.waitFor(async () => { await act(async () => {}); verify() }, { timeout: 5000 })
const visible = (element: Element) => !element.closest('[hidden]') && !element.closest('details:not([open]) :not(summary):not(summary *)')
const form = (root: HTMLElement) => [...root.querySelectorAll<HTMLFormElement>('.mobile-topic-organization form')].find(visible)
const organization = (root: HTMLElement) => root.querySelector<HTMLDetailsElement>('.mobile-topic-organization')!
async function choose(root: ParentNode, label: string) {
  const button = [...root.querySelectorAll<HTMLButtonElement>('button')].find(item => visible(item) &&
    [item.textContent?.trim(), item.getAttribute('aria-label'), item.querySelector('strong')?.textContent].includes(label))
  expect(button, `visible button ${label}`).toBeDefined()
  await click(button!)
}
async function fill(field: HTMLInputElement, value: string) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field, value)
    field.dispatchEvent(new Event('input', { bubbles: true }))
  })
}
async function menu(root: HTMLElement) {
  const element = organization(root)
  if (!element.open) await click(element.querySelector('summary')!)
  expect(element.open).toBe(true)
  return element
}
async function privateOwner() {
  const owner = await createTopicsOwnerFixture(); owners.push(owner)
  return owner
}
async function app(openTopic: boolean, options?: {
  lost?: { method: string; reply: Promise<void> }
  owner?: Awaited<ReturnType<typeof createTopicsOwnerFixture>>
  rejectBefore?: { method: string; received: ReturnType<typeof vi.fn> }
  clipboard?: Pick<Clipboard, 'writeText'>
}) {
  const owner = options?.owner ?? await privateOwner()
  const { lost, rejectBefore } = options ?? {}
  const sdk = fixture()
  const { topic, category } = owner
  sdk.client.runtimeOwnerIdentity = owner.client.runtimeOwnerIdentity!
  sdk.client.forwardRpc = (async (method, input) => {
    if (method === 'goal.ls') return { goals: [], unavailable: [] }
    if (method === rejectBefore?.method) { rejectBefore.received(input); throw Error('Delivery to the owner was not confirmed') }
    const result = await owner.rpc(method, input)
    if (method === lost?.method) {
      await lost.reply
      throw Error('First response lost after owner commit')
    }
    return result
  }) as typeof owner.rpc
  await getDeviceWorkface().updatePresentation({ selectedSessionId: 'session-original', hostUrl: owner.scope.origin, panel: 'conversation' }, {
    primary: 'topics', showSession: false, showGoalWork: false, identity: null, profile: null,
    topics: { context: { categoryId: category.categoryId, topicId: openTopic ? topic.topicId : null, mode: 'discussion' }, sources: [] },
  })
  const platform = createBrowserPlatform(options?.clipboard ? { clipboard: options.clipboard } : {})
  const component = (client: AgentMuxHostedClient) => <MobileApp restoreWorkface client={client} connection={{ state: 'connected', message: 'Private Topics owner' }} platform={platform} />
  const { element, render } = await mount(component(sdk.client))
  const topics = await waitForElement<HTMLElement>(element, '.mobile-topics-primary')
  await wait(() => expect(topics.querySelector(openTopic ? 'header h1' : 'header small')?.textContent).toBe(openTopic ? topic.title : category.title))
  const other = (await owner.owner.call('topic.category.ls', {})).categories.find(value => value.title === 'First category')!
  const reopen = async (client = sdk.client) => {
    await render(null)
    await render(component(client))
    return waitForElement<HTMLElement>(element, '.mobile-topics-primary')
  }
  return { ...owner, topics, other, reopen, replaceClient: (client: AgentMuxHostedClient) => render(component(client)),
    writes: () => owner.call.mock.calls.filter(([method]) => writeMethods.has(method)) }
}
async function selectCategory(editor: HTMLFormElement, categoryId: string) {
  const destination = editor.querySelector('select')!
  await act(async () => { destination.value = categoryId; destination.dispatchEvent(new Event('change', { bubbles: true })) })
}
afterEach(async () => {
  for (const { root, element } of mounted.splice(0)) { await act(async () => root.unmount()); element.remove() }
  for (const owner of owners.splice(0)) await owner.dispose()
  localStorage.clear()
})

it('actual App distinguishes the retained Rename draft and moves only the newly requested original Topic', async () => {
  const f = await app(true), { topics } = f
  await choose(await menu(topics), '重命名分类')
  const draft = 'Retained original rename'
  await fill(form(topics)!.querySelector('input')!, draft)
  await choose(form(topics)!, '保留草稿并返回')
  await choose(await menu(topics), '移动 Topic')
  const choice = topics.querySelector('.mobile-topic-organization__choice')!
  expect(choice).not.toBeNull()
  expect(choice.textContent).toContain(`重命名分类 · ${f.category.title}`)
  expect(choice.textContent).toContain(`移动 Topic · ${f.topic.title}`)
  expect(form(topics)).toBeUndefined()
  await choose(choice, '继续原草稿')
  expect(form(topics)!.querySelector('input')?.value).toBe(draft)
  await choose(form(topics)!, '保留草稿并返回')
  await choose(await menu(topics), '移动 Topic')
  await choose(topics.querySelector('.mobile-topic-organization__choice')!, '放弃草稿并切换')
  const move = form(topics)!
  expect(move.querySelector('h2')?.textContent).toBe('移动 Topic')
  expect(move.querySelector('.mobile-topic-organization__target')?.textContent).toContain(f.topic.title)
  const destination = move.querySelector('select')!
  expect(destination.value).toBe('')
  expect(move.querySelector<HTMLButtonElement>('button[type=submit]')?.disabled).toBe(true)
  await selectCategory(move, f.other.categoryId)
  expect(move.querySelector<HTMLButtonElement>('button[type=submit]')?.disabled).toBe(false)
  expect(f.writes()).toEqual([])
  await choose(move, '确认保存')
  await wait(() => expect(form(topics)).toBeUndefined())
  expect(f.writes()).toEqual([['topic.move', { topicId: f.topic.topicId, categoryId: f.other.categoryId, expectedRevision: f.topic.spatialRevision }]])
  expect((await f.owner.call('topic.ls', { categoryId: f.other.categoryId })).topics.some(topic => topic.topicId === f.topic.topicId)).toBe(true)
  expect((await f.owner.call('topic.ls', { categoryId: f.category.categoryId })).topics.some(topic => topic.topicId === f.topic.topicId)).toBe(false)
  expect((await f.owner.call('topic.category.ls', {})).categories.find(category => category.categoryId === f.category.categoryId)?.title).toBe(f.category.title)
})

it('actual App displays and saves into the original category after resuming its creation draft from another category', async () => {
  const f = await app(false), { topics } = f
  await choose(await menu(topics), '新建 Topic')
  const original = form(topics)!, draft = 'Create only in the original category'
  await fill(original.querySelector('input')!, draft)
  await choose(original, '保留草稿并返回')
  await choose(topics, '返回所有分类')
  await wait(() => expect(topics.textContent).toContain(f.other.title))
  await choose(topics, f.other.title)
  await wait(() => expect(topics.querySelector('header small')?.textContent).toBe(f.other.title))
  await choose(await menu(topics), '继续管理草稿')
  const resumed = form(topics)!
  expect(resumed.querySelector('.mobile-topic-organization__target')?.textContent).toBe(`保存到分类${f.category.title}`)
  expect(resumed.querySelector('input')?.value).toBe(draft)
  expect(f.writes()).toEqual([])
  await choose(resumed, '确认保存')
  await wait(() => expect(form(topics)).toBeUndefined())
  expect(f.writes()).toEqual([['topic.create', { topicId: expect.any(String), categoryId: f.category.categoryId, title: draft }]])
  const topicId = f.writes()[0]![1].topicId
  expect((await f.owner.call('topic.ls', { categoryId: f.category.categoryId })).topics.find(item => item.topicId === topicId)?.title).toBe(draft)
  expect((await f.owner.call('topic.ls', { categoryId: f.other.categoryId })).topics.some(item => item.topicId === topicId)).toBe(false)
})

it('actual App reads the exact original operation after the owner has committed and the first receipt is lost', async () => {
  const reply = deferred<void>()
  const f = await app(false, { lost: { method: 'topic.create', reply: reply.promise } }), { topics } = f
  await choose(await menu(topics), '新建 Topic')
  const editor = form(topics)!, draft = 'Committed, receipt delayed'
  await fill(editor.querySelector('input')!, draft)
  await choose(editor, '确认保存')
  await wait(() => expect(f.writes()).toHaveLength(1))
  const captured = f.writes()[0]![1]
  await vi.waitFor(async () => {
    expect((await f.owner.call('topic.inspect', { topicId: captured.topicId })).topic?.title).toBe(draft)
  })
  await choose(editor, '保留草稿并返回')
  await choose(await menu(topics), '新建分类')
  const choice = topics.querySelector('.mobile-topic-organization__choice')!
  expect(choice).not.toBeNull()
  expect(choice.textContent).toContain('原操作正在保存')
  expect(choice.textContent).toContain('新请求新建分类')
  expect(choice.textContent).not.toContain('放弃草稿并切换')
  await act(async () => reply.resolve())
  await wait(() => expect(choice.textContent).toContain('先核对原操作'))
  await choose(choice, '查看原操作')
  const original = form(topics)!, input = original.querySelector('input')!
  expect(input.value).toBe(draft)
  expect(input.readOnly).toBe(true)
  expect(original.textContent).not.toContain('刷新目录并结束本次编辑')
  await choose(original, '检查操作结果')
  await wait(() => expect(original.textContent).toContain(`原目标已确认：${draft} · ${f.category.title}`))
  expect(original.querySelector('button[type=submit]')).toBeNull()
  expect(original.textContent).not.toContain('以检查结果为基准继续')
  expect(f.call.mock.calls.some(([method, input]) => method === 'topic.inspect' && input.topicId === captured.topicId)).toBe(true)
  await choose(original, '刷新目录并结束本次编辑')
  expect(f.writes()).toHaveLength(1)
  await choose(await menu(topics), '新建分类')
  expect(form(topics)?.querySelector('h2')?.textContent).toBe('新建分类')
})


it('actual App restores an original Move with choices and write bound to its source after connecting a different owner', async () => {
  const secondOwner = await privateOwner()
  const f = await app(true), { topics } = f
  const collision = (await secondOwner.owner.call('topic.category.create', { categoryId: f.other.categoryId, title: 'Different Mac category with the same ID' })).category
  await choose(await menu(topics), '移动 Topic')
  const editor = form(topics)!
  await selectCategory(editor, f.other.categoryId)
  await choose(editor, '保留草稿并返回')
  const next = fixture().client
  next.runtimeOwnerIdentity = () => ({ runtimeId: 'different-topics-runtime', ownerInstanceId: 'different-topics-owner', availability: 'connected' })
  next.forwardRpc = (async (method, input) => method === 'goal.ls' ? { goals: [], unavailable: [] } : secondOwner.rpc(method, input)) as typeof secondOwner.rpc
  await f.replaceClient(next)
  await wait(() => expect(secondOwner.call.mock.calls.some(([method]) => method === 'topic.category.ls')).toBe(true))
  await choose(await menu(topics), '继续管理草稿')
  const resumed = form(topics)!, destination = resumed.querySelector('select')!
  expect(resumed.querySelector('.mobile-topic-organization__target')?.textContent).toContain(f.topic.title)
  expect(destination.selectedOptions[0]?.textContent).toBe(f.other.title)
  expect([...destination.options].some(option => option.textContent === collision.title)).toBe(false)
  await choose(resumed, '确认保存')
  await wait(() => expect(form(topics)).toBeUndefined())
  expect(f.writes()).toEqual([['topic.move', { topicId: f.topic.topicId, categoryId: f.other.categoryId, expectedRevision: f.topic.spatialRevision }]])
  expect(secondOwner.call.mock.calls.filter(([method]) => writeMethods.has(method))).toEqual([])
  expect((await f.owner.call('topic.ls', { categoryId: f.other.categoryId })).topics.some(topic => topic.topicId === f.topic.topicId)).toBe(true)
  expect((await secondOwner.owner.call('topic.ls', { categoryId: collision.categoryId })).topics).toEqual([])
})

it.each([
  ['topic.move', '移动 Topic'],
  ['topic.category.rename', '重命名分类']
] as const)('actual App closes the already applied %s after reading the original owner, with no second submit', async (method, label) => {
  const reply = deferred<void>()
  const f = await app(true, { lost: { method, reply: reply.promise } }), { topics } = f
  await choose(await menu(topics), label)
  const editor = form(topics)!
  const rename = 'Original category renamed once'
  if (method === 'topic.move') await selectCategory(editor, f.other.categoryId)
  else await fill(editor.querySelector('input')!, rename)
  await choose(editor, '确认保存')
  await vi.waitFor(async () => {
    if (method === 'topic.move') expect((await f.owner.call('topic.inspect', { topicId: f.topic.topicId })).topic?.categorySpaceIds).toContain(f.other.spaceId)
    else expect((await f.owner.call('topic.category.ls', {})).categories.find(category => category.categoryId === f.category.categoryId)?.title).toBe(rename)
  })
  await act(async () => reply.resolve())
  await wait(() => expect(editor.textContent).toContain('操作未确认'))
  await choose(editor, '检查操作结果')
  await wait(() => expect(editor.textContent).toContain('原目标已确认'))
  expect(editor.textContent).not.toContain('以检查结果为基准继续')
  expect(editor.querySelector('button[type=submit]')).toBeNull()
  await choose(editor, '刷新目录并结束本次编辑')
  expect(f.writes().map(([name]) => name)).toEqual([method])
})


it('actual App refuses a new Move from a retained foreign workface and accepts an explicitly selected current Topic', async () => {
  const original = await privateOwner(), foreign = await privateOwner()
  const originalDestination = (await original.owner.call('topic.category.ls', {})).categories.find(value => value.title === 'First category')!
  const foreignDestination = (await foreign.owner.call('topic.category.create', { categoryId: originalDestination.categoryId, title: 'Different Mac target under the same ID' })).category
  const foreignTopic = (await foreign.owner.call('topic.create', { topicId: original.topic.topicId, categoryId: foreign.category.categoryId, title: 'Different Zone Topic under the same ID' })).topic
  for (const suffix of ['001', '002']) await original.owner.call('topic.category.create', { categoryId: '12345678-1234-1234-1234-123456789' + suffix, title: 'Original source category ' + suffix })
  const originalTopic = (await original.owner.call('topic.inspect', { topicId: original.topic.topicId })).topic!
  expect(originalTopic).toMatchObject({ topicId: foreignTopic.topicId, hostId: foreignTopic.hostId, spatialRevision: foreignTopic.spatialRevision })
  expect(originalTopic.zoneId).not.toBe(foreignTopic.zoneId)
  const f = await app(true, { owner: original }), { topics } = f
  const next = fixture().client
  next.runtimeOwnerIdentity = () => ({ runtimeId: 'different-topics-runtime', ownerInstanceId: 'different-topics-owner', availability: 'connected' })
  next.forwardRpc = (async (method, input) => method === 'goal.ls' ? { goals: [], unavailable: [] } : foreign.rpc(method, input)) as typeof foreign.rpc
  await f.replaceClient(next)
  await wait(() => expect(topics.querySelector(`[data-topic-category="${foreignDestination.categoryId}"] > button strong`)?.textContent).toBe(foreignDestination.title))
  expect(topics.querySelector('header h1')?.textContent).toBe(originalTopic.title)
  await choose(await menu(topics), '移动 Topic')
  expect(form(topics)).toBeUndefined()
  expect(organization(topics).querySelector('[role=status]')?.textContent).toContain('的连接来源未确认')
  expect(f.writes()).toEqual([])
  const writesOnForeign = () => foreign.call.mock.calls.filter(([method]) => writeMethods.has(method))
  expect(writesOnForeign()).toEqual([])
  await click(organization(topics).querySelector('summary')!)
  await choose(topics, '返回分类目录')
  const category = topics.querySelector(`[data-topic-category="${foreign.category.categoryId}"] > button`)
  if (!category || category.getAttribute('aria-expanded') !== 'true') await choose(topics, foreign.category.title)
  await wait(() => expect(topics.textContent).toContain(foreignTopic.title))
  await choose(topics, foreignTopic.title)
  await wait(() => expect(topics.querySelector('header h1')?.textContent).toBe(foreignTopic.title))
  await choose(await menu(topics), '移动 Topic')
  const fresh = form(topics)!
  expect(fresh.querySelector('.mobile-topic-organization__target')?.textContent).toContain(foreignTopic.title)
  await selectCategory(fresh, foreignDestination.categoryId)
  await choose(fresh, '确认保存')
  await wait(() => expect(form(topics)).toBeUndefined())
  expect(writesOnForeign()).toEqual([['topic.move', { topicId: foreignTopic.topicId, categoryId: foreignDestination.categoryId, expectedRevision: foreignTopic.spatialRevision }]])
  expect(f.writes()).toEqual([])
  expect((await original.owner.call('topic.inspect', { topicId: originalTopic.topicId })).topic?.categorySpaceIds).toEqual([original.category.spaceId])
  expect((await foreign.owner.call('topic.inspect', { topicId: foreignTopic.topicId })).topic?.categorySpaceIds).toEqual([foreignDestination.spaceId])
}, 15000)

it('actual App keeps an unapplied Move open when the owner still reports both the old and destination bindings', async () => {
  const owner = await privateOwner()
  const destination = (await owner.owner.call('topic.category.ls', {})).categories.find(value => value.title === 'First category')!
  const stateOwner = new AgentMuxSpatialStateStore(join(dirname(dirname(owner.source.path)), 'spatial.json'))
  const state = (await stateOwner.read())!
  const graph = structuredClone(state.graph)
  graph.bindings.push({ spaceId: destination.spaceId, zoneId: owner.topic.zoneId })
  await stateOwner.commit({ expectedRevision: state.revision, graph })
  const touched = vi.fn()
  const f = await app(true, { owner, rejectBefore: { method: 'topic.move', received: touched } }), { topics } = f
  const memberships = async () => new Set((await f.owner.call('topic.inspect', { topicId: f.topic.topicId })).topic!.categorySpaceIds)
  const old = new Set([f.category.spaceId, destination.spaceId])
  expect(await memberships()).toEqual(old)
  await choose(await menu(topics), '移动 Topic')
  const editor = form(topics)!
  await selectCategory(editor, destination.categoryId)
  await choose(editor, '确认保存')
  await wait(() => expect(editor.textContent).toContain('操作未确认'))
  await choose(editor, '检查操作结果')
  await wait(() => expect(editor.textContent).toContain('原目标尚未达成'))
  expect(editor.textContent).not.toContain('原目标已确认')
  expect(editor.textContent).not.toContain('刷新目录并结束本次编辑')
  expect(editor.querySelector<HTMLButtonElement>('button[type=submit]')?.disabled).toBe(true)
  expect(editor.textContent).toContain('以检查结果为基准继续')
  expect(touched).toHaveBeenCalledOnce()
  expect(f.writes()).toEqual([])
  expect(await memberships()).toEqual(old)
})

it('reload reads the original pending snapshot while the private Host write is in flight, with no second dispatch', async () => {
  const reply = deferred<void>()
  const f = await app(true, { lost: { method: 'topic.category.rename', reply: reply.promise } })
  const owner = getDeviceWorkface(), title = 'Keep the original submitted category title'
  await choose(await menu(f.topics), '重命名分类')
  await fill(form(f.topics)!.querySelector('input')!, title)
  const saved = () => new DeviceWorkfaceStore(() => localStorage).snapshot().record.topicOrganizationDrafts?.[0]
  await wait(() => expect(saved()?.title).toBe(title))
  const before = saved()!
  await choose(form(f.topics)!, '确认保存')
  await wait(() => expect(f.writes()).toHaveLength(1))
  await vi.waitFor(async () => {
    const { categories } = await f.owner.call('topic.category.ls', {})
    expect(categories.find(value => value.categoryId === f.category.categoryId)?.title).toBe(title)
  })
  const sent = saved()!
  expect(sent.pending?.attemptId).toBeTruthy()
  expect(sent).toMatchObject({ title, revision: f.category.revision, action: { category: { categoryId: f.category.categoryId, spaceId: f.category.spaceId } } })
  const competingPage = new DeviceWorkfaceStore(() => localStorage)
  const collision = await competingPage.editTopicOrganizationDraft(before, { ...before, title: 'A concurrent page cannot replace this request' }, owner.recordIdentity())
  expect(collision).toEqual({ applied: false, draft: sent })
  const topics = await f.reopen()
  await choose(await menu(topics), '继续管理草稿')
  const restored = form(topics)!
  expect(restored.querySelector('input')?.value).toBe(title)
  expect(restored.querySelector<HTMLButtonElement>('button[type=submit]')?.disabled).toBe(true)
  await choose(restored, '检查操作结果')
  await wait(() => expect(restored.textContent).toContain('原目标已确认'))
  expect(f.writes()).toHaveLength(1)
  await act(async () => reply.resolve())
  expect(saved()).toEqual(sent)
  await choose(restored, '刷新目录并结束本次编辑')
  await wait(() => expect(saved()).toBeUndefined())
  expect(f.writes()).toHaveLength(1)
}, 15000)

it('reopening a stored Move requires the original Zone even if another private Host returns the same IDs', async () => {
  const original = await privateOwner(), foreign = await privateOwner()
  const f = await app(true, { owner: original })
  const foreignCategory = (await foreign.owner.call('topic.category.create', { categoryId: f.other.categoryId, title: 'Another Host destination' })).category
  const foreignTopic = (await foreign.owner.call('topic.create', { topicId: f.topic.topicId, categoryId: foreign.category.categoryId, title: 'Another Host Topic' })).topic
  expect(foreignTopic.zoneId).not.toBe(f.topic.zoneId)
  await choose(await menu(f.topics), '移动 Topic')
  await selectCategory(form(f.topics)!, f.other.categoryId)
  const durable = () => new DeviceWorkfaceStore(() => localStorage).snapshot().record.topicOrganizationDrafts?.[0]
  await wait(() => expect(durable()?.destination?.spaceId).toBe(f.other.spaceId))
  const before = durable()
  const collision = fixture().client
  collision.runtimeOwnerIdentity = original.client.runtimeOwnerIdentity!
  collision.forwardRpc = (async (method, input) => method === 'goal.ls' ? { goals: [], unavailable: [] } : foreign.rpc(method, input)) as typeof foreign.rpc
  foreign.call.mockClear()
  const topics = await f.reopen(collision)
  await choose(await menu(topics), '继续管理草稿')
  const editor = form(topics)!
  expect(editor.querySelector('select')?.selectedOptions[0]?.textContent).toBe(f.other.title)
  await choose(editor, '确认保存')
  const foreignWrites = () => foreign.call.mock.calls.filter(([method]) => writeMethods.has(method))
  await wait(() => expect(editor.textContent?.includes('还没确认原 Mac 或原管理目标') || foreignWrites().length > 0).toBe(true))
  expect(foreignWrites(), 'A stored request cannot write to the other private Host').toEqual([])
  expect(editor.querySelector('select')?.disabled).toBe(false)
  expect(foreign.call.mock.calls.some(([method, params]) => method === 'topic.inspect' && params.topicId === f.topic.topicId)).toBe(true)
  expect(f.writes()).toEqual([])
  expect(durable()).toEqual(before)
  expect((await foreign.owner.call('topic.ls', { categoryId: foreignCategory.categoryId })).topics).toEqual([])
}, 15000)

function storedManagementDraft() {
  return new DeviceWorkfaceStore(() => localStorage).snapshot().record.topicOrganizationDrafts?.[0]
}

// The head is only an index. Reject the exact draft's base page before the
// device publishes its transition into or out of a pending request.
function failManagementTransition(original: MobileTopicOrganizationDraft) {
  const write = localStorage.setItem.bind(localStorage)
  const rejected = vi.fn((_draft: MobileTopicOrganizationDraft) => { throw new DOMException('Management page quota', 'QuotaExceededError') })
  const fault = vi.spyOn(localStorage, 'setItem').mockImplementation((key, bytes) => {
    if (key.startsWith(DEVICE_WORKFACE_KEY + '/')) {
      const next = JSON.parse(bytes)?.topicOrganizationDrafts?.find((draft: MobileTopicOrganizationDraft) =>
        draft.newId === original.newId && organizationDraftScopeKey(draft.scope) === organizationDraftScopeKey(original.scope))
      if (next && Boolean(next.pending) !== Boolean(original.pending)) rejected(next)
    }
    write(key, bytes)
  })
  return { rejected, restore: () => fault.mockRestore() }
}

it('device read failure retains the usable original form and reports the unconfirmed copy without replay', async () => {
  const f = await app(true)
  await choose(await menu(f.topics), '重命名分类')
  const name = 'Retain editable text around a device-read failure'
  await fill(form(f.topics)!.querySelector('input')!, name)
  await wait(() => expect(storedManagementDraft()?.title).toBe(name))
  const original = storedManagementDraft()
  const read = localStorage.getItem.bind(localStorage)
  const unavailable = vi.spyOn(localStorage, 'getItem').mockImplementation(key => {
    if (key === DEVICE_WORKFACE_KEY) throw new Error('Private device storage read error')
    return read(key)
  })
  try {
    const topics = await f.reopen()
    await choose(await menu(topics), '继续管理草稿')
    const restored = form(topics)!
    expect(restored.querySelector('input')?.value).toBe(name)
    await fill(restored.querySelector('input')!, name + ' + local edit')
    // The exact retained form is still editable and cannot silently overwrite its device row.
    await wait(() => expect(restored.textContent).toContain('设备还没确认保全'))
    expect(restored.querySelector('input')?.readOnly).toBe(false)
    expect(f.writes()).toEqual([])
    expect(unavailable).toHaveBeenCalledWith(DEVICE_WORKFACE_KEY)
    expect(restored.querySelector('input')?.value).toBe(name + ' + local edit')
  } finally { unavailable.mockRestore() }
  expect(storedManagementDraft()).toEqual(original)
}, 15000)


it.each(['success', 'failure'] as const)('keeps a delayed clipboard %s with the original management draft', async result => {
  const first = deferred<void>(), writeText = vi.fn(async (_text: string) => {}).mockImplementationOnce(() => first.promise)
  const f = await app(true, { clipboard: { writeText } })
  await choose(await menu(f.topics), '重命名分类')
  const editor = form(f.topics)!, field = editor.querySelector('input')!
  const device = vi.spyOn(getDeviceWorkface(), 'editTopicOrganizationDraft').mockRejectedValue(new Error('Device save unavailable'))
  try {
    await fill(field, 'Original A')
    await wait(() => expect(editor.textContent).toContain('重试设备保存'))
    await choose(editor, '复制管理内容')
    const a = JSON.parse(writeText.mock.calls[0]![0])
    expect(a).toMatchObject({ title: 'Original A', action: { kind: 'category-rename' } })
    await fill(field, 'Current B')
    await act(async () => { if (result === 'success') first.resolve(); else first.reject(new Error('Old clipboard failed')) })
    expect(editor.textContent).not.toContain('已复制本页管理内容。')
    expect(editor.textContent).not.toContain('复制未确认，本页的原管理内容保留。')
    const deviceCalls = device.mock.calls.length
    await choose(editor, '复制管理内容')
    expect(JSON.parse(writeText.mock.calls[1]![0])).toEqual({ ...a, title: 'Current B' })
    const action = editor.querySelector('.mobile-topic-copy-action')!
    expect(action.firstElementChild?.textContent).toBe('复制管理内容')
    expect(action.firstElementChild?.nextElementSibling?.querySelector('[role="status"]')?.textContent).toBe('已复制本页管理内容。')
    expect(action.querySelector('[data-notice-tone]')?.getAttribute('data-notice-tone')).toBe('success')
    expect(action.querySelector('details')).toBeNull()
    expect(editor.querySelector('.mobile-topics-issue')?.textContent).toContain('设备还没确认')
    expect(device).toHaveBeenCalledTimes(deviceCalls)
    await fill(field, 'Current C')
    expect(editor.textContent).not.toContain('已复制本页管理内容。')
    expect(f.writes()).toEqual([])
  } finally { device.mockRestore() }
})

it('shows a pending management copy receipt after the same draft is retained', async () => {
  const receipt = deferred<void>()
  const writeText = vi.fn(async (_text: string) => receipt.promise)
  const f = await app(true, { clipboard: { writeText } })
  await choose(await menu(f.topics), '重命名分类')
  const editor = form(f.topics)!, field = editor.querySelector('input')!
  vi.spyOn(getDeviceWorkface(), 'editTopicOrganizationDraft').mockRejectedValueOnce(new Error('Device save unavailable'))
  await fill(field, '同一分类草稿等待设备保全')
  await wait(() => expect(editor.textContent).toContain('重试设备保存'))
  await choose(editor, '复制管理内容')
  expect(JSON.parse(writeText.mock.calls[0]![0]).title).toBe(field.value)
  await choose(editor, '重试设备保存')
  await wait(() => expect(editor.querySelector('.mobile-topic-copy-action')).toBeNull())
  await act(async () => receipt.resolve())
  expect(editor.querySelector('.mobile-topic-copy-action [role="status"]')?.textContent).toBe('已复制本页管理内容。')
  expect(editor.querySelector('input')).toBe(field)
  expect(writeText).toHaveBeenCalledTimes(1)
  expect(f.writes()).toEqual([])
})

it('never dispatches an unretained management request and a later lost reply stays pending across another reload', async () => {
  const lost = deferred<void>(), clipboard = { writeText: vi.fn(async (_text: string) => {}) }
  const f = await app(true, { lost: { method: 'topic.category.rename', reply: lost.promise }, clipboard })
  const originalTitle = 'Rename only after the request is durable'
  await choose(await menu(f.topics), '重命名分类')
  const editor = form(f.topics)!
  await fill(editor.querySelector('input')!, originalTitle)
  await wait(() => expect(storedManagementDraft()?.title).toBe(originalTitle))
  const original = storedManagementDraft()!
  const unavailable = failManagementTransition(original)
  try {
    await choose(editor, '确认保存')
    await wait(() => expect(f.writes().length > 0 || editor.textContent?.includes('本次保存尚未发送')).toBe(true))
    expect(unavailable.rejected).toHaveBeenCalledWith(expect.objectContaining({
      title: originalTitle, pending: { attemptId: expect.any(String), ownerInstanceId: 'responsive-process' }
    }))
    expect(f.writes()).toEqual([])
    expect(storedManagementDraft()).toEqual(original)
    expect(getDeviceWorkface().snapshot().record.topicOrganizationDrafts?.[0]).toEqual(original)
    expect(editor.querySelector('input')?.readOnly).toBe(false)
    await choose(editor, '复制管理内容')
    expect(JSON.parse(clipboard.writeText.mock.calls[0]![0])).toMatchObject({ title: originalTitle, pending: null })
    expect((await f.owner.call('topic.category.ls', {})).categories.find(category => category.categoryId === f.category.categoryId)?.title).toBe(f.category.title)
  } finally { unavailable.restore() }
  const afterFailure = await f.reopen()
  await choose(await menu(afterFailure), '继续管理草稿')
  expect(form(afterFailure)?.querySelector('input')?.value).toBe(originalTitle)
  expect(form(afterFailure)?.querySelector('button[type=submit]')).toHaveProperty('disabled', false)
  expect(f.writes()).toEqual([])
  await choose(form(afterFailure)!, '确认保存')
  await wait(() => expect(f.writes()).toHaveLength(1))
  const sent = storedManagementDraft()
  expect(sent?.pending).toMatchObject({ attemptId: expect.any(String), ownerInstanceId: 'responsive-process' })
  await vi.waitFor(async () => expect((await f.owner.call('topic.category.ls', {})).categories.find(category => category.categoryId === f.category.categoryId)?.title).toBe(originalTitle))
  await act(async () => lost.resolve())
  const afterLoss = await f.reopen()
  await choose(await menu(afterLoss), '继续管理草稿')
  const restored = form(afterLoss)!
  expect(restored.querySelector('button[type=submit]')).toHaveProperty('disabled', true)
  const read = localStorage.getItem.bind(localStorage)
  const failedRead = vi.spyOn(localStorage, 'getItem').mockImplementation(key => {
    if (key === DEVICE_WORKFACE_KEY) throw Error('The retained-device record cannot currently be read')
    return read(key)
  })
  try {
    await choose(restored, '检查操作结果')
    await wait(() => expect(restored.textContent).toContain('原目标已确认'))
  } finally { failedRead.mockRestore() }
  expect(storedManagementDraft()).toEqual(sent)
  expect(f.writes()).toHaveLength(1)
}, 15000)

it('one MobileApp keeps the original A pending request while B resumes its own saved draft and starts a new action', async () => {
  const second = await privateOwner()
  const reply = deferred<void>()
  const f = await app(true, { lost: { method: 'topic.category.rename', reply: reply.promise } })
  const scopeB = { ...f.scope, runtimeId: 'independent-B-runtime' }
  const device = getDeviceWorkface(), rows = () => new DeviceWorkfaceStore(() => localStorage).snapshot().record.topicOrganizationDrafts ?? []
  const bTitle = 'Independent device draft B'
  const bDraft = { scope: scopeB, action: { kind: 'category-rename' as const, category: organizationCategory(second.category) },
    newId: mintObjectId(), title: bTitle, destination: null, revision: second.category.revision, spatialRevision: 0, pending: null }
  expect((await device.editTopicOrganizationDraft(null, bDraft, device.recordIdentity())).applied).toBe(true)
  await choose(await menu(f.topics), '重命名分类')
  const first = form(f.topics)!
  const aTitle = 'Original pending A'
  await fill(first.querySelector('input')!, aTitle)
  await choose(first, '确认保存')
  await wait(() => expect(f.writes()).toHaveLength(1))
  await choose(first, '保留草稿并返回')
  const frozen = rows().find(draft => draft.scope.runtimeId === f.scope.runtimeId)
  expect(frozen?.pending?.attemptId).toBeTruthy()

  const clientB = fixture().client
  clientB.runtimeOwnerIdentity = () => ({ ...second.client.runtimeOwnerIdentity!()!, runtimeId: scopeB.runtimeId, ownerInstanceId: 'B-owner' })
  clientB.forwardRpc = (async (method, input) => method === 'goal.ls' ? { goals: [], unavailable: [] } : second.rpc(method, input)) as typeof second.rpc
  await f.replaceClient(clientB)
  await wait(() => expect(second.call.mock.calls.some(([method]) => method === 'topic.category.ls')).toBe(true))
  await choose(await menu(f.topics), '继续管理草稿')
  const resumed = form(f.topics)!
  expect(resumed.querySelector('input')?.value).toBe(bTitle)
  await act(async () => reply.resolve())
  expect(form(f.topics)?.querySelector('input')?.value).toBe(bTitle)
  expect(rows().find(draft => draft.scope.runtimeId === f.scope.runtimeId)).toEqual(frozen)
  await choose(resumed, '保留草稿并返回')
  await choose(await menu(f.topics), '新建分类')
  await choose(f.topics.querySelector('.mobile-topic-organization__choice')!, '放弃草稿并切换')
  const newB = form(f.topics)!
  await fill(newB.querySelector('input')!, 'Only B receives this new category')
  await choose(newB, '确认保存')
  await wait(() => expect(form(f.topics)).toBeUndefined())
  expect(second.call.mock.calls.filter(([method]) => writeMethods.has(method)).map(([method]) => method)).toEqual(['topic.category.create'])
  expect(f.writes().map(([method]) => method)).toEqual(['topic.category.rename'])
  expect(rows().find(draft => draft.scope.runtimeId === f.scope.runtimeId)).toEqual(frozen)
  await choose(await menu(f.topics), '继续管理草稿')
  const original = form(f.topics)!
  expect(original.querySelector('input')?.value).toBe(aTitle)
  await choose(original, '检查操作结果')
  await wait(() => expect(original.textContent).toContain('原目标已确认'))
  expect(f.writes()).toHaveLength(1)
  const coldB = await f.reopen(clientB)
  await choose(await menu(coldB), '继续管理草稿')
  expect(form(coldB)?.querySelector('input')?.value).toBe(aTitle)
  await choose(form(coldB)!, '检查操作结果')
  await wait(() => expect(form(coldB)?.textContent).toContain('还没确认原 Mac 或原管理目标'))
  expect(rows().find(draft => draft.scope.runtimeId === f.scope.runtimeId)).toEqual(frozen)
  expect(f.writes()).toHaveLength(1)
}, 15000)

it('actual management dispatch keeps its old owner fence while the hosted client connects to the next owner', async () => {
  const f = await app(true), principal = { kind: 'device' as const, id: 'management-original-device' }
  const originalOwner: AgentMuxRuntimeOwnerIdentity = { runtimeId: f.scope.runtimeId, ownerInstanceId: 'management-original-owner',
    protocolVersion: AGENTMUX_RUNTIME_OWNER_PROTOCOL_VERSION, processId: 123, ctxmux: null, availability: 'connected' }
  let serverOwner = originalOwner, waitOnIdentity = false
  const reachedIdentity = deferred<void>(), releaseIdentity = deferred<void>()
  const runtime = new AgentMuxHostedRuntimeService({ onEvent: () => () => {} } as AgentMuxClient, null, () => serverOwner)
  const service = new AgentMuxRpcService({ topics: f.owner, hostedRuntime: async () => runtime, coreClients: () => [] })
  const wire = { call: async (method: string, input: unknown, context: object) => {
    if (method === 'runtime.owner.identity' && waitOnIdentity) {
      waitOnIdentity = false
      reachedIdentity.resolve()
      await releaseIdentity.promise
    }
    if (method === 'runtime.invoke') return { value: encodeHostedValue(undefined) }
    if (method === 'runtime.release-consumer') return { released: true }
    return service.call(method as 'runtime.owner.identity', input as {}, { ...context, principal })
  } } as AgentMuxHostedRpcPort
  const commands = vi.fn(async (method: 'topic.category.rename' | 'topic.category.ls', input: any, context: any) =>
    service.call(method, input, { ...context, principal }))
  const writes = () => commands.mock.calls.filter(([method]) => method === 'topic.category.rename')
  const hosted = await connectHostedAgentMux({ rpc: wire, connectOnDemand: true, forwardRpc: commands as any })
  const proxy = fixture().client
  proxy.runtimeOwnerIdentity = hosted.runtimeOwnerIdentity
  let refreshed: Promise<unknown> | undefined
  proxy.forwardRpc = (async (method, input, context, fence) => {
    if (method === 'goal.ls') return { goals: [], unavailable: [] }
    if (method === 'topic.category.rename') {
      waitOnIdentity = true
      // Deliver after refresh so a missing explicit fence cannot be masked
      // by the hosted client's cached original owner.
      refreshed = hosted.connectRuntime()
      await refreshed
      return hosted.forwardRpc!(method, input, context, fence)
    }
    if (method === 'topic.category.ls') return hosted.forwardRpc!(method, input, context, fence)
    return f.rpc(method, input)
  }) as typeof f.rpc
  try {
    await hosted.readRuntimeOwnerIdentity()
    await f.replaceClient(proxy)
    const actions = await menu(f.topics)
    await wait(() => expect([...actions.querySelectorAll('button')].some(button => button.textContent === '重命名分类')).toBe(true))
    await choose(actions, '重命名分类')
    const editor = form(f.topics)!
    await fill(editor.querySelector('input')!, 'Must stay on the original command owner')
    await choose(editor, '确认保存')
    await reachedIdentity.promise
    const frozen = storedManagementDraft()
    expect(frozen?.pending).toEqual({ attemptId: expect.any(String), ownerInstanceId: originalOwner.ownerInstanceId })
    expect(writes()).toHaveLength(0)
    serverOwner = { ...originalOwner, ownerInstanceId: 'management-next-owner', processId: 456 }
    await act(async () => { releaseIdentity.resolve(); await refreshed })
    expect(hosted.runtimeOwnerIdentity()?.ownerInstanceId).toBe(serverOwner.ownerInstanceId)
    await wait(() => expect(writes()).toHaveLength(1))
    expect(writes()[0]?.[2].runtimeFence).toEqual({ runtimeId: f.scope.runtimeId, ownerInstanceId: originalOwner.ownerInstanceId })
    const dispatched = commands.mock.calls.findIndex(([method]) => method === 'topic.category.rename')
    const [result] = await Promise.allSettled([commands.mock.results[dispatched]!.value])
    expect(result).toMatchObject({ status: 'rejected', reason: { code: 'RUNTIME_OWNER_CHANGED' } })
    expect(storedManagementDraft()).toEqual(frozen)
    expect((await f.owner.call('topic.category.ls', {})).categories.find(category => category.categoryId === f.category.categoryId)?.title).toBe(f.category.title)
    await choose(editor, '检查操作结果')
    await wait(() => expect(editor.textContent).toContain('原目标尚未达成'))
    expect(commands.mock.lastCall?.[2].runtimeFence).toEqual({ runtimeId: f.scope.runtimeId, ownerInstanceId: serverOwner.ownerInstanceId })
    const failedAdoption = failManagementTransition(frozen!)
    try {
      await choose(editor, '以检查结果为基准继续')
      await wait(() => expect(editor.textContent).toContain('设备还没确认采用检查结果'))
      expect(failedAdoption.rejected).toHaveBeenCalledWith(expect.objectContaining({ title: frozen?.title, pending: null }))
      expect(storedManagementDraft()).toEqual(frozen)
      expect(writes()).toHaveLength(1)
      expect(editor.querySelector<HTMLButtonElement>('button[type=submit]')?.disabled).toBe(true)
    } finally { failedAdoption.restore() }

    await choose(editor, '以检查结果为基准继续')
    await wait(() => expect(storedManagementDraft()).toEqual({ ...frozen, pending: null }))
    const restored = await f.reopen(proxy)
    await choose(await menu(restored), '继续管理草稿')
    const draft = form(restored)!
    expect(draft.querySelector('input')?.value).toBe(frozen?.title)
    expect(draft.querySelector('input')?.readOnly).toBe(false)
    expect(draft.querySelector<HTMLButtonElement>('button[type=submit]')?.disabled).toBe(false)
    expect(writes()).toHaveLength(1)
  } finally {
    releaseIdentity.resolve()
    await hosted.dispose()
    await runtime.dispose()
  }
}, 15000)
