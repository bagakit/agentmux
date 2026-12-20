import { renderAgentMuxMessageReferences } from '@agentmux/core/agent-message-render'
import type { DurableAgentMuxMessage } from '@agentmux/core'
import { act, useLayoutEffect } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { agentLocationKey } from '../src/navigation/mobile-agent-locations'
import { useMobileAttentionCatalog } from '../src/navigation/use-mobile-attention-catalog'
import { MobilePrimaryNavigation } from '../src/navigation/MobilePrimaryNavigation'
import { MobileApp } from '../src/MobileApp'
import { createBrowserPlatform } from '../src/platform/browser'
import { emptyDeviceWorkface, getDeviceWorkface } from '../src/recovery/device-workface'
import { saveMobileHome } from '../src/navigation/home-preference'
import type { MobileAgentPresentation } from '../src/navigation/mobile-agent-status'
import { button, click, fixture, mount, mounted, waitForElement } from './conversation-fixture'
import { openPrimary } from './mobile-root-navigation'

const row: MobileAgentPresentation = { agentSessionId: 'peer', name: '等待中的工作', project: '项目', detail: '', group: 'attention', state: 'waiting', stateMark: 'attention', providerId: 'codex', recap: null }
const catalog = () => ({ spaces: [], zones: [], tabs: [], regions: [], locations: [], bindings: [], agentPresentation: [structuredClone(row)] })
const connection = { state: 'connected' as const, message: '已连接' }
/** Invoke the original effect's timer callback; module loading and all other browser work stay real. */
function intervals() {
  let id = 0
  const active = new Map<number, { ms: number; run(): void }>()
  vi.spyOn(globalThis, 'setInterval').mockImplementation(((run: () => void, ms: number) => {
    active.set(++id, { ms, run }); return id
  }) as typeof setInterval)
  vi.spyOn(globalThis, 'clearInterval').mockImplementation(handle => { active.delete(Number(handle)) })
  return { tick: async (ms: number) => act(async () => {
    for (const [key, entry] of [...active]) if (active.has(key) && entry.ms === ms) entry.run()
  }) }
}
beforeEach(async () => { window.history.replaceState(null, ''); localStorage.clear(); await getDeviceWorkface().replaceBackup(emptyDeviceWorkface()) })
afterEach(async () => {
  vi.useRealTimers()
  for (const view of mounted.splice(0)) { await act(async () => view.root.unmount()); view.element.remove() }
  document.body.replaceChildren(); vi.restoreAllMocks()
})

describe('the shell attention reader', () => {
  it('keeps the real Focus badge unknown until the first and replacement clients confirm their own counts', async () => {
    const first = fixture(), replacement = fixture()
    let confirmFirst!: (value: { catalog: ReturnType<typeof catalog> }) => void
    let confirmReplacement!: (value: { catalog: ReturnType<typeof catalog> }) => void
    first.client.forwardRpc = vi.fn(() => new Promise(resolve => { confirmFirst = resolve })) as typeof first.client.forwardRpc
    replacement.client.forwardRpc = vi.fn(() => new Promise(resolve => { confirmReplacement = resolve })) as typeof replacement.client.forwardRpc
    function Reader({ client }: { client: typeof first.client }) {
      const state = useMobileAttentionCatalog(client, true, false)
      return <div data-peer-name={state.names.get(agentLocationKey('local', 'peer'))}>
        <MobilePrimaryNavigation current="focus" onSelect={() => {}} needsYou={state.items.length} needsYouUnconfirmed={state.unconfirmed} />
      </div>
    }
    const view = await mount(<Reader client={first.client} />)
    const badge = () => view.element.querySelector('[data-workface="focus"] .mobile-tab-badge')
    expect(badge()?.textContent).toBe('?')
    expect(badge()?.hasAttribute('data-count')).toBe(false)
    await act(async () => confirmFirst({ catalog: { ...catalog(), agentPresentation: [{ ...row, hostId: 'local' }] } }))
    expect(badge()?.textContent).toBe('1')
    expect(view.element.querySelector('[data-peer-name]')?.getAttribute('data-peer-name')).toBe(row.name)
    await view.render(<Reader client={replacement.client} />)
    expect(view.element.querySelector('[data-peer-name]')).toBeNull()
    expect(badge()?.textContent).toBe('?')
    expect(badge()?.hasAttribute('data-count')).toBe(false)
    await act(async () => confirmReplacement({ catalog: { ...catalog(), agentPresentation: [] } }))
    expect(badge()).toBeNull()
    expect(first.submit).not.toHaveBeenCalled(); expect(replacement.submit).not.toHaveBeenCalled()
    expect(first.respond).not.toHaveBeenCalled(); expect(replacement.respond).not.toHaveBeenCalled()
  })

  it('does not commit another render when the typed membership is unchanged, including changed unrelated rows', async () => {
    const f = fixture(), timer = intervals(); let commits = 0, unrelated = 0
    f.client.forwardRpc = vi.fn().mockImplementation(async () => ({ catalog: { ...catalog(), agentPresentation: [row,
      { ...row, agentSessionId: 'other', group: 'working', state: 'working', stateMark: 'working', recap: { text: String(unrelated++), source: 'native-hook' } }] } }))
    function Reader() {
      const state = useMobileAttentionCatalog(f.client, true, false)
      useLayoutEffect(() => { commits++ })
      return <output>{state.items.length}</output>
    }
    const view = await mount(<Reader />)
    expect(view.element.textContent).toBe('1')
    const before = commits
    await timer.tick(15_000); await timer.tick(15_000)
    expect(f.client.forwardRpc).toHaveBeenCalledTimes(3)
    expect(commits).toBe(before)
  })

  it('uses the remaining polling interval on leaving Focus, without delaying foreground, explicit, failed or changed-owner reads', async () => {
    vi.useFakeTimers({ toFake: ['performance', 'setInterval', 'clearInterval', 'setTimeout', 'clearTimeout'] })
    const f = fixture(), read = vi.fn(async () => ({ catalog: catalog() }))
    f.client.forwardRpc = read as unknown as typeof f.client.forwardRpc
    let state!: ReturnType<typeof useMobileAttentionCatalog>
    function Reader({ focus }: { focus: boolean }) {
      state = useMobileAttentionCatalog(f.client, true, focus, focus)
      return <output>{state.names.size}</output>
    }
    const view = await mount(<Reader focus />)
    const publish = async (issue: string | null = null) => act(async () => state.publish(f.client, issue ? undefined : [row], issue))
    const tick = async (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms) })
    await publish()
    await tick(4_000)
    await view.render(<Reader focus={false} />)
    await tick(10_999)
    expect(read).not.toHaveBeenCalled()
    await tick(1)
    expect(read).toHaveBeenCalledOnce()
    await tick(15_000)
    expect(read).toHaveBeenCalledTimes(2)
    await view.render(<Reader focus />)
    await publish()
    await view.render(<Reader focus={false} />)
    await act(async () => { document.dispatchEvent(new Event('visibilitychange')) })
    expect(read).toHaveBeenCalledTimes(3)
    await act(async () => state.refresh())
    expect(read).toHaveBeenCalledTimes(4)
    await view.render(<Reader focus />)
    await publish('catalog unavailable')
    await view.render(<Reader focus={false} />)
    expect(read).toHaveBeenCalledTimes(5)
    await view.render(<Reader focus />)
    await publish()
    await tick(15_001)
    await view.render(<Reader focus={false} />)
    expect(read).toHaveBeenCalledTimes(6)
    await view.render(<Reader focus />)
    await publish()
    f.client.runtimeOwnerIdentity = () => ({ runtimeId: 'replacement-runtime' })
    await view.render(<Reader focus={false} />)
    expect(read).toHaveBeenCalledTimes(7)
  })

  it('retains the last membership as unconfirmed on failure and disconnect, then uses the same read-only recovery', async () => {
    const f = fixture(), timer = intervals(); let fails = false, state!: ReturnType<typeof useMobileAttentionCatalog>
    f.client.forwardRpc = vi.fn().mockImplementation(async () => { if (fails) throw Error('original attention read failed'); return { catalog: catalog() } })
    function Reader({ active = true }: { active?: boolean }) {
      state = useMobileAttentionCatalog(f.client, active, false)
      return <output data-unconfirmed={state.unconfirmed}>{state.items.map(item => item.agentSessionId).join(',')}</output>
    }
    const view = await mount(<Reader />)
    expect(state.unconfirmed).toBe(false)
    fails = true
    await timer.tick(15_000)
    expect(state.items).toEqual([{ agentSessionId: 'peer', reason: 'waiting' }])
    expect(state.unconfirmed).toBe(true); expect(state.issue).toBe('original attention read failed')
    fails = false
    await act(async () => state.refresh())
    expect(state.unconfirmed).toBe(false); expect(state.issue).toBeNull()
    await view.render(<Reader active={false} />)
    expect(state.unconfirmed).toBe(true); expect(view.element.textContent).toBe('peer')
    const reads = vi.mocked(f.client.forwardRpc!).mock.calls.length
    await timer.tick(15_000)
    expect(f.client.forwardRpc).toHaveBeenCalledTimes(reads)
    expect(f.submit).not.toHaveBeenCalled(); expect(f.respond).not.toHaveBeenCalled()
  })
})

describe('actual MobileApp attention consumers', () => {
  it('names each original Inbox sender from the same Host directory and keeps foreign or unknown sources distinct', async () => {
    const f = fixture(), timer = intervals(), recipient = 'peer', hostId = 'local'
    for (const id of [recipient, 'other']) f.sessions.set(id, { ...f.sessions.get(id)!, hostId })
    let name = '图标设计'
    const presentations = () => [row, ...[
      { hostId, agentSessionId: 'other', name }, { hostId: 'remote-host', agentSessionId: 'other', name: '异地同名' },
      { hostId, agentSessionId: 'historical', name: '历史发件人' }, { agentSessionId: 'missing', name: '未注明 Host' }
    ].map(original => ({ ...row, ...original, group: 'idle', state: 'idle', stateMark: 'idle' as const }))]
    f.client.forwardRpc = vi.fn().mockImplementation(async method => {
      if (method === 'space.ls') return { catalog: { ...catalog(), agentPresentation: presentations() } }
      if (method === 'app.snapshot') return { agents: [], workspaces: [], projects: [], executors: [], unavailable: [] }
      return { goals: [], categories: [], topics: [], unavailable: [] }
    })
    const letters = [
      ['first-letter', 'other', 'original-runtime'], ['foreign-letter', 'other', 'another-runtime'],
      ['old-letter', 'historical', undefined], ['unknown-letter', 'missing', undefined]
    ] as const
    const messages = new Map<string, DurableAgentMuxMessage>(letters.map(([messageId, senderSessionId, runtime], index) => [messageId, {
      sequence: index + 1, delivery: { state: 'queued', at: 1 }, envelope: { schema: 'agentmux.a2a.v1', messageId, operationId: 'op-' + messageId,
        sender: { kind: 'agent-session', agentSessionId: senderSessionId }, senderSessionId, senderRunId: 'sender-run', ...(runtime ? { senderRuntimeId: runtime } : {}),
        recipient: { kind: 'agent-session', agentSessionId: recipient }, recipientSessionId: recipient, recipientRunId: 'run-peer', createdAt: 1,
        threadId: 'thread', correlationId: 'thread', replyTo: null, workspaceId: null, body: '信件正文 ' + messageId }
    }]))
    f.client.readMessage = vi.fn(async ({ messageId }) => messages.get(messageId) ?? null)
    const submissionId = 'original-notice'
    f.setTimeline({ agentSessionId: recipient, revision: 1, items: [{ id: 'system-context:' + submissionId, agentSessionId: recipient, kind: 'system_message',
      source: 'agentmux', status: 'complete', title: 'AgentMux context', content: renderAgentMuxMessageReferences(letters.map(([messageId, senderSessionId]) => ({ messageId, senderSessionId }))),
      a2aNotificationId: submissionId, inputRef: { kind: 'prompt', agentSessionId: recipient, expectedRun: { runId: 'run-peer' }, submissionId }, createdAt: 1, updatedAt: 1 }] })
    await getDeviceWorkface().updatePresentation({ selectedSessionId: recipient, hostUrl: '', panel: 'conversation' },
      { primary: 'focus', showSession: true, showGoalWork: false, identity: null, profile: null })
    const view = await mount(<MobileApp restoreWorkface client={f.client} connection={connection} platform={createBrowserPlatform()} />)
    await waitForElement(view.element, '[data-a2a-original-message-id="unknown-letter"] .log-turn__who')
    const byline = (id: string) => view.element.querySelector(`[data-a2a-original-message-id="${id}"] .log-turn__who`)?.textContent
    expect(byline('first-letter')).toBe('图标设计')
    expect(byline('foreign-letter')).toBe('Agent')
    expect(byline('old-letter')).toBe('历史发件人')
    expect(byline('unknown-letter')).toBe('Agent')
    expect(view.element.querySelector('[data-a2a-original-message-id="foreign-letter"] .log-turn__sender-id code')?.textContent).toBe('other')
    name = '图标复核'
    await timer.tick(15_000)
    expect(byline('first-letter')).toBe('图标复核')
    expect(f.client.readMessage).toHaveBeenCalledTimes(4)
    expect(f.submit).not.toHaveBeenCalled()
  })

  it.each(['mote', 'space'] as const)('uses just the visible %s directory reader for the root catalog', async home => {
    const f = fixture(), timer = intervals()
    const read = vi.fn()
    f.client.forwardRpc = vi.fn().mockImplementation(async (method, params) => {
      if (method === 'space.ls') { if (JSON.stringify(params.target) === '{}') read(); return { catalog: catalog() } }
      if (method === 'app.snapshot') return { agents: [], workspaces: [], projects: [], executors: [], unavailable: [] }
      return { goals: [], categories: [], topics: [], unavailable: [] }
    })
    saveMobileHome(home)
    const view = await mount(<MobileApp client={f.client} connection={connection} platform={createBrowserPlatform()} />)
    await openPrimary(view.element, home === 'mote' ? 'Mote' : 'Space')
    await waitForElement(view.element, '.mobile-spatial-panel')
    const before = read.mock.calls.length
    await timer.tick(10_000); await timer.tick(15_000)
    expect(read).toHaveBeenCalledTimes(before + 1)
    expect(f.submit).not.toHaveBeenCalled(); expect(f.respond).not.toHaveBeenCalled()
  })

  it('marks the actual Focus and back badges unconfirmed and preserves the exact failure behind a retry', async () => {
    const f = fixture(), timer = intervals(); let fails = false
    f.client.forwardRpc = vi.fn().mockImplementation(async (method: string) => {
      if (method === 'space.ls') { if (fails) throw Error('original attention source lost'); return { catalog: catalog() } }
      if (method === 'app.snapshot') return { agents: [], workspaces: [], projects: [], executors: [], unavailable: [] }
      return { goals: [], categories: [], topics: [], unavailable: [] }
    })
    saveMobileHome('focus')
    const view = await mount(<MobileApp client={f.client} connection={connection} platform={createBrowserPlatform()} />)
    await openPrimary(view.element, 'Focus')
    const ticket = await waitForElement<HTMLButtonElement>(view.element, '.mobile-needs-you-ticket')
    fails = true
    // The visible Focus directory owns the root catalog read here and pauses the shell reader.
    await timer.tick(10_000)
    const focus = view.element.querySelector<HTMLButtonElement>('[data-workface="focus"]')!
    expect(focus.getAttribute('aria-description')).toContain('数量尚未确认')
    expect(focus.querySelector('.mobile-tab-badge')?.textContent).toBe('?')
    expect(focus.querySelector('.mobile-tab-badge')?.hasAttribute('data-count')).toBe(false)
    // The unconfirmed list keeps its last membership, so the original ticket still opens its Session.
    await click(ticket)
    await waitForElement(view.element, '.mobile-session-origin')
    expect(view.element.querySelector('[data-workface="focus"]')).toBeNull()
    expect(view.element.querySelector('.mobile-session-origin')?.getAttribute('aria-description')).toContain('尚未确认')
    expect(view.element.querySelector('.mobile-back-badge')?.textContent).toBe('?')
    const originalEditor = view.element.querySelector('[contenteditable="true"]')
    expect(view.element.textContent).not.toContain('original attention source lost')
    await click(button(view.element, '需要你列表尚未确认，查看原因和恢复操作'))
    expect(document.querySelector('.mobile-attention-details')?.textContent).toContain('original attention source lost')
    await click(button(document.body, '关闭需要你列表信息'))
    expect(view.element.querySelector('[contenteditable="true"]')).toBe(originalEditor)
    await click(button(view.element, '需要你列表尚未确认，查看原因和恢复操作'))
    fails = false
    await click(button(document.body, '重新读取需要你列表'))
    expect(document.querySelector('.mobile-attention-details')).toBeNull()
    // The open Session is the only one waiting, so back carries no count; the root tab counts it again.
    expect(view.element.querySelector('.mobile-back-badge')).toBeNull()
    await click(button(view.element, '返回 Focus'))
    expect(view.element.querySelector('[data-workface="focus"] .mobile-tab-badge')?.textContent).toBe('1')
    expect(f.submit).not.toHaveBeenCalled(); expect(f.respond).not.toHaveBeenCalled()
  })
})
