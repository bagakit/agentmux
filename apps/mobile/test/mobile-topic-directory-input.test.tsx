import { TopicsTestSurface, topicIntents } from './topics-navigation-fixture'
import { fixturePath } from '../../../test/fixture-values.mjs'
import { act, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, expect, it, vi } from 'vitest'
import { MobileTopicOrganization } from '../src/topics/MobileTopicOrganization'
import type { TopicsRpc } from '../src/topics/MobileTopicKnowledge'
import type { AgentMuxHostedClient } from '@agentmux/core/hosted'
import { emptyDeviceWorkface, getDeviceWorkface } from '../src/recovery/device-workface'
import './mobile-lan-crypto.setup'

;(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true
const mounts: Array<{ root: Root; element: HTMLDivElement }> = []
async function mount(node: ReactNode) {
  const element = document.createElement('div'); document.body.append(element)
  const root = createRoot(element); mounts.push({ root, element })
  await act(async () => root.render(node)); return element
}
afterEach(async () => { for (const { root, element } of mounts.splice(0)) { await act(async () => root.unmount()); element.remove() } })
async function fill(field: HTMLInputElement, value: string) {
  await act(async () => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field, value); field.dispatchEvent(new Event('input', { bubbles: true })); field.dispatchEvent(new Event('change', { bubbles: true })) })
}
async function click(element: HTMLElement, text: string) {
  const button = [...element.querySelectorAll('button')].find(value => value.textContent === text)
  expect(button).toBeDefined(); await act(async () => button!.click())
}
const category = { categoryId: 'original-category', title: '工作笔记', hostId: 'host', spaceId: 'original-space', directoryPath: fixturePath("category"), revision: 'original-revision' }
const sameNameCategory = { ...category, categoryId: 'other-category', spaceId: 'other-space', directoryPath: fixturePath('other-category') }
const topic = { topicId: 'view:exact', title: '唯一研究记录', summary: '保存原证据', hostId: 'host', zoneId: 'original-zone',
  directoryPath: fixturePath('exact-topic'), categorySpaceIds: [sameNameCategory.spaceId], chatIds: ['original-chat'], spatialRevision: 2 }
const unavailable = [{ code: 'TOPIC_SCOPE_UNCONFIRMED', message: '原目录暂时不可读', recovery: '重查原目录' }]

it('filters the original directory locally while retaining the untrimmed query and exact category identity', async () => {
  const rpc = vi.fn(async (method: string) => method === 'topic.category.ls' ? { categories: [category, { ...category, categoryId: 'other', title: '参考资料' }], unavailable: [] } : { topics: [], unavailable: [] }) as unknown as TopicsRpc
  const element = await mount(<TopicsTestSurface rpc={rpc} onIntent={vi.fn()} renderWorkface={() => null} openSource={vi.fn()} />)
  const field = element.querySelector<HTMLInputElement>('[aria-label="查找 Topic 或分类"]')!
  expect(field.placeholder).toBe('查找 Topic 或分类'); await fill(field, '  工作  ')
  expect(field.value).toBe('  工作  '); expect(element.querySelector('.mobile-topics-list')?.textContent).toBe('工作笔记')
  expect(vi.mocked(rpc).mock.calls).toEqual([['topic.category.ls', {}], ['topic.ls', {}]])
  await click(element, '工作笔记'); expect(rpc).toHaveBeenLastCalledWith('topic.ls', { categoryId: category.categoryId })
  expect(field.placeholder).toBe('查找 Topic 或分类'); expect(field.value).toBe('  工作  ')
  const clear = element.querySelector<HTMLButtonElement>('button[aria-label="清除搜索"]')!
  await act(async () => { clear.focus(); clear.click() })
  expect(document.activeElement).toBe(field)
  expect(field.value).toBe('')
  expect(element.querySelector('.mobile-topics-list')?.textContent).toContain('参考资料')
  expect(vi.mocked(rpc).mock.calls).toHaveLength(3)
})

it('opens a cold search hit in its exact same-name category after one global read', async () => {
  const onIntent = vi.fn(), workface = vi.fn()
  const otherTopics = Array.from({ length: 48 }, (_, i) => ({ ...topic, topicId: 'view:other-' + i,
    title: '背景记录 ' + i, categorySpaceIds: [category.spaceId] }))
  const rpc = vi.fn(async (method: string) => method === 'topic.category.ls'
    ? { categories: [category, sameNameCategory], unavailable: [] }
    : { topics: [...otherTopics, topic], unavailable: [] }) as unknown as TopicsRpc
  const element = await mount(<TopicsTestSurface rpc={rpc} onIntent={onIntent} renderWorkface={workface} openSource={vi.fn()} />)
  const field = element.querySelector<HTMLInputElement>('input[type=search]')!
  await fill(field, '唯一'); await fill(field, '  唯一研究  ')
  expect(vi.mocked(rpc).mock.calls).toEqual([['topic.category.ls', {}], ['topic.ls', {}]])
  const result = element.querySelector<HTMLButtonElement>('[data-topic-category="other-category"] .mobile-topics-topic')
  expect(result?.textContent).toContain(topic.title)
  expect(element.querySelector('[data-topic-category="original-category"]')).toBeNull()
  await act(async () => result!.click())
  expect(topicIntents(onIntent)).toEqual([{ type: 'topic', topicId: topic.topicId, categoryId: sameNameCategory.categoryId }])
  expect(workface).toHaveBeenCalledWith(topic, true)
})

it('distinguishes pending, partial, unknown and confirmed empty while preserving the query and readable hits', async () => {
  let release!: (result: { topics: typeof topic[]; unavailable: typeof unavailable }) => void
  let directoryRead = 0
  const rpc = vi.fn(async (method: string) => {
    if (method === 'topic.category.ls') return { categories: [sameNameCategory], unavailable: [] }
    directoryRead++
    if (directoryRead === 1) return new Promise(done => { release = done })
    if (directoryRead === 2) return { topics: [], unavailable }
    if (directoryRead === 3) throw Error('目录连接中断')
    return { topics: [], unavailable: [] }
  }) as unknown as TopicsRpc
  const element = await mount(<TopicsTestSurface rpc={rpc} onIntent={vi.fn()} renderWorkface={() => null} openSource={vi.fn()} />)
  const field = element.querySelector<HTMLInputElement>('input[type=search]')!
  await fill(field, '  唯一研究  ')
  expect(element.textContent).toContain('正在查找 Topics')
  expect(element.textContent).not.toContain('没有匹配')
  await act(async () => release({ topics: [topic], unavailable }))
  expect(element.textContent).toContain('目录未查全，已查到的结果仍可打开')
  await click(element, '重新查找')
  expect(document.activeElement).toBe(field)
  expect(field.value).toBe('  唯一研究  ')
  expect(element.querySelector('.mobile-topics-topic')?.textContent).toContain(topic.title)
  await fill(field, '从未见过')
  await click(element, '重新查找')
  expect(element.textContent).toContain('暂时无法确认是否匹配')
  expect(element.textContent).not.toContain('没有匹配')
  await click(element, '重新查找')
  expect(element.textContent).toContain('没有匹配的分类或 Topic')
  expect(directoryRead).toBe(4)
})

it.each(['partial', 'error'])('keeps the already read category Topic when the first whole directory search is %s', async (outcome) => {
  const onIntent = vi.fn(), workface = vi.fn()
  const rpc = vi.fn(async (method: string, params: { categoryId?: string }) => {
    if (method === 'topic.category.ls') return { categories: [sameNameCategory], unavailable: [] }
    if (params.categoryId) return { topics: [topic], unavailable: [] }
    if (outcome === 'error') throw Error('原目录连接中断')
    return { topics: [], unavailable }
  }) as unknown as TopicsRpc
  const element = await mount(<TopicsTestSurface rpc={rpc} onIntent={onIntent} renderWorkface={workface} openSource={vi.fn()} />)
  await click(element, sameNameCategory.title)
  const field = element.querySelector<HTMLInputElement>('input[type=search]')!
  await fill(field, '唯一研究')
  expect(element.textContent).toContain('已查到的结果仍可打开')
  expect(element.textContent).not.toContain('没有匹配')
  expect(vi.mocked(rpc).mock.calls).toEqual([['topic.category.ls', {}], ['topic.ls', { categoryId: sameNameCategory.categoryId }], ['topic.ls', {}]])
  await act(async () => element.querySelector<HTMLButtonElement>('.mobile-topics-topic')!.click())
  expect(topicIntents(onIntent)).toEqual([{ type: 'topic', topicId: topic.topicId }])
  expect(workface).toHaveBeenCalledWith(topic, true)
})

it('retries the initial category read in place while preserving the current category and its members', async () => {
  let reject!: (error: Error) => void
  let count = 0
  const onIntent = vi.fn(), onProjection = vi.fn()
  const rpc = vi.fn(async (method: string) => {
    if (method !== 'topic.category.ls') return { topics: [topic], unavailable: [] }
    if (++count === 1) return new Promise((_, fail) => { reject = fail })
    return count === 2 ? { categories: [sameNameCategory], unavailable: [] } : { categories: [category], unavailable }
  }) as unknown as TopicsRpc
  const context = { categoryId: sameNameCategory.categoryId, topicId: null, mode: 'discussion' as const }
  const element = await mount(<TopicsTestSurface rpc={rpc} onIntent={onIntent} onProjection={onProjection}
    initialRoute={{ context, sources: [] }} renderWorkface={() => null} openSource={vi.fn()} />)
  expect(element.textContent).toContain('正在读取分类')
  expect(element.textContent).not.toContain('暂无已确认分类')
  await act(async () => reject(Error('原分类读取失败')))
  expect(element.textContent).toContain('分类目录暂时无法确认')
  await click(element, '重试读取分类')
  expect(element.querySelector('input[type=search]')).toBe(document.activeElement)
  expect(element.querySelector('[data-topic-category="other-category"] button')?.getAttribute('aria-expanded')).toBe('true')
  expect(element.querySelector('.mobile-topics-topic')?.textContent).toContain(topic.title)
  expect(onIntent).not.toHaveBeenCalled()
  expect(onProjection).toHaveBeenLastCalledWith({ context, sources: [] })
  expect(vi.mocked(rpc).mock.calls).toEqual([['topic.category.ls', {}], ['topic.ls', { categoryId: sameNameCategory.categoryId }], ['topic.category.ls', {}]])
  await click(element, '刷新目录')
  expect(element.textContent).toContain('已读目录仍可使用')
  expect(element.querySelector('[data-topic-category="other-category"] button')?.getAttribute('aria-expanded')).toBe('true')
  expect(element.querySelector('.mobile-topics-topic')?.textContent).toContain(topic.title)
  expect(onIntent).not.toHaveBeenCalled()
})

it('disambiguates identical Topic matches under same-name categories by the shortest original directory suffix', async () => {
  const first = { ...category, directoryPath: fixturePath('workspace/archive/category') }
  const second = { ...sameNameCategory, directoryPath: fixturePath('workspace/research/category') }
  const another = { ...topic, topicId: 'view:other', zoneId: 'other-zone', categorySpaceIds: [first.spaceId] }
  const onIntent = vi.fn()
  const rpc = vi.fn(async (method: string) => method === 'topic.category.ls'
    ? { categories: [first, second], unavailable: [] }
    : { topics: [another, topic], unavailable: [] }) as unknown as TopicsRpc
  const element = await mount(<TopicsTestSurface rpc={rpc} onIntent={onIntent} renderWorkface={() => null} openSource={vi.fn()} />)
  await fill(element.querySelector<HTMLInputElement>('input[type=search]')!, '唯一研究')
  const groups = [...element.querySelectorAll('[data-topic-category]')]
  expect(groups.map(group => group.querySelector('.mobile-topics-category small')?.textContent)).toEqual(['archive/category', 'research/category'])
  expect(groups.map(group => group.querySelector('ul')?.getAttribute('aria-label'))).toEqual(['工作笔记 · archive/category中的查找结果', '工作笔记 · research/category中的查找结果'])
  await act(async () => groups[1]!.querySelector<HTMLButtonElement>('.mobile-topics-topic')!.click())
  expect(topicIntents(onIntent)).toEqual([{ type: 'topic', topicId: topic.topicId, categoryId: second.categoryId }])
})

it('ignores an old directory response after clear and a new active query', async () => {
  const pending: Array<(value: { topics: typeof topic[]; unavailable: typeof unavailable }) => void> = []
  const rpc = vi.fn(async (method: string) => method === 'topic.category.ls'
    ? { categories: [sameNameCategory], unavailable: [] }
    : new Promise(done => pending.push(done))) as unknown as TopicsRpc
  const element = await mount(<TopicsTestSurface rpc={rpc} renderWorkface={() => null} openSource={vi.fn()} />)
  const field = element.querySelector<HTMLInputElement>('input[type=search]')!
  await fill(field, '第一个查找')
  await act(async () => element.querySelector<HTMLButtonElement>('button[aria-label="清除搜索"]')!.click())
  await fill(field, '唯一'); await fill(field, '唯一研究')
  expect(pending).toHaveLength(2)
  await act(async () => pending[1]!({ topics: [topic], unavailable: [] }))
  await act(async () => pending[0]!({ topics: [], unavailable }))
  expect(field.value).toBe('唯一研究')
  expect(element.querySelector('.mobile-topics-topic')?.textContent).toContain(topic.title)
  expect(element.textContent).not.toContain('目录未查全')
})

it('keeps the exact Topic and its confirmed copy when the Host returns a failed placeholder', async () => {
  let globalReads = 0
  const readError = 'topic.md: 原文件暂不可读'
  const failed = { ...topic, title: topic.topicId, summary: '', readError }
  const recovered = { ...topic, title: '研究已恢复', summary: '恢复后的原证据' }
  const onIntent = vi.fn()
  const rpc = vi.fn(async (method: string, params: { categoryId?: string }) => {
    if (method === 'topic.category.ls') return { categories: [sameNameCategory], unavailable: [] }
    if (params.categoryId) return { topics: [topic], unavailable: [] }
    if (++globalReads < 3) return { topics: [failed], unavailable: [{ ...unavailable[0]!, message: readError, source: topic.topicId }] }
    return { topics: [recovered], unavailable: [] }
  }) as unknown as TopicsRpc
  const element = await mount(<TopicsTestSurface wide rpc={rpc} onIntent={onIntent} openSource={vi.fn()}
    renderWorkface={value => <div data-exact-workface={value.zoneId}>{value.title}</div>} />)
  await click(element, sameNameCategory.title)
  const field = element.querySelector<HTMLInputElement>('input[type=search]')!
  await fill(field, '保存原证据')
  const row = () => element.querySelector<HTMLButtonElement>('.mobile-topics-topic')
  expect(row()?.querySelector('strong')?.textContent).toBe(topic.title)
  expect(row()?.textContent).toContain(topic.summary)
  expect(row()?.textContent).toContain(readError)
  await act(async () => row()!.click())
  const workface = element.querySelector('[data-exact-workface]')
  expect(workface?.getAttribute('data-exact-workface')).toBe(topic.zoneId)
  expect(workface?.textContent).toBe(topic.title)
  expect(topicIntents(onIntent)).toEqual([{ type: 'topic', topicId: topic.topicId }])
  await click(element, '重新查找')
  expect(row()?.querySelector('strong')?.textContent).toBe(topic.title)
  expect(element.querySelector('[data-exact-workface]')).toBe(workface)
  await click(element, '重新查找')
  expect(row()).toBeNull()
  expect(element.textContent).toContain('没有匹配的分类或 Topic')
  await fill(field, '恢复后的原证据')
  expect(row()?.querySelector('strong')?.textContent).toBe(recovered.title)
  expect(row()?.textContent).toContain(recovered.summary)
  expect(row()?.textContent).not.toContain(readError)
  expect(globalReads).toBe(3)
  expect(element.querySelector('[data-exact-workface]')).toBe(workface)
  expect(workface?.textContent).toBe(recovered.title)
  expect(element.querySelector('.mobile-topics h1')?.textContent).toBe(recovered.title)
})

it('keeps the confirmed category title and route through a same-source Host placeholder and retry', async () => {
  let categoryReads = 0
  const readError = 'category.md: 原文件暂不可读'
  const failed = { ...sameNameCategory, title: sameNameCategory.categoryId, revision: null, readError }
  const recovered = { ...sameNameCategory, title: '已恢复的分类', revision: 'new-revision' }
  const onIntent = vi.fn(), onProjection = vi.fn()
  const rpc = vi.fn(async (method: string) => {
    if (method !== 'topic.category.ls') return { topics: [], unavailable: [] }
    switch (++categoryReads) {
      case 1: return { categories: [sameNameCategory], unavailable: [] }
      case 2: return { categories: [failed], unavailable: [{ ...unavailable[0]!, message: readError, source: failed.categoryId }] }
      default: return { categories: [recovered], unavailable: [] }
    }
  }) as unknown as TopicsRpc
  const context = { categoryId: sameNameCategory.categoryId, topicId: null, mode: 'discussion' as const }
  const element = await mount(<TopicsTestSurface rpc={rpc} initialRoute={{ context, sources: [] }}
    onIntent={onIntent} onProjection={onProjection} renderWorkface={() => null} openSource={vi.fn()} />)
  const field = element.querySelector<HTMLInputElement>('input[type=search]')!
  await fill(field, sameNameCategory.title)
  await click(element, '刷新目录')
  const row = () => element.querySelector<HTMLButtonElement>('[data-topic-category="other-category"] > button')
  expect(row()?.querySelector('strong')?.textContent).toBe(sameNameCategory.title)
  expect(row()?.textContent).toContain(readError)
  expect(row()?.getAttribute('aria-expanded')).toBe('true')
  await click(element, '重新查找')
  expect(row()).toBeNull()
  expect(element.textContent).toContain('没有匹配的分类或 Topic')
  await fill(field, recovered.title)
  expect(row()?.querySelector('strong')?.textContent).toBe(recovered.title)
  expect(row()?.textContent).not.toContain(readError)
  expect(row()?.getAttribute('aria-expanded')).toBe('true')
  expect(onProjection).toHaveBeenLastCalledWith({ context, sources: [] })
  expect(onIntent.mock.calls.every(([intent]) => intent.type === 'directory-query')).toBe(true)
  expect(categoryReads).toBe(3)
})

it.each(['whole directory first', 'category first'])('selects the confirmed Topic copy when the %s reply settles', async (order) => {
  const confirmed = { ...topic, title: '原分类已确认的标题', summary: '原分类新确认的摘要' }
  const readError = 'topic.md: 全目录读取未确认'
  const failed = { ...topic, title: topic.topicId, summary: '', readError }
  type TopicList = { topics: typeof topic[]; unavailable: typeof unavailable }
  let refreshing = false
  const responses = new Map<string, (result: TopicList) => void>()
  const onIntent = vi.fn(), onProjection = vi.fn()
  const rpc = vi.fn(async (method: string, params: { categoryId?: string }) => {
    if (method === 'topic.category.ls') return { categories: [sameNameCategory], unavailable: [] }
    if (!refreshing) return { topics: [topic], unavailable: [] }
    return new Promise<TopicList>(resolve => responses.set(params.categoryId ? 'category' : 'whole', resolve))
  }) as unknown as TopicsRpc
  const element = await mount(<TopicsTestSurface wide rpc={rpc} onIntent={onIntent} onProjection={onProjection} openSource={vi.fn()}
    renderWorkface={value => <div data-exact-workface={value.zoneId} data-read-error={value.readError}>{value.title}</div>} />)
  await click(element, sameNameCategory.title)
  const field = element.querySelector<HTMLInputElement>('input[type=search]')!
  await fill(field, topic.summary)
  const row = () => element.querySelector<HTMLButtonElement>('.mobile-topics-topic')
  await act(async () => row()!.click())
  const workface = element.querySelector('[data-exact-workface]')
  expect(workface?.textContent).toBe(topic.title)

  refreshing = true
  await click(element, '刷新目录')
  expect([...responses.keys()].sort()).toEqual(['category', 'whole'])
  const whole = () => responses.get('whole')!({ topics: [failed], unavailable: [{ ...unavailable[0]!, message: readError, source: topic.topicId }] })
  const category = () => responses.get('category')!({ topics: [confirmed], unavailable: [] })
  let pendingSelection = 0
  if (order === 'whole directory first') {
    await act(async () => whole())
    await act(async () => category())
  } else {
    await act(async () => category())
    const pendingRow = row()
    if (pendingRow) {
      await act(async () => pendingRow.click())
      expect(workface?.textContent).toBe(confirmed.title)
      pendingSelection = 1
    }
    await act(async () => whole())
  }

  expect(workface?.textContent).toBe(confirmed.title)
  expect(row()).toBeNull()
  expect(element.textContent).toContain('目录未查全，暂时无法确认是否匹配')
  await fill(field, confirmed.summary)
  expect(row()?.querySelector('strong')?.textContent).toBe(confirmed.title)
  expect(row()?.textContent).toContain(confirmed.summary)
  expect(row()?.textContent).toContain(readError)
  const originalWorkfaceIssue = order === 'whole directory first' ? null : readError
  expect(workface?.getAttribute('data-read-error')).toBe(originalWorkfaceIssue)
  await act(async () => row()!.click())
  expect(element.querySelector('[data-exact-workface]')).toBe(workface)
  expect(workface?.textContent).toBe(confirmed.title)
  expect(workface?.getAttribute('data-read-error')).toBe(originalWorkfaceIssue)
  expect(topicIntents(onIntent)).toEqual(Array.from({ length: 2 + pendingSelection }, () => ({ type: 'topic', topicId: topic.topicId })))
  expect(onProjection).toHaveBeenLastCalledWith({ context: { categoryId: sameNameCategory.categoryId, topicId: topic.topicId, mode: 'discussion' }, sources: [] })
})

it('keeps the last confirmed whole-directory copy after a failed search with an older scoped receipt', async () => {
  const confirmed = { ...topic, title: '全目录已确认的新标题', summary: '全目录最后确认的摘要' }
  const readError = 'topic.md: 全目录读取未确认'
  const failed = { ...topic, title: topic.topicId, summary: '', readError }
  const onIntent = vi.fn(), onProjection = vi.fn()
  let wholeReads = 0
  const rpc = vi.fn(async (method: string, params: { categoryId?: string }) => {
    if (method === 'topic.category.ls') return { categories: [sameNameCategory], unavailable: [] }
    if (params.categoryId) return { topics: [topic], unavailable: [] }
    return ++wholeReads === 1 ? { topics: [confirmed], unavailable: [] }
      : { topics: [failed], unavailable: [{ ...unavailable[0]!, message: readError, source: topic.topicId }] }
  }) as unknown as TopicsRpc
  const element = await mount(<TopicsTestSurface wide rpc={rpc} onIntent={onIntent} onProjection={onProjection} openSource={vi.fn()}
    renderWorkface={value => <div data-exact-workface={value.zoneId}>{value.title}</div>} />)
  await click(element, sameNameCategory.title)
  const field = element.querySelector<HTMLInputElement>('input[type=search]')!
  const row = () => element.querySelector<HTMLButtonElement>('.mobile-topics-topic')
  await fill(field, confirmed.summary)
  expect(row()?.querySelector('strong')?.textContent).toBe(confirmed.title)
  await act(async () => row()!.click())
  const workface = element.querySelector('[data-exact-workface]')
  await act(async () => element.querySelector<HTMLButtonElement>('button[aria-label="清除搜索"]')!.click())
  await fill(field, confirmed.summary)
  expect(row()?.querySelector('strong')?.textContent).toBe(confirmed.title)
  expect(row()?.textContent).toContain(readError)
  await act(async () => row()!.click())
  expect(element.querySelector('[data-exact-workface]')).toBe(workface)
  expect(workface?.textContent).toBe(confirmed.title)
  await fill(field, topic.summary)
  expect(row()).toBeNull()
  expect(element.textContent).toContain('目录未查全，暂时无法确认是否匹配')
  expect(vi.mocked(rpc).mock.calls.filter(([method]) => method === 'topic.ls')).toEqual([
    ['topic.ls', { categoryId: sameNameCategory.categoryId }], ['topic.ls', {}], ['topic.ls', {}],
  ])
  expect(topicIntents(onIntent)).toEqual([{ type: 'topic', topicId: topic.topicId }, { type: 'topic', topicId: topic.topicId }])
  expect(onProjection).toHaveBeenLastCalledWith({ context: { categoryId: sameNameCategory.categoryId, topicId: topic.topicId, mode: 'discussion' }, sources: [] })
})

it.each(['another RPC', 'another Zone'])('does not reuse confirmed copy for a failed read from %s', async (origin) => {
  const failed = { ...topic, zoneId: origin === 'another Zone' ? 'different-zone' : topic.zoneId,
    title: topic.topicId, summary: '', readError: 'topic.md: 原读取未确认' }
  const onIntent = vi.fn()
  let failure = false
  const read = async (method: string) => method === 'topic.category.ls'
    ? { categories: [sameNameCategory], unavailable: [] }
    : failure ? { topics: [failed], unavailable } : { topics: [topic], unavailable: [] }
  const rpc = vi.fn(read) as unknown as TopicsRpc
  const surface = (source: TopicsRpc) => <TopicsTestSurface wide rpc={source} onIntent={onIntent} openSource={vi.fn()}
    renderWorkface={value => <div data-exact-workface={value.zoneId}>{value.title}</div>} />
  const element = await mount(surface(rpc))
  await click(element, sameNameCategory.title)
  const field = element.querySelector<HTMLInputElement>('input[type=search]')!
  await fill(field, topic.summary)
  await act(async () => element.querySelector<HTMLButtonElement>('.mobile-topics-topic')!.click())
  const workface = element.querySelector('[data-exact-workface]')
  failure = true
  if (origin === 'another RPC') {
    const root = mounts.at(-1)!.root
    await act(async () => root.render(surface(vi.fn(read) as unknown as TopicsRpc)))
  } else {
    await act(async () => element.querySelector<HTMLButtonElement>('button[aria-label="清除搜索"]')!.click())
    await fill(field, topic.summary)
  }
  expect(element.querySelector('.mobile-topics-topic')).toBeNull()
  expect(element.textContent).toContain('目录未查全，暂时无法确认是否匹配')
  expect(element.querySelector('[data-exact-workface]')).toBe(workface)
  expect(workface?.textContent).toBe(topic.title)
  expect(topicIntents(onIntent)).toEqual([{ type: 'topic', topicId: topic.topicId }])
})

it('keeps the exact organization draft and native attrs after an unknown original create without replaying it', async () => {
  const rpc = vi.fn(async (method: string) => { if (method === 'topic.category.create') throw Error('reply lost'); return { categories: [], unavailable: [] } }) as unknown as TopicsRpc
  const fence = { runtimeId: 'original-directory-runtime', ownerInstanceId: 'original-directory-owner' }
  const source = { origin: 'http://10.0.0.5:8443', hostId: 'original-directory-device' }
  const client = { forwardRpc: rpc, runtimeOwnerIdentity: () => ({ ...fence, availability: 'connected' }) } as AgentMuxHostedClient
  await getDeviceWorkface().replaceBackup({ ...emptyDeviceWorkface(), hostUrl: source.origin, host: source })
  try {
    const element = await mount(<MobileTopicOrganization rpc={rpc} client={client} categories={[category]} category={null} topic={null} onChanged={vi.fn()} />)
    const input = () => element.querySelector<HTMLInputElement>('[aria-label="分类或 Topic 名称"]')!
    await click(element, '新建分类')
    expect(input().maxLength).toBe(120); await fill(input(), '  新的工作记录  '); await click(element, '确认保存')
    await vi.waitFor(async () => {
      await act(async () => {})
      expect(rpc).toHaveBeenCalledWith('topic.category.create', { categoryId: expect.any(String), title: '新的工作记录' }, undefined, fence)
      expect(element.textContent).toContain('操作未确认')
    })
    expect(input().value).toBe('  新的工作记录  ')
    await click(element, '保留草稿并返回'); await click(element, '继续管理草稿'); expect(input().value).toBe('  新的工作记录  ')
    await click(element, '检查操作结果')
    expect(vi.mocked(rpc).mock.calls.filter(call => call[0] === 'topic.category.create')).toHaveLength(1)
  } finally { localStorage.clear() }
})
