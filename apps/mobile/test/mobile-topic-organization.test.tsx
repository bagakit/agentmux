import { act } from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import { MobileApp } from '../src/MobileApp'
import type { AgentMuxHostedClient } from '@agentmux/core/hosted'
import { AgentMuxSpatialStateStore } from '@agentmux/core/spatial-state'
import { dirname, join } from 'node:path'
import { createBrowserPlatform } from '../src/platform/browser'
import { getDeviceWorkface } from '../src/recovery/device-workface'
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
  const platform = createBrowserPlatform()
  const component = (client: AgentMuxHostedClient) => <MobileApp restoreWorkface client={client} connection={{ state: 'connected', message: 'Private Topics owner' }} platform={platform} />
  const { element, render } = await mount(component(sdk.client))
  const topics = await waitForElement<HTMLElement>(element, '.mobile-topics-primary')
  await wait(() => expect(topics.querySelector(openTopic ? 'header h1' : 'header small')?.textContent).toBe(openTopic ? topic.title : category.title))
  const other = (await owner.owner.call('topic.category.ls', {})).categories.find(value => value.title === 'First category')!
  return { ...owner, topics, other, replaceClient: (client: AgentMuxHostedClient) => render(component(client)),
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
})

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
