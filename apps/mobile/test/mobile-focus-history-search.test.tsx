import { act } from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import type { AgentMuxSearchInput } from '@agentmux/core/search'
import { createAgentMuxSearchReader } from '../../../packages/core/src/search-reader'
import { fixtureEpoch } from '../../../test/fixture-values.mjs'
import { MobileSpatialNavigation } from '../src/navigation/MobileSpatialNavigation'
import { button, click, deferred, fixture, mount, mounted } from './conversation-fixture'

afterEach(async () => {
  for (const view of mounted.splice(0)) { await act(async () => view.root.unmount()); view.element.remove() }
})

function source({ paged = false, sourceHostId = 'host-original', extra = 0 } = {}) {
  const f = fixture(), open = vi.fn()
  const catalog = { spaces: [], tabs: [], zones: [], bindings: [], regions: [], locations: [],
    agentPresentation: ['session-original', 'other'].map((agentSessionId, index) => ({ agentSessionId, hostId: 'local',
      name: index ? '排版' : '标注', project: '原项目', providerId: 'codex', group: 'working', state: 'working', detail: '', recap: null })) }
  const reader = createAgentMuxSearchReader({
    metadata: async () => { throw Error('Titles belong to the existing directory') },
    sources: async () => ({ sources: [
      { hostId: 'local', agentSessionId: 'session-original', sourceHostId, source: 'captured' },
      { hostId: 'remote', agentSessionId: 'session-original', sourceHostId: 'remote-source', source: 'captured' },
      { hostId: 'local', agentSessionId: 'other', sourceHostId: 'host-original', source: 'native',
        nativeSource: { providerId: 'codex', nativeSessionId: 'native-original' } },
      ...Array.from({ length: extra }, (_, index) => ({ hostId: 'local', agentSessionId: 'extra-' + index,
        sourceHostId: 'host-original', source: 'captured' as const }))
    ], issues: [{ source: 'native', code: 'READ_FAILED', message: '缺少一份原生记录', recovery: '可重试' }] }),
    history: async ({ hostId, agentSessionId, source, query, maxBytes, scanLimit }) => {
      const time = fixtureEpoch(0, 0, 1), content = hostId === 'remote' ? '外部' + query : '核对' + query
      return { hostId, agentSessionId, source, order: 'newest-first', revision: '1'.repeat(64), kind: 'text',
        scan: { examined: paged ? scanLimit! : 1, complete: true }, nextCursor: null, availability: 'available', budgetBytes: maxBytes!,
        ...(source === 'native' ? { nativeSource: { providerId: 'codex', nativeSessionId: 'native-original' } } : {}),
        items: [{ kind: 'item', item: source === 'native'
          ? { id: 'match', kind: 'assistant-message', startedAt: time, contentParts: [{ kind: 'text', text: '原生' + query }] }
          : { id: 'match', agentSessionId, kind: 'user_message', source: 'user', status: 'complete', title: 'Prompt',
            content, authorHuman: true, createdAt: time, updatedAt: time } }] }
    }
  })
  const search = vi.fn((input: AgentMuxSearchInput) => reader.read(input, {}))
  const rpc = vi.fn().mockImplementation(async (method, input) => method === 'app.search' ? search(input) : { catalog })
  f.client.forwardRpc = rpc
  const surface = (visible = true) => <MobileSpatialNavigation home="focus" client={f.client} connected
    focusVisible={visible} openSession={vi.fn()} openFocusSession={open} />
  return { ...f, surface, open, search, rpc }
}

async function typeQuery(root: HTMLElement, value: string) {
  const input = root.querySelector<HTMLInputElement>('input[aria-label="查找"]')!
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
  return input
}

it('searches history only on request and opens a matching original Session without aliasing a remote SID', async () => {
  const f = source(), view = await mount(f.surface())
  const field = await typeQuery(view.element, '  原项目  ')
  expect(f.search).not.toHaveBeenCalled()
  await click(button(view.element, '搜索会话正文'))
  await act(async () => { await vi.waitFor(() => expect(f.search).toHaveBeenCalledOnce()) })
  expect(view.element.textContent).toContain('原生原项目')
  expect(f.search).toHaveBeenCalledExactlyOnceWith({ mode: 'history', query: '原项目', limit: 12, scanLimit: 1600 })
  expect(view.element.textContent).toContain('1 个来源未能读取')
  const hits = [...view.element.querySelectorAll('.mobile-focus-history article')]
  expect(hits).toHaveLength(3)
  expect(hits[0]?.textContent).toContain('核对原项目')
  expect(hits[1]?.textContent).toContain('外部原项目')
  expect(hits[1]?.querySelector('button')).toBeNull()
  expect(hits[0]?.querySelector('pre')).toBeNull()
  await act(async () => {
    const record = hits[0]!.querySelector('details')!
    record.open = true
    record.dispatchEvent(new Event('toggle'))
  })
  expect(hits[0]?.querySelector('pre')?.textContent).toBe('核对原项目')
  expect(hits[0]?.textContent?.match(/核对原项目/g)).toHaveLength(1)
  await click(button(view.element, '打开对话 · 排版'))
  expect(f.open).toHaveBeenCalledExactlyOnceWith('other', expect.objectContaining({ name: '排版' }), undefined, expect.any(HTMLButtonElement))
  await view.render(f.surface(false))
  await view.render(f.surface())
  expect(field.value).toBe('  原项目  ')
  expect(view.element.textContent).toContain('核对原项目')
  expect(f.search).toHaveBeenCalledOnce()
  expect(f.submit).not.toHaveBeenCalled()
  expect(f.respond).not.toHaveBeenCalled()
})

it('continues the original search cursor, retaining earlier hits and rejecting a mismatched local source', async () => {
  const f = source({ paged: true, sourceHostId: 'another-owner' }), view = await mount(f.surface())
  const field = await typeQuery(view.element, '分页')
  await act(async () => { field.form!.requestSubmit() })
  await act(async () => { await vi.waitFor(() => expect(f.search).toHaveBeenCalledOnce()) })
  expect(view.element.textContent).toContain('核对分页')
  expect(view.element.textContent).not.toContain('原生分页')
  expect(view.element.querySelector('.mobile-focus-history article button')).toBeNull()
  await click(button(view.element, '继续查找 · 还剩 2 个来源'))
  expect(f.search).toHaveBeenLastCalledWith(expect.objectContaining({ query: '分页', cursor: expect.any(String) }))
  expect(view.element.querySelectorAll('.mobile-focus-history article')).toHaveLength(3)
  expect(view.element.textContent).toContain('核对分页')
  expect(view.element.textContent).toContain('原生分页')
  expect(view.element.textContent).toContain('1 个来源未能读取')
  expect(view.element.textContent).not.toContain('继续查找')
})

it('cancels only the history read, dropping its late reply even with the same query and directory', async () => {
  const f = source(), view = await mount(f.surface()), blocked = deferred<void>()
  const real = f.search.getMockImplementation()!
  f.search.mockImplementationOnce(async input => { await blocked.promise; return real(input) })
  const field = await typeQuery(view.element, '标注')
  await click(button(view.element, '搜索会话正文'))
  await act(async () => { await vi.waitFor(() => expect(f.search).toHaveBeenCalledOnce()) })
  await click(button(view.element, '取消'))
  expect(f.rpc.mock.calls.find(([method]) => method === 'app.search')![2].signal.aborted).toBe(true)
  expect(f.rpc.mock.calls.find(([method]) => method === 'space.ls')![2].signal.aborted).toBe(false)
  await act(async () => blocked.resolve())
  expect(view.element.querySelector('.mobile-focus-history')).toBeNull()
  expect(field.value).toBe('标注')
  expect(f.search).toHaveBeenCalledOnce()
})

it('keeps only a bounded window across explicit pages, without loading older history on typing or expanding', async () => {
  const f = source({ extra: 37 }), view = await mount(f.surface())
  await typeQuery(view.element, '标注')
  expect(f.search).not.toHaveBeenCalled()
  await click(button(view.element, '搜索会话正文'))
  await act(async () => { await vi.waitFor(() => expect(f.search).toHaveBeenCalledOnce()) })
  for (const remaining of [33, 25, 17, 9, 1]) await click(button(view.element, '继续查找 · 还剩 ' + remaining + ' 个来源'))
  expect(f.search).toHaveBeenCalledTimes(6)
  expect(view.element.querySelectorAll('.mobile-focus-history article')).toHaveLength(36)
  expect(view.element.textContent).toContain('仅显示后 36 条')
  expect(view.element.textContent).not.toContain('原生标注')
  expect(view.element.querySelector('.mobile-agent-row__open')?.textContent).toContain('标注')
  await click(button(view.element, '收起正文结果'))
  expect(view.element.querySelector('.mobile-focus-history')).toBeNull()
})

it('retains title navigation on a stalled read and drops late matches on query and connection changes', async () => {
  const f = source(), view = await mount(f.surface()), blocked = deferred<void>()
  const real = f.search.getMockImplementation()!
  f.search.mockImplementationOnce(async input => { await blocked.promise; return real(input) })
  await typeQuery(view.element, '标注')
  await click(button(view.element, '搜索会话正文'))
  await vi.waitFor(() => expect(f.search).toHaveBeenCalledOnce())
  const signal = f.rpc.mock.calls.find(([method]) => method === 'app.search')![2].signal
  await click(view.element.querySelector('.mobile-agent-row__open')!)
  expect(f.open.mock.calls[0]?.[0]).toBe('session-original')
  await typeQuery(view.element, '排版')
  expect(signal.aborted).toBe(true)
  await act(async () => blocked.resolve())
  expect(view.element.textContent).not.toContain('核对标注')
  f.search.mockRejectedValueOnce(new Error('历史连接中断'))
  await click(button(view.element, '搜索会话正文'))
  expect(view.element.textContent).toContain('历史连接中断')
  expect(view.element.querySelector('.mobile-agent-row__open')?.textContent).toContain('排版')
  await click(button(view.element, '搜索会话正文'))
  expect(view.element.textContent).toContain('核对排版')
  await view.render(source().surface())
  expect(view.element.textContent).not.toContain('核对排版')
})
