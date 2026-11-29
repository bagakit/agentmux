import { ClientUiProvider } from '@agentmux/client-ui/platform'
import { createBrowserPlatform } from '../src/platform/browser'
import { KnowledgeTestSurface } from './topics-navigation-fixture'
import './mobile-lan-crypto.setup'
import { deferred } from './conversation-fixture'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest'
import { copyFile, mkdir, mkdtemp, readFile, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { AgentMuxRpcService, type AgentMuxClient, type ExecutionHost } from '@agentmux/core'
import { AgentMuxSpatialStateStore } from '@agentmux/core/spatial-state'
import { connectHostedAgentMux, type AgentMuxHostedClient, type AgentMuxHostedRpcPort, type AgentMuxRuntimeOwnerIdentity } from '@agentmux/core/hosted'
import { AGENTMUX_RUNTIME_OWNER_PROTOCOL_VERSION } from '../../../packages/core/src/runtime-owner-protocol'
import { AgentMuxHostedRuntimeService } from '../../../packages/core/src/hosted-runtime-service'
import { encodeHostedValue } from '../../../packages/core/src/hosted-value'
import type { TopicKnowledge, TopicKnowledgeResource, TopicKnowledgeWrite } from '@agentmux/core/control'
import { ScratchTopics } from '../../desktop/src/main/scratch-topics'
import { TopicKnowledgeOwner } from '@agentmux/host/topic-knowledge'
import { TopicSpatialOwner } from '@agentmux/host/topic-spatial-owner'
import { WorkspaceFiles } from '../../desktop/src/main/workspace-files'
import { SCRATCH_WORKSPACE_ID } from '../../host/src/mote-model'
import { MobileTopicKnowledge, MobileTopicKnowledgeEditor } from '../src/topics/MobileTopicKnowledge'
import { getDeviceWorkface, emptyDeviceWorkface, DEVICE_WORKFACE_KEY, DeviceWorkfaceStore } from '../src/recovery/device-workface'
import { freezeMobileKnowledgeInput, mobileKnowledgeDraftKey, type MobileKnowledgeDraft } from '../src/recovery/knowledge-drafts'
import type { MobileKnowledgeReference } from '../src/recovery/presentation-route'

vi.mock('electron', () => ({ nativeImage: { createFromBuffer: () => { throw new Error('Avatar decoding is not consumed by this content-only owner proof.') } } }))
;(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true
const scope = { origin: 'http://192.168.0.10:8443', runtimeId: 'original-knowledge-runtime', deviceHostId: 'original-device-host' }
const topicId = 'view:mobile-knowledge-owner', firstId = '11111111-1111-4111-8111-111111111111', entryId = '22222222-2222-4222-8222-222222222222'
let directory: string, topicDirectory: string, files: WorkspaceFiles, owner: TopicKnowledgeOwner, service: AgentMuxRpcService, entry: TopicKnowledge, expectedResource: TopicKnowledgeResource
let fault = false
const mounts: { root: Root; element: HTMLDivElement }[] = []
beforeAll(async () => {
  directory = await realpath(await mkdtemp(join(tmpdir(), 'amx-mobile-knowledge-')))
  const path = join(directory, 'scratch'); await mkdir(path)
  const workspace = { id: SCRATCH_WORKSPACE_ID, name: 'Private Topics', hostId: 'local', path, kind: 'folder' as const }
  const scratch = new ScratchTopics(), state = new AgentMuxSpatialStateStore(join(directory, 'spatial.json'))
  files = new WorkspaceFiles(() => ({ kind: 'local' } as ExecutionHost), { localWriteFault: () => { if (fault) { fault = false; return 'receipt' } return undefined } })
  owner = new TopicKnowledgeOwner(scratch, files, () => workspace)
  owner.setSpatialPort(new TopicSpatialOwner({ state, workspace: () => workspace, topics: () => owner.listTopicSnapshots(),
    categories: () => owner.listCategories(), ensureDefaultCategory: () => owner.ensureDefaultCategoryContent() }))
  service = new AgentMuxRpcService({ topics: owner, coreClients: () => [], snapshot: async () => ({ workspaces: [{
    workspaceId: workspace.id, hostId: workspace.hostId, name: workspace.name, path: workspace.path, kind: 'folder', projectId: null, repoPath: null, branch: null
  }] }) })
  topicDirectory = (await owner.call('topic.create', { topicId, title: '原真实 Knowledge Topic' })).topic.directoryPath
  await owner.call('topic.knowledge.write', { topicId, entryId: firstId, title: '首条无关知识', content: '不能按第一条代替原对象',
    form: 'derived', certainty: 'fact', sources: [], expectedRevision: null })
}, 30000)
beforeEach(async () => {
  fault = false; localStorage.clear()
  await getDeviceWorkface().replaceBackup({ ...emptyDeviceWorkface(), hostUrl: scope.origin, host: { origin: scope.origin, hostId: scope.deviceHostId } })
  expectedResource = (await owner.call('topic.knowledge.ls', { topicId, includeEntryResources: true })).entryResources![0]!.resource
  const current = await owner.call('topic.knowledge.read', { topicId, entryId })
  entry = (await owner.call('topic.knowledge.write', { topicId, entryId, title: '准确第二知识', content: '原基线完整正文',
    form: 'reference', certainty: 'fact', sources: [{ kind: 'topic', topicId, chatId: 'original-chat', threadId: 'original-thread' }],
    expectedRevision: current.entry?.revision ?? null })).entry
})
afterEach(async () => {
  for (const view of mounts.splice(0)) { await act(async () => view.root.unmount()); view.element.remove() }
  vi.restoreAllMocks()
})
afterAll(async () => { await files?.dispose(); if (directory) await rm(directory, { recursive: true, force: true }) })
async function waitFor(check: () => void) { await vi.waitFor(async () => { await act(async () => {}); check() }, { timeout: 10000 }) }
async function mount(options: { draftKey?: string; restored?: boolean; scopeSurface?: MobileKnowledgeReference; offline?: boolean; client?: AgentMuxHostedClient } = {}) {
  const forwardRpc = vi.fn((method: any, input: any, _context?: unknown, _fence?: unknown) => service.call(method, input, { principal: { kind: 'device', id: 'controlled-original-device' } }))
  let identity = { runtimeId: scope.runtimeId, ownerInstanceId: 'original-process', availability: 'connected' }
  const client = options.client ?? { forwardRpc, runtimeOwnerIdentity: () => identity } as unknown as AgentMuxHostedClient
  const onSaved = vi.fn(), onReferenceChange = vi.fn(), onDraftKeyChange = vi.fn()
  const writeText = vi.fn(async (_text: string) => {}), platform = createBrowserPlatform({ clipboard: { writeText } })
  const element = document.createElement('div'); document.body.append(element)
  const root = createRoot(element); mounts.push({ root, element })
  const target = options.restored ? { topicId, entryId, ...(options.draftKey ? { draftKey: options.draftKey } : {}) } : { topicId, entryId, entry, scope, expectedResource }
  const render = async (connected = !options.offline, visible = true, reference = options.scopeSurface) => {
    await act(async () => root.render(<ClientUiProvider platform={platform}>{options.scopeSurface ? <KnowledgeTestSurface rpc={forwardRpc as any} client={connected ? client : null} connected={connected}
      scopeTopicId={topicId} title="原真实Topic" visible={visible} {...(reference ? { initialPosition: reference } : {})} onProjection={route => onReferenceChange(route.knowledge)} openSource={vi.fn()} />
      : <MobileTopicKnowledgeEditor rpc={forwardRpc as any} client={connected ? client : null} connected={connected} target={target} onSaved={onSaved} onClose={vi.fn()} onDraftKeyChange={onDraftKeyChange} />}</ClientUiProvider>))
  }
  await render()
  const click = async (text: string) => {
    const button = [...element.querySelectorAll<HTMLButtonElement>('button')].find(value => value.textContent === text && !value.closest('[hidden]'))
    expect(button, text).toBeDefined(); await act(async () => button!.click())
  }
  const edit = async (text: string) => {
    const input = element.querySelector<HTMLTextAreaElement>('[aria-label="知识正文"]')!
    expect(input).not.toBeNull()
    await act(async () => { Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(input, text); input.dispatchEvent(new Event('input', { bubbles: true })) })
  }
  const save = async () => { await act(async () => element.querySelector('section[aria-label="知识编辑"] form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))) }
  return { element, root, render, click, edit, save, forwardRpc, onSaved, onReferenceChange, onDraftKeyChange, writeText,
    rebind(kind: 'runtime' | 'instance' | 'both') { identity = { ...identity, runtimeId: kind === 'instance' ? scope.runtimeId : 'different-runtime', ownerInstanceId: kind === 'runtime' ? 'original-process' : 'different-process' } } }
}
async function unmount(view: Awaited<ReturnType<typeof mount>>) {
  await act(async () => view.root.unmount()); view.element.remove(); mounts.splice(mounts.findIndex(value => value.root === view.root), 1)
}
function text(view: Awaited<ReturnType<typeof mount>>) { return view.element.querySelector<HTMLTextAreaElement>('[aria-label="知识正文"]')!.value }
const writes = (view: Awaited<ReturnType<typeof mount>>) => view.forwardRpc.mock.calls.filter(([method]) => method === 'topic.knowledge.write')
const stored = () => getDeviceWorkface().snapshot().record.knowledgeDrafts!.find(value =>
  value.topicId === topicId && value.entryId === entryId && value.expectedResource?.zonePath === expectedResource.zonePath)!
async function gate(view: Awaited<ReturnType<typeof mount>>) {
  const normal = view.forwardRpc.getMockImplementation()!
  let release!: () => void
  view.forwardRpc.mockImplementationOnce(async (method, input) => { const result = await normal(method, input); return await new Promise(resolve => { release = () => resolve(result) }) })
  await view.save(); await waitFor(() => expect(release).toBeTypeOf('function'))
  return async () => { await act(async () => release()) }
}

it('explicit New retains the empty original ID and null revision across unmount; only a later filled Save creates that exact Host entry', async () => {
  const first = await mount({ scopeSurface: { topicId, entryId: null, view: 'list' } })
  await waitFor(() => expect(first.element.textContent).toContain('准确第二知识'))
  await first.click('新建知识')
  let reference!: MobileKnowledgeReference
  await waitFor(() => {
    reference = first.onReferenceChange.mock.calls.map(([value]) => value).find(value => value.view === 'edit' && value.draftKey)!
    expect(reference?.draftKey).toBeTypeOf('string')
    const committed = new DeviceWorkfaceStore(() => localStorage).snapshot().record.knowledgeDrafts?.find(value => value.entryId === reference.entryId)
    expect(committed).toMatchObject({ topicId, entryId: reference.entryId, scope, title: '', content: '', expectedRevision: null, attempts: [], blockedAttemptId: null })
  })
  expect(reference.entryId).not.toBe(entryId); expect(reference.entryId).not.toBe(firstId)
  expect(reference.draftKey).toBe(mobileKnowledgeDraftKey(topicId, reference.entryId!, scope, expectedResource))
  expect(writes(first)).toHaveLength(0)
  expect((await owner.call('topic.knowledge.read', { topicId, entryId: reference.entryId! })).entry).toBeNull()
  await unmount(first)

  const restored = await mount({ scopeSurface: reference })
  expect(text(restored)).toBe('')
  expect(restored.element.querySelector<HTMLInputElement>('[aria-label="知识标题"]')!.value).toBe('')
  expect(writes(restored)).toHaveLength(0)
  await act(async () => {
    const title = restored.element.querySelector<HTMLInputElement>('[aria-label="知识标题"]')!
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(title, '后来明确填写的知识')
    title.dispatchEvent(new Event('input', { bubbles: true }))
  })
  await restored.edit('空意图重开之后明确填写的完整正文'); await restored.save()
  await waitFor(() => expect(restored.element.querySelector('.mobile-topic-reading')?.textContent).toContain('空意图重开之后明确填写的完整正文'))
  expect(writes(restored)).toHaveLength(1)
  expect(writes(restored)[0]![1]).toMatchObject({ topicId, entryId: reference.entryId, title: '后来明确填写的知识',
    content: '空意图重开之后明确填写的完整正文', expectedRevision: null })
  expect(writes(restored)[0]![1]).not.toHaveProperty('attemptId')
  expect(JSON.parse(await readFile(join(topicDirectory, 'knowledge', reference.entryId + '.json'), 'utf8')).content).toBe('空意图重开之后明确填写的完整正文')
  const committed = new DeviceWorkfaceStore(() => localStorage).snapshot().record.knowledgeDrafts!.find(value => value.entryId === reference.entryId)!
  expect(committed).toMatchObject({ entryId: reference.entryId, content: '空意图重开之后明确填写的完整正文', attempts: [], blockedAttemptId: null })
  expect(committed.expectedRevision).not.toBeNull()
  expect((await owner.call('topic.knowledge.read', { topicId, entryId })).entry?.content).toBe('原基线完整正文')
})

it('real Topic/WorkspaceFiles → public codec → mounted editor freezes the second entry input and keeps later text after its actual committed response', async () => {
  const view = await mount(), originalRevision = entry.revision
  const editScope = async (value: string) => act(async () => {
    const field = view.element.querySelector<HTMLInputElement>('[aria-label="知识适用范围"]')!
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field, value)
    field.dispatchEvent(new Event('input', { bubbles: true }))
  })
  await editScope('原知识的明确适用范围')
  await view.edit('明确这次保存的完整正文')
  const release = await gate(view), input = writes(view)[0]![1] as TopicKnowledgeWrite
  expect(input).toEqual({ topicId, entryId, title: entry.title, content: '明确这次保存的完整正文', form: entry.form, certainty: entry.certainty,
    sources: entry.sources, scope: '原知识的明确适用范围', expectedRevision: originalRevision, expectedResource })
  expect(Object.isFrozen(input)).toBe(true); expect(Object.isFrozen(input.sources[0])).toBe(true); expect(input).not.toHaveProperty('operationId')
  expect(JSON.parse(await readFile(join(topicDirectory, 'knowledge', entryId + '.json'), 'utf8')).content).toBe(input.content)
  expect(stored().attempts[0]?.input).toEqual(input)
  await view.edit('原请求之后继续写的后来正文'); await editScope('后来未发送的适用范围'); await release()
  await waitFor(() => expect(view.onSaved).toHaveBeenCalledWith(expect.objectContaining({ entryId, content: input.content }), true))
  expect(text(view)).toBe('原请求之后继续写的后来正文')
  expect(view.element.querySelector<HTMLInputElement>('[aria-label="知识适用范围"]')!.value).toBe('后来未发送的适用范围')
  expect(stored().scope).toEqual(scope)
  expect((await owner.call('topic.knowledge.read', { topicId, entryId })).entry?.scope).toBe('原知识的明确适用范围')
  expect(new DeviceWorkfaceStore(() => localStorage).snapshot().record.knowledgeDrafts?.[0]).toMatchObject({ content: '原请求之后继续写的后来正文', attempts: [], blockedAttemptId: null })
  expect((await owner.call('topic.knowledge.read', { topicId, entryId: firstId })).entry?.content).toBe('不能按第一条代替原对象')
})

it('original post-write receipt unknown and later draft survive cold mounted restore; inspect does not ACK, explicit adoption retains the old input', async () => {
  const first = await mount(); await first.edit('已实际写入但回执未知的原文'); fault = true
  await first.save(); await waitFor(() => expect(first.element.textContent).toContain('保存未确认'))
  const input = writes(first)[0]![1], originalRevision = input.expectedRevision
  expect(JSON.parse(await readFile(join(topicDirectory, 'knowledge', entryId + '.json'), 'utf8')).content).toBe(input.content)
  await first.edit('后来未发送的完整草稿'); await waitFor(() => expect(stored().content).toBe('后来未发送的完整草稿'))
  const key = mobileKnowledgeDraftKey(topicId, entryId, scope, expectedResource); await unmount(first)
  const restored = await mount({ restored: true, draftKey: key })
  expect(text(restored)).toBe('后来未发送的完整草稿'); expect(stored().attempts[0]?.input).toEqual(input)
  await restored.click('检查保存结果'); await waitFor(() => expect(restored.element.textContent).toContain('已读到 Mac 上的当前版本'))
  expect(writes(restored)).toHaveLength(0); expect(stored().blockedAttemptId).not.toBeNull(); expect(stored().expectedRevision).toBe(originalRevision)
  await restored.click('以检查结果为基准继续编辑'); await waitFor(() => expect(stored().blockedAttemptId).toBeNull())
  expect(stored().attempts[0]?.input).toEqual(input); expect(text(restored)).toBe('后来未发送的完整草稿')
  await restored.save(); await waitFor(() => expect(restored.onSaved).toHaveBeenCalled())
  expect(writes(restored)).toHaveLength(1); expect(writes(restored)[0]![1].expectedRevision).not.toBe(originalRevision)
  expect(stored().attempts.map(value => value.input)).toEqual([input])
  expect((await owner.call('topic.knowledge.read', { topicId, entryId })).entry?.content).toBe('后来未发送的完整草稿')
}, 20000)

it.each(['runtime', 'instance', 'both'] as const)('same client %s rebind cannot settle the original exact attempt or publish its late response', async kind => {
  const view = await mount(); await view.edit('原A请求正文'); const release = await gate(view)
  const before = localStorage.getItem(DEVICE_WORKFACE_KEY), input = writes(view)[0]![1]
  view.rebind(kind); await release()
  expect(localStorage.getItem(DEVICE_WORKFACE_KEY)).toBe(before); expect(view.onSaved).not.toHaveBeenCalled()
  expect(stored().attempts[0]?.input).toEqual(input); expect(stored().blockedAttemptId).not.toBeNull()
  expect(view.element.textContent).toContain('保存未确认'); expect(writes(view)).toHaveLength(1)
})

it.each([false, true])('late original receipt cannot change replacement B with the same Topic/entry (unmounted=%s)', async leave => {
  const view = await mount(); await view.edit('A明确请求正文'); const release = await gate(view)
  const previous = getDeviceWorkface().snapshot().record
  await getDeviceWorkface().replaceBackup({ ...previous, knowledgeDrafts: previous.knowledgeDrafts!.map(value => ({ ...value, content: 'B保留正文' })) })
  const before = localStorage.getItem(DEVICE_WORKFACE_KEY)
  if (leave) await unmount(view)
  await release()
  expect(localStorage.getItem(DEVICE_WORKFACE_KEY)).toBe(before); expect(stored().content).toBe('B保留正文'); expect(view.onSaved).not.toHaveBeenCalled()
})

it('same-key conflict has explicit device recovery preserving both original unknown inputs without a blind writer call', async () => {
  const view = await mount(); await view.edit('本页原请求正文'); fault = true; await view.save()
  await waitFor(() => expect(view.element.textContent).toContain('保存未确认'))
  const old = stored(), peerInput = freezeMobileKnowledgeInput({ ...old.attempts[0]!.input, content: '另一页原请求正文' })
  const peer = new DeviceWorkfaceStore(() => localStorage)
  await peer.editKnowledgeDraft(old, { ...old, content: '另一页完整正文', attempts: [{ attemptId: 'peer-attempt', ownerInstanceId: 'original-process', input: peerInput, phase: 'unknown', issue: '另一页未知' }], blockedAttemptId: 'peer-attempt' }, peer.recordIdentity())
  await view.edit('本页冲突后完整正文'); await waitFor(() => expect(view.element.textContent).toContain('另一个页面已保存这份草稿'))
  expect(writes(view)).toHaveLength(1)
  await view.click('保留本页正文和两边的请求'); await waitFor(() => expect(stored().attempts).toHaveLength(2))
  expect(stored().content).toBe('本页冲突后完整正文'); expect(stored().attempts.map(value => value.input)).toEqual(expect.arrayContaining([old.attempts[0]!.input, peerInput]))
  expect(writes(view)).toHaveLength(1)
})

// Fail the target draft's base page before the IndexedDB commit. The top-level key only publishes its index.
function failKnowledgeCommit(matches: (draft: MobileKnowledgeDraft) => boolean) {
  const write = localStorage.setItem.bind(localStorage)
  const reject = vi.fn(() => { throw new DOMException('Knowledge page quota', 'QuotaExceededError') })
  const fault = vi.spyOn(localStorage, 'setItem').mockImplementation((key, bytes) => {
    if (key.startsWith(DEVICE_WORKFACE_KEY + '/')) {
      const draft = JSON.parse(bytes)?.knowledgeDrafts?.find((value: MobileKnowledgeDraft) =>
        value.topicId === topicId && value.entryId === entryId && value.expectedResource?.zonePath === expectedResource.zonePath)
      if (draft && matches(draft)) {
        fault.mockRestore()
        reject()
      }
    }
    write(key, bytes)
  })
  return reject
}

it('a failed frozen-request commit keeps the editor usable and zero Host writes until a new explicit save', async () => {
  const view = await mount(); await view.edit('仍可编辑的原正文')
  await waitFor(() => expect(stored().content).toBe('仍可编辑的原正文'))
  const reject = failKnowledgeCommit(draft => draft.blockedAttemptId !== null)
  await view.save()
  await waitFor(() => expect(view.element.textContent).toContain('保存未发送'))
  expect(reject).toHaveBeenCalledOnce()
  expect(writes(view)).toEqual([])
  expect(text(view)).toBe('仍可编辑的原正文')
  expect(new DeviceWorkfaceStore(() => localStorage).snapshot().record.knowledgeDrafts?.[0]?.blockedAttemptId).toBeNull()
  expect((await owner.call('topic.knowledge.read', { topicId, entryId, expectedResource })).entry).toEqual(entry)
  await view.save()
  await waitFor(() => expect(view.onSaved).toHaveBeenCalledOnce())
  expect(writes(view)).toHaveLength(1)
  expect((await owner.call('topic.knowledge.read', { topicId, entryId, expectedResource })).entry?.content).toBe('仍可编辑的原正文')
})

it('settlement quota failure preserves original unknown input in actual device export and leaves the later body usable', async () => {
  const view = await mount(); await view.edit('Host明确提交正文'); const release = await gate(view)
  await view.edit('后来正文仍可编辑')
  const reject = failKnowledgeCommit(draft => draft.attempts.length === 0)
  await release(); await waitFor(() => expect(view.element.textContent).toContain('这台手机还没记下确认'))
  expect(reject).toHaveBeenCalledOnce()
  const exported = getDeviceWorkface().parseBackup(getDeviceWorkface().exportBackup())
  expect((await owner.call('topic.knowledge.read', { topicId, entryId, expectedResource })).entry?.content).toBe('Host明确提交正文')
  expect(exported.knowledgeDrafts?.[0]?.content).toBe('后来正文仍可编辑')
  expect(exported.knowledgeDrafts?.[0]?.attempts[0]?.input).toEqual(writes(view)[0]![1])
  expect(exported.knowledgeDrafts?.[0]?.attempts[0]?.phase).toBe('unknown'); expect(text(view)).toBe('后来正文仍可编辑')
  expect(view.onSaved).not.toHaveBeenCalled(); expect(writes(view)).toHaveLength(1)
})

it('adoption waits for actual commit and an I/O failure keeps original blocked unknown revision and later body', async () => {
  const view = await mount(), originalRevision = entry.revision
  await view.edit('原未知保存正文'); fault = true; await view.save(); await waitFor(() => expect(view.element.textContent).toContain('保存未确认'))
  await view.edit('待采用时后来正文'); await view.click('检查保存结果'); await waitFor(() => expect(view.element.textContent).toContain('已读到 Mac 上的当前版本'))
  const reject = failKnowledgeCommit(draft => draft.attempts.length > 0 && draft.blockedAttemptId === null)
  const device = getDeviceWorkface(), realCommit = device.editKnowledgeDraft.bind(device)
  let release!: () => void
  vi.spyOn(device, 'editKnowledgeDraft').mockImplementationOnce(async (...args) => {
    await new Promise<void>(resolve => { release = resolve })
    return realCommit(...args)
  })
  await view.click('以检查结果为基准继续编辑')
  await waitFor(() => expect(release).toBeTypeOf('function'))
  const blockedAttemptId = stored().blockedAttemptId
  await view.edit('采用等待时继续写的正文')
  expect(text(view)).toBe('采用等待时继续写的正文')
  expect(new DeviceWorkfaceStore(() => localStorage).snapshot().record.knowledgeDrafts?.[0]).toMatchObject({
    content: '待采用时后来正文', expectedRevision: originalRevision, blockedAttemptId
  })
  await view.save()
  await act(async () => release())
  await waitFor(() => expect(view.element.textContent).toContain('这个版本还没存到这台手机'))
  expect(reject).toHaveBeenCalledOnce()
  await waitFor(() => expect(stored().content).toBe('采用等待时继续写的正文'))
  expect(stored().expectedRevision).toBe(originalRevision); expect(stored().blockedAttemptId).toBe(blockedAttemptId)
  expect(stored().attempts[0]?.input).toEqual(writes(view)[0]![1])
  expect((await owner.call('topic.knowledge.read', { topicId, entryId, expectedResource })).entry?.content).toBe('原未知保存正文')
  expect(text(view)).toBe('采用等待时继续写的正文'); expect(view.element.textContent).not.toContain('已采用刚读到的版本')
  expect(writes(view)).toHaveLength(1)
})

it('offline restore uses the explicit full draft key even beside another runtime; late read only checks and never overwrites it', async () => {
  const first = await mount(); await first.edit('原Runtime的后来草稿'); fault = true; await first.save()
  await waitFor(() => expect(first.element.textContent).toContain('保存未确认'))
  const original = stored(), other = { ...original, scope: { ...scope, runtimeId: 'another-runtime' }, content: '不能误选的另一Runtime正文' }
  await getDeviceWorkface().editKnowledgeDraft(null, other, getDeviceWorkface().recordIdentity()); await unmount(first)
  const key = mobileKnowledgeDraftKey(topicId, entryId, scope, expectedResource)
  const reference: MobileKnowledgeReference = { topicId, entryId, view: 'edit', draftKey: key }
  const view = await mount({ scopeSurface: reference, offline: true })
  expect(text(view)).toBe(original.content); expect(view.forwardRpc).not.toHaveBeenCalled()
  await view.edit('离线继续的完整后稿')
  await view.render(true, true, reference)
  expect(view.forwardRpc.mock.calls.filter(([method]) => method === 'topic.knowledge.read')).toHaveLength(0)
  await view.click('检查保存结果')
  await waitFor(() => expect(view.element.textContent).toContain('已读到 Mac 上的当前版本'))
  expect(text(view)).toBe('离线继续的完整后稿')
  expect(view.onReferenceChange.mock.calls.every(([value]) => value.draftKey === key)).toBe(true)
  expect(writes(view)).toHaveLength(0); expect(stored().attempts[0]?.input).toEqual(original.attempts[0]?.input)
  const count = view.forwardRpc.mock.calls.length; await view.render(true, false, reference)
  expect(view.forwardRpc.mock.calls).toHaveLength(count)
})

it.each(['success', 'failure'] as const)('keeps a delayed clipboard %s with the original Knowledge draft', async result => {
  const view = await mount({ restored: true, offline: true })
  const deviceWrites = vi.spyOn(getDeviceWorkface(), 'editKnowledgeDraft')
  const first = deferred<void>()
  view.writeText.mockImplementationOnce(() => first.promise)
  await view.edit('Original A')
  await view.click('复制知识草稿和原请求')
  const a = JSON.parse(view.writeText.mock.calls[0]![0])
  expect(a).toMatchObject({ topicId, entryId, content: 'Original A' })
  await view.edit('Current B')
  await act(async () => { if (result === 'success') first.resolve(); else first.reject(new Error('Old clipboard failed')) })
  expect(view.element.textContent).not.toContain('已复制正文和原请求。')
  expect(view.element.textContent).not.toContain('草稿和原请求没有复制')
  await view.click('复制知识草稿和原请求')
  expect(JSON.parse(view.writeText.mock.calls[1]![0])).toEqual({ ...a, content: 'Current B' })
  const action = view.element.querySelector('.mobile-topic-copy-action')!
  expect(action.firstElementChild?.textContent).toBe('复制知识草稿和原请求')
  const feedback = action.firstElementChild?.nextElementSibling
  expect(feedback?.querySelector('[role="status"]')?.textContent).toBe('已复制正文和原请求。')
  expect(feedback?.querySelector('[data-notice-tone]')?.getAttribute('data-notice-tone')).toBe('success')
  expect(feedback?.querySelector('details')).toBeNull()
  expect(feedback?.closest('.mobile-topics-issue')).toBeNull()
  await view.edit('Current C')
  expect(view.element.textContent).not.toContain('已复制正文和原请求。')
  view.writeText.mockRejectedValueOnce(new Error('Original clipboard diagnostic'))
  await view.click('复制知识草稿和原请求')
  expect(text(view)).toBe('Current C')
  expect(action.querySelector('[data-notice-tone]')?.getAttribute('data-notice-tone')).toBe('error')
  expect(action.querySelector('[role="status"] > p')?.textContent).toBe('草稿和原请求没有复制。')
  expect(action.querySelector('details')?.open).toBe(false)
  expect(action.querySelector('details pre')?.textContent).toBe('Original clipboard diagnostic')
  expect(writes(view)).toEqual([])
  expect(deviceWrites).not.toHaveBeenCalled()
})

it('shows a pending Knowledge copy receipt after the same new draft is retained', async () => {
  const view = await mount({ scopeSurface: { topicId, entryId: null, view: 'list' } })
  await waitFor(() => expect(view.element.textContent).toContain('准确第二知识'))
  const device = getDeviceWorkface(), retain = device.editKnowledgeDraft.bind(device)
  const deviceReceipt = deferred<void>(), clipboardReceipt = deferred<void>()
  vi.spyOn(device, 'editKnowledgeDraft').mockImplementationOnce(async (...args) => {
    await deviceReceipt.promise
    return retain(...args)
  })
  view.writeText.mockImplementationOnce(() => clipboardReceipt.promise)
  await view.click('新建知识')
  await waitFor(() => expect(view.element.textContent).toContain('正在把新知识存到这台手机'))
  const field = view.element.querySelector('[aria-label="知识正文"]')
  await view.click('复制知识草稿和原请求')
  const copied = JSON.parse(view.writeText.mock.calls[0]![0])
  expect(copied).toMatchObject({ topicId, title: '', content: '', expectedRevision: null })
  await act(async () => deviceReceipt.resolve())
  await waitFor(() => expect(view.element.querySelector('.mobile-topic-copy-action')).toBeNull())
  expect(device.snapshot().record.knowledgeDrafts?.some(value => value.entryId === copied.entryId)).toBe(true)
  await act(async () => clipboardReceipt.resolve())
  expect(view.element.querySelector('.mobile-topic-copy-action [role="status"]')?.textContent).toBe('已复制正文和原请求。')
  expect(view.element.querySelector('[aria-label="知识正文"]')).toBe(field)
  expect(view.writeText).toHaveBeenCalledTimes(1)
  expect(writes(view)).toEqual([])
})

it('a legacy draft stays editable and copyable and requires a named original source and explicit adoption across reload', async () => {
  const device = getDeviceWorkface()
  const input = freezeMobileKnowledgeInput({ topicId, entryId, title: entry.title, content: '旧请求原文',
    form: entry.form, certainty: entry.certainty, sources: entry.sources, expectedRevision: entry.revision })
  const legacy = { topicId, entryId, scope, title: entry.title, content: '旧请求之后的完整草稿',
    form: entry.form, certainty: entry.certainty, sources: entry.sources, authoringScope: '', expectedRevision: entry.revision,
    topicLocation: { hostId: expectedResource.hostId, zoneId: expectedResource.zoneId },
    attempts: [{ attemptId: 'legacy-original-attempt', ownerInstanceId: 'original-process', input, phase: 'unknown' as const, issue: '旧回执未知' }],
    blockedAttemptId: null }
  await device.editKnowledgeDraft(null, legacy, device.recordIdentity())
  const draftKey = mobileKnowledgeDraftKey(topicId, entryId, scope)
  const reference = { topicId, entryId, view: 'edit' as const, draftKey }
  const view = await mount({ scopeSurface: reference })
  expect(text(view)).toBe(legacy.content)
  expect(view.element.textContent).not.toContain('检查保存结果')
  expect(view.forwardRpc.mock.calls.filter(([method]) => method === 'topic.knowledge.read')).toEqual([])
  expect(writes(view)).toEqual([])
  await view.click('复制知识草稿和原请求')
  expect(JSON.parse(view.writeText.mock.calls[0]![0])).toMatchObject({ content: legacy.content, attempts: [{ input }] })
  await view.save()
  expect(writes(view)).toEqual([])
  const namedSource = () => [...view.element.querySelectorAll('button')].find(button => button.textContent?.includes('选择原来源 · 原真实 Knowledge Topic'))
  await waitFor(() => expect(namedSource()?.textContent).toContain(topicDirectory))
  await act(async () => namedSource()!.click())
  const boundKey = mobileKnowledgeDraftKey(topicId, entryId, scope, expectedResource)
  const deviceRows = () => new DeviceWorkfaceStore(() => localStorage).snapshot().record.knowledgeDrafts
  await waitFor(() => expect(deviceRows()?.some(draft => draft.expectedResource)).toBe(true))
  expect(deviceRows()).toEqual(expect.arrayContaining([
    legacy, expect.objectContaining({ expectedResource, baselinePending: true, content: legacy.content, attempts: [{ ...legacy.attempts[0], input }] })
  ]))
  expect(view.forwardRpc.mock.calls.filter(([method]) => method === 'topic.knowledge.read')).toEqual([])
  await unmount(view)

  const restored = await mount({ scopeSurface: { ...reference, draftKey: boundKey, expectedResource } })
  expect(text(restored)).toBe(legacy.content)
  await restored.save()
  expect(writes(restored)).toEqual([])
  expect(restored.element.textContent).toContain('还没确认编辑前的版本')
  await restored.click('检查保存结果')
  await waitFor(() => expect(restored.element.textContent).toContain('已读到 Mac 上的当前版本'))
  expect(writes(restored)).toEqual([])
  await restored.click('以检查结果为基准继续编辑')
  await waitFor(() => expect(device.snapshot().record.knowledgeDrafts?.find(draft => draft.expectedResource)?.blockedAttemptId).toBeNull())
  expect(device.snapshot().record.knowledgeDrafts?.find(draft => draft.expectedResource)).not.toHaveProperty('baselinePending')
  expect(device.snapshot().record.knowledgeDrafts?.find(draft => !draft.expectedResource)).toEqual(legacy)
  expect(writes(restored)).toEqual([])
  await restored.save()
  await waitFor(() => expect(restored.element.querySelector('.mobile-topic-reading')?.textContent).toContain(legacy.content))
  expect(writes(restored)).toHaveLength(1)
  expect(writes(restored)[0]![1]).toMatchObject({ expectedResource, expectedRevision: entry.revision })
})

it('the exact restored reading source excludes another authorized Runtime with identical knowledge IDs and resource', async () => {
  let runtimeId = 'other-authorized-runtime'
  const client = { runtimeOwnerIdentity: () => ({ runtimeId, ownerInstanceId: runtimeId + '-owner', availability: 'connected' }) } as AgentMuxHostedClient
  const reference = { topicId, entryId, view: 'read' as const, draftKey: mobileKnowledgeDraftKey(topicId, entryId, scope, expectedResource) }
  // Both controlled connections deliberately resolve the same resource tuple through the real Host owner.
  expect((await service.call('topic.knowledge.read', { topicId, entryId, expectedResource },
    { principal: { kind: 'device', id: 'other-authorized-device' } })).entry?.content).toBe(entry.content)
  const view = await mount({ client, scopeSurface: reference })
  const reads = () => view.forwardRpc.mock.calls.filter(([method]) => method === 'topic.knowledge.read')
  expect(reads(), 'Do not send the original read to the other authorized Runtime').toEqual([])
  expect(view.element.textContent).not.toContain(entry.content)
  expect(view.element.textContent).toContain('原 Mac')
  runtimeId = scope.runtimeId
  await view.render()
  await waitFor(() => expect(view.element.querySelector('.mobile-knowledge-body')?.textContent).toBe(entry.content))
  expect(reads()).toEqual([['topic.knowledge.read', { topicId, entryId, expectedResource }, undefined,
    { runtimeId: scope.runtimeId, ownerInstanceId: scope.runtimeId + '-owner' }]])
  runtimeId = 'other-authorized-runtime'
  await view.render()
  expect(view.element.querySelector('.mobile-knowledge-body')?.textContent).toBe(entry.content)
  expect(view.element.textContent).toContain('原 Mac')
  expect(reads()).toHaveLength(1)
})

it('a named directory selection persists its source for ordinary reading on another connection', async () => {
  const original = await mount({ scopeSurface: { topicId, entryId: null, view: 'list' } })
  await waitFor(() => expect(original.element.textContent).toContain(entry.title))
  await act(async () => [...original.element.querySelectorAll('button')].find(button => button.textContent?.includes(entry.title))!.click())
  await waitFor(() => expect(original.element.querySelector('.mobile-knowledge-body')?.textContent).toBe(entry.content))
  const position = original.onReferenceChange.mock.calls.map(([value]) => value).find(value => value.view === 'read')
  expect(position).toMatchObject({ topicId, entryId, expectedResource, sourceScope: scope })
  expect(position.draftKey).toBeUndefined()
  await unmount(original)

  let runtimeId = 'other-authorized-runtime'
  const client = { runtimeOwnerIdentity: () => ({ runtimeId, ownerInstanceId: 'owner', availability: 'connected' }) } as AgentMuxHostedClient
  const restored = await mount({ client, scopeSurface: position })
  expect(restored.forwardRpc.mock.calls.filter(([method]) => method === 'topic.knowledge.read')).toHaveLength(0)
  runtimeId = scope.runtimeId
  await restored.render()
  await waitFor(() => expect(restored.element.querySelector('.mobile-knowledge-body')?.textContent).toBe(entry.content))
  expect(restored.forwardRpc.mock.calls.filter(([method]) => method === 'topic.knowledge.read')).toHaveLength(1)
})

it('a reading position without an original connection stays in place until the named entry is selected', async () => {
  const view = await mount({ scopeSurface: { topicId, entryId, view: 'read', expectedResource } })
  const reads = () => view.forwardRpc.mock.calls.filter(([method]) => method === 'topic.knowledge.read')
  expect(reads()).toHaveLength(0)
  expect(view.element.querySelector('.mobile-topic-reading')?.textContent).toContain('从原来源选择具名条目')
  await view.click('返回知识列表')
  await waitFor(() => expect(view.element.textContent).toContain(entry.title))
  await act(async () => [...view.element.querySelectorAll('button')].find(button => button.textContent?.includes(entry.title))!.click())
  await waitFor(() => expect(view.element.querySelector('.mobile-knowledge-body')?.textContent).toBe(entry.content))
  expect(reads()).toHaveLength(1)
})

it('the knowledge reader waits for a verified Runtime owner before any body request', async () => {
  let availability = 'unverified'
  const client = { runtimeOwnerIdentity: () => ({ runtimeId: scope.runtimeId, ownerInstanceId: 'original-process', availability }) } as AgentMuxHostedClient
  const view = await mount({ client, scopeSurface: { topicId, entryId, view: 'read', expectedResource, sourceScope: scope } })
  expect(view.forwardRpc.mock.calls.filter(([method]) => method === 'topic.knowledge.read')).toEqual([])
  await waitFor(() => expect(view.element.textContent).toContain('还没确认原 Mac 的连接'))
  availability = 'connected'
  await view.click('重读正文')
  await waitFor(() => expect(view.element.querySelector('.mobile-knowledge-body')?.textContent).toBe(entry.content))
  expect(view.forwardRpc.mock.calls.filter(([method]) => method === 'topic.knowledge.read')).toEqual([
    ['topic.knowledge.read', { topicId, entryId, expectedResource }, undefined,
      { runtimeId: scope.runtimeId, ownerInstanceId: 'original-process' }]
  ])
})

it('the actual hosted client cannot send knowledge to a replacement owner during control refresh', async () => {
  const originalOwner: AgentMuxRuntimeOwnerIdentity = { runtimeId: scope.runtimeId, ownerInstanceId: 'original-process',
    protocolVersion: AGENTMUX_RUNTIME_OWNER_PROTOCOL_VERSION, processId: 123, ctxmux: null, availability: 'connected' }
  let serverOwner = originalOwner, releaseIdentity: (() => void) | undefined
  let refreshIdentity = false
  const runtime = new AgentMuxHostedRuntimeService({ onEvent: () => () => {} } as AgentMuxClient, null, () => serverOwner)
  const publicService = new AgentMuxRpcService({ topics: owner, hostedRuntime: async () => runtime, coreClients: () => [] })
  const principal = { kind: 'device' as const, id: 'same-original-device' }
  const port = { call: async (method: string, params: unknown, context: object) => {
    if (method === 'runtime.owner.identity' && refreshIdentity) {
      refreshIdentity = false
      await new Promise<void>(resolve => { releaseIdentity = resolve })
    }
    if (method === 'runtime.invoke') return { value: encodeHostedValue(undefined) }
    if (method === 'runtime.release-consumer') return { released: true }
    return publicService.call(method as 'runtime.owner.identity', params as {}, { ...context, principal })
  } } as AgentMuxHostedRpcPort
  // Hold transport delivery while the client can still issue requests on the original control path.
  const delivery = deferred<void>()
  const forwardRpc = vi.fn(async (method: 'topic.knowledge.read' | 'topic.knowledge.write', input: any, context: any) => {
    await delivery.promise
    return publicService.call(method, input, { ...context, principal })
  })
  const client = await connectHostedAgentMux({ rpc: port, connectOnDemand: true, forwardRpc: forwardRpc as any })
  try {
    await client.readRuntimeOwnerIdentity()
    const path = join(topicDirectory, 'knowledge', entryId + '.json'), initial = await readFile(path)
    const ownerCalls = vi.spyOn(owner, 'call')
    const view = await mount({ client })
    await view.edit('仍属于原 Runtime owner 的稿件')
    await waitFor(() => expect(stored().content).toBe('仍属于原 Runtime owner 的稿件'))
    refreshIdentity = true
    const refreshed = client.connectRuntime()
    await waitFor(() => expect(releaseIdentity).toBeTypeOf('function'))
    await view.click('检查保存结果')
    await view.save()
    await waitFor(() => expect(stored().attempts[0]?.phase).toBe('sending'))
    await waitFor(() => expect(forwardRpc).toHaveBeenCalledTimes(2))
    const pending = stored()
    expect(client.runtimeOwnerIdentity()?.ownerInstanceId).toBe('original-process')
    expect(ownerCalls).not.toHaveBeenCalled()
    serverOwner = { ...originalOwner, ownerInstanceId: 'replacement-process', processId: 456 }
    await act(async () => { releaseIdentity!(); await refreshed })
    expect(client.runtimeOwnerIdentity()?.ownerInstanceId).toBe('replacement-process')
    expect(forwardRpc.mock.calls.map(([method, input, context]) => [method, input.expectedResource, context.runtimeFence])).toEqual(
      ['topic.knowledge.read', 'topic.knowledge.write'].map(method => [method, expectedResource,
        { runtimeId: scope.runtimeId, ownerInstanceId: 'original-process' }]))
    const results = Promise.allSettled(forwardRpc.mock.results.map(result => result.value))
    await act(async () => { delivery.resolve(); await results })
    expect(await results).toEqual(Array.from({ length: 2 }, () => expect.objectContaining({ status: 'rejected',
      reason: expect.objectContaining({ code: 'RUNTIME_OWNER_CHANGED' }) })))
    expect(view.onSaved).not.toHaveBeenCalled()
    expect(view.element.textContent).toContain('保存未确认')
    expect(stored()).toEqual(pending)
    expect(pending.attempts[0]?.input).toEqual(forwardRpc.mock.calls[1]![1])
    expect(ownerCalls).not.toHaveBeenCalled()
    expect(await readFile(path)).toEqual(initial)
    expect(text(view)).toBe('仍属于原 Runtime owner 的稿件')
    await unmount(view)
    const restored = await mount({ restored: true, offline: true, draftKey: mobileKnowledgeDraftKey(topicId, entryId, scope, expectedResource) })
    await restored.click('复制知识草稿和原请求')
    expect(JSON.parse(restored.writeText.mock.calls[0]![0])).toMatchObject({
      content: pending.content, blockedAttemptId: pending.blockedAttemptId,
      attempts: [{ ...pending.attempts[0], phase: 'unknown', issue: expect.any(String) }]
    })
    expect(writes(restored)).toHaveLength(0)
  } finally {
    releaseIdentity?.()
    if (forwardRpc.mock.calls.length) delivery.reject(new Error('Transport closed'))
    await client.dispose()
    await runtime.dispose()
  }
})

it('the actual knowledge I/O boundary rejects a rebind after observation even when both disk revisions are identical', async () => {
  const source = (await owner.call('topic.inspect', { topicId })).topic!
  const otherRoot = await mkdtemp(join(directory, 'rebound-'))
  const alternateScratch = join(otherRoot, 'scratch')
  await mkdir(alternateScratch)
  const workspace = { id: SCRATCH_WORKSPACE_ID, name: 'Other private Topics', hostId: 'local', path: alternateScratch, kind: 'folder' as const }
  const foreignFiles = new WorkspaceFiles(() => ({ kind: 'local' } as ExecutionHost))
  try {
    const foreign = new TopicKnowledgeOwner(new ScratchTopics(), foreignFiles, () => workspace)
    const foreignState = new AgentMuxSpatialStateStore(join(otherRoot, 'spatial.json'))
    foreign.setSpatialPort(new TopicSpatialOwner({ state: foreignState, workspace: () => workspace, topics: () => foreign.listTopicSnapshots(),
      categories: () => foreign.listCategories(), ensureDefaultCategory: () => foreign.ensureDefaultCategoryContent() }))
    const replacement = (await foreign.call('topic.create', { topicId, title: 'Different physical Topic' })).topic
    const target = join(replacement.directoryPath, 'knowledge', entryId + '.json')
    const original = join(topicDirectory, 'knowledge', entryId + '.json')
    await mkdir(join(replacement.directoryPath, 'knowledge'), { recursive: true })
    await copyFile(original, target)
    const originalBytes = await readFile(original), foreignBytes = await readFile(target)
    expect(replacement.zoneId).not.toBe(source.zoneId)
    expect((await foreign.call('topic.knowledge.read', { topicId, entryId })).entry?.revision).toBe(entry.revision)
    const alternateResource = (await foreign.call('topic.knowledge.ls', { topicId, includeEntryResources: true })).entryResources![0]!.resource

    const first = await mount()
    await first.edit('原设备上的完整草稿；只能发往原实体。')
    await waitFor(() => expect(stored()?.content).toBe('原设备上的完整草稿；只能发往原实体。'))
    const saved = stored()
    expect(saved.expectedResource).toEqual(expectedResource)
    const device = getDeviceWorkface(), alternateDraft = { ...saved, expectedResource: alternateResource, content: '另一 Zone 的同 ID 草稿' }
    await device.editKnowledgeDraft(null, alternateDraft, device.recordIdentity())
    expect(new DeviceWorkfaceStore(() => localStorage).snapshot().record.knowledgeDrafts).toEqual([saved, alternateDraft])
    await unmount(first)

    const restored = await mount({ restored: true, draftKey: mobileKnowledgeDraftKey(topicId, entryId, scope, expectedResource) })
    const originalForward = restored.forwardRpc.getMockImplementation()!
    const wrongRead = vi.spyOn(foreign as unknown as { readKnowledgeFile(): Promise<TopicKnowledge | null> }, 'readKnowledgeFile')
    const wrongWrite = vi.spyOn(foreignFiles, 'write')
    const routeRejections: unknown[] = []
    const foreignService = new AgentMuxRpcService({ topics: foreign, coreClients: () => [] })
    restored.forwardRpc.mockImplementation(async (method, input) => {
      if (method !== 'topic.knowledge.read' && method !== 'topic.knowledge.write') return originalForward(method, input)
      try {
        return await foreignService.call(method, input, { principal: { kind: 'device', id: 'controlled-original-device' } })
      } catch (error) { routeRejections.push(error); throw error }
    })
    expect(text(restored)).toBe(saved.content)
    await restored.click('检查保存结果')
    await waitFor(() => expect(restored.element.textContent).toContain('检查保存结果失败'))
    await restored.save()
    await waitFor(() => expect(restored.element.textContent).toContain('保存未确认'))
    expect(wrongWrite).not.toHaveBeenCalled()
    expect(wrongRead).not.toHaveBeenCalled()
    expect(routeRejections).toEqual(Array.from({ length: 2 }, () => expect.objectContaining({ code: 'TOPIC_KNOWLEDGE_RESOURCE_UNCONFIRMED' })))
    const frozen = writes(restored)[0]![1]
    expect(restored.forwardRpc.mock.calls.filter(([method]) => method === 'topic.knowledge.read' || method === 'topic.knowledge.write')
      .map(([, , , fence]) => fence)).toEqual(Array.from({ length: 2 }, () => ({ runtimeId: scope.runtimeId, ownerInstanceId: 'original-process' })))
    expect(frozen.expectedResource).toEqual(expectedResource)
    expect(stored().attempts[0]?.input).toEqual(frozen)
    expect(await readFile(original)).toEqual(originalBytes)
    expect(await readFile(target)).toEqual(foreignBytes)
    await restored.click('复制知识草稿和原请求')
    expect(JSON.parse(restored.writeText.mock.calls[0]![0])).toMatchObject({ content: saved.content, attempts: [{ input: frozen }] })

    restored.forwardRpc.mockImplementation(originalForward)
    await restored.click('检查保存结果')
    await waitFor(() => expect(restored.element.textContent).toContain('已读到 Mac 上的当前版本'))
    expect(stored().blockedAttemptId).not.toBeNull()
    await restored.click('以检查结果为基准继续编辑')
    await waitFor(() => expect(stored().blockedAttemptId).toBeNull())
    expect(text(restored)).toBe(saved.content)
    expect(stored().attempts[0]?.input).toEqual(frozen)
    expect(writes(restored)).toHaveLength(1)
    await restored.save()
    await waitFor(() => expect(restored.onSaved).toHaveBeenCalledOnce())
    expect((await owner.call('topic.knowledge.read', { topicId, entryId, expectedResource })).entry?.content).toBe(saved.content)
    expect(await readFile(target)).toEqual(foreignBytes)
  } finally { await foreignFiles.dispose(); await rm(otherRoot, { recursive: true, force: true }) }
}, 15000)
