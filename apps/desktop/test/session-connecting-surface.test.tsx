const { fixtureEpoch: _reshape_fixtureEpoch } = await vi.hoisted(async () => await import("../../../test/fixture-values.mjs"))
const { fixtureIso: _hygiene_fixtureIso, fixturePath: _hygiene_fixturePath, fixtureTime: _hygiene_fixtureTime } = await vi.hoisted(async () => await import("../scripts/lib/fixture-values.mjs"))
import { initializeSpatialControlFixture } from './helpers/spatial-control-owner-fixture'
// @vitest-environment happy-dom
import { act } from 'react'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
vi.hoisted(() => { vi.stubGlobal('__AGENTMUX_WEB_PREVIEW__', true) })
vi.mock('../src/renderer/src/components/TerminalView', () => ({ TerminalView: () => null }))
vi.mock('../src/renderer/src/components/ActivityView', () => ({ ActivityView: () => null }))
vi.mock('../src/renderer/src/components/AgentSessionComposer', () => ({ AgentSessionComposer: () => <div data-composer="disabled" /> }))
import { AGENTMUX_CONTROL_SCHEMA_VERSION } from '@agentmux/core'
import { createWorkspaceLayout } from '@agentmux/layout'
import { SessionPane } from '../src/renderer/src/components/SessionPane'
import { SessionConnectingSurface } from '../src/renderer/src/components/SessionConnectingSurface'
import { useAppStore } from '../src/renderer/src/store'
import { api } from '../src/renderer/src/lib/api'
import { createWorkbenchTab } from '../src/renderer/src/lib/workbench-tabs'
import { composerConfig, composerDOM, composerSession } from './helpers/composer-dom-fixture'

const dom = composerDOM()
const prompt = '  Review the complete request.\n\nKeep spacing, 中文 and <symbols> intact.\n'
it('retains the mounted original pending Terminal as unknown without starting, recovering or attaching a Run', async () => {
  const tab = createWorkbenchTab('pending-terminal-tab', { regionId: 'pending-terminal-region', kind: 'terminal', phase: 'launching',
    workspaceId: 'workspace', sessionId: 'unconfirmed-creation-slot' })
  useAppStore.setState({ config: composerConfig, sessions: [composerSession('healthy-neighbor')], tabs: { [tab.id]: tab },
    layouts: { workspace: createWorkspaceLayout('original-group', [tab.id]) }, pendingAgentLaunches: {} })
  const start = vi.spyOn(api.sessions, 'launchTerminal'), recover = vi.spyOn(api.sessions, 'recover'), attach = vi.spyOn(api.sessions, 'attach')
  await dom.render(<SessionPane sessionId="unconfirmed-creation-slot" surfaceKind="terminal" visible interactiveResize={false}
    linkOrigin={{ workspaceId: 'workspace', tabGroupId: 'original-group', tabId: tab.id, regionId: 'pending-terminal-region' }} />)
  expect(document.body.textContent).toContain('Terminal creation is unconfirmed')
  expect(document.body.textContent).toContain('original creation request identity')
  expect(document.body.textContent).not.toContain('Waiting for this session to reconnect.')
  expect(document.querySelector('.service-window[data-kind="indeterminate"]')).not.toBeNull()
  expect(useAppStore.getState().tabs[tab.id]).toBe(tab)
  expect(start).not.toHaveBeenCalled(); expect(recover).not.toHaveBeenCalled(); expect(attach).not.toHaveBeenCalled()
})
function pendingFixture(id = 'pending') {
  const tab = createWorkbenchTab('view', { regionId: 'region', kind: 'agent', phase: 'launching', workspaceId: 'workspace', sessionId: id })
  useAppStore.setState({
    config: { ...composerConfig, executors: { ...composerConfig.executors,
      reviewer: { ...composerConfig.executors.codex!, label: 'Code reviewer', avatar: { tint: '#009988', badge: 'shield' } } } },
    sessions: [composerSession('neighbor')], activeWorkspaceId: 'workspace',
    tabs: { view: tab }, layouts: { workspace: createWorkspaceLayout('pane', ['view']) },
    pendingAgentLaunches: { [id]: { events: [], overflowed: false, request: { executorId: 'reviewer', prompt } } }
  })
  return tab
}
function pane(id = 'pending') {
  return <SessionPane sessionId={id} surfaceKind="agent" visible interactiveResize={false}
    linkOrigin={{ workspaceId: 'workspace', tabGroupId: 'pane', tabId: 'view', regionId: 'region' }} />
}
function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (error: Error) => void
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no })
  return { promise, resolve, reject }
}

it('a fresh Terminal request keeps its actual in-flight key while the mounted Region only reports unconfirmed observation', async () => {
  const original = pendingFixture()
  const launcher = createWorkbenchTab(original.id, { kind: 'launcher', regionId: 'region', workspaceId: 'workspace' })
  useAppStore.setState({ tabs: { [launcher.id]: launcher }, activeWorkspaceId: 'workspace', pendingAgentLaunches: {} })
  const pending = deferred<Awaited<ReturnType<typeof api.sessions.launchTerminal>>>()
  const start = vi.spyOn(api.sessions, 'launchTerminal').mockReturnValue(pending.promise)
  const opening = useAppStore.getState().launchTerminal('pane', { tabId: launcher.id, regionId: 'region' })
  const surface = useAppStore.getState().tabs[launcher.id]!.regions.region!
  if (surface.kind !== 'terminal') throw new Error('Expected the original Terminal opening')
  expect(start).toHaveBeenCalledOnce()
  expect(start.mock.calls[0]![0].createOperationId).toEqual(expect.any(String))
  await dom.render(<SessionPane sessionId={surface.sessionId} surfaceKind="terminal" visible interactiveResize={false}
    linkOrigin={{ workspaceId: 'workspace', tabGroupId: 'pane', tabId: launcher.id, regionId: 'region' }} />)
  expect(document.body.textContent).toContain('creation request identity is unconfirmed here')
  expect(document.body.textContent).not.toContain('has no original creation request identity')
  const returned = { ...composerSession('private-terminal-run'), kind: 'terminal' as const, providerId: null,
    control: { kind: 'terminal' as const, hostId: 'local', runId: 'private-terminal-run', run: { runId: 'private-terminal-run' } } }
  await act(async () => { pending.resolve(returned); await opening })
  expect(start).toHaveBeenCalledOnce()
  expect(useAppStore.getState().tabs[launcher.id]!.regions.region).toMatchObject({ kind: 'terminal', phase: 'attached', sessionId: returned.id })
})

it.each(['unknown', 'missing'] as const)('keeps the exact fresh Terminal Region and key after a %s creation receipt without replaying', async (receipt) => {
  const original = pendingFixture()
  const launcher = createWorkbenchTab(original.id, { kind: 'launcher', regionId: 'region', workspaceId: 'workspace' })
  useAppStore.setState({ tabs: { [launcher.id]: launcher }, activeWorkspaceId: 'workspace', pendingAgentLaunches: {} })
  const failure = Object.assign(new Error('Private transport reader ended'), receipt === 'unknown'
    ? { controlFailure: { disposition: 'unknown', confirmedInputBytes: null } } : {})
  const start = vi.spyOn(api.sessions, 'launchTerminal').mockRejectedValue(failure)
  const recover = vi.spyOn(api.sessions, 'recover'), attach = vi.spyOn(api.sessions, 'attach')
  const opening = useAppStore.getState().launchTerminal('pane', { tabId: launcher.id, regionId: 'region' })
  const pendingTab = useAppStore.getState().tabs[launcher.id]!
  const pendingSurface = pendingTab.regions.region!
  if (pendingSurface.kind !== 'terminal') throw new Error('Expected original pending Terminal')
  const result = await opening.catch(error => error)
  const key = start.mock.calls[0]![0].createOperationId
  expect(result).toMatchObject({ createOperationId: key, controlFailure: { disposition: 'unknown' } })
  expect(useAppStore.getState().tabs[launcher.id]).toBe(pendingTab)
  expect(useAppStore.getState().sessions.map(session => session.id)).toEqual(['neighbor'])
  const notices = useAppStore.getState().notificationEvents.filter(event => event.message.includes(key))
  expect(notices).toHaveLength(1)
  expect(notices[0]?.context).toMatchObject({ kind: 'indeterminate', lifecycle: { step: 'launch', regionId: 'region', tabId: launcher.id } })
  await dom.render(<SessionPane sessionId={pendingSurface.sessionId} surfaceKind="terminal" visible interactiveResize={false}
    linkOrigin={{ workspaceId: 'workspace', tabGroupId: 'pane', tabId: launcher.id, regionId: 'region' }} />)
  expect(document.body.textContent).toContain('Terminal creation is unconfirmed')
  expect(document.querySelector('.service-window[data-kind="indeterminate"]')).not.toBeNull()
  expect(start).toHaveBeenCalledOnce(); expect(recover).not.toHaveBeenCalled(); expect(attach).not.toHaveBeenCalled()
})

it('only an exact not_applied Terminal creation receipt returns the original Launcher for configuration repair', async () => {
  const original = pendingFixture()
  const launcher = createWorkbenchTab(original.id, { kind: 'launcher', regionId: 'region', workspaceId: 'workspace' })
  useAppStore.setState({ tabs: { [launcher.id]: launcher }, activeWorkspaceId: 'workspace', pendingAgentLaunches: {} })
  const failure = Object.assign(new Error('Private launch admission refused'), { controlFailure: { disposition: 'not_applied', confirmedInputBytes: 0 } })
  const start = vi.spyOn(api.sessions, 'launchTerminal').mockRejectedValue(failure)
  await expect(useAppStore.getState().launchTerminal('pane', { tabId: launcher.id, regionId: 'region' })).rejects.toBe(failure)
  expect(useAppStore.getState().tabs[launcher.id]!.regions.region).toEqual(launcher.regions.region)
  expect(useAppStore.getState().sessions.map(session => session.id)).toEqual(['neighbor'])
  expect(start).toHaveBeenCalledOnce()
})

it.each(['launcher', 'control'] as const)('captures the exact %s request before native launch settles, independent of new drafts', async (entry) => {
  pendingFixture()
  const launcher = createWorkbenchTab('view', { regionId: 'region', kind: 'launcher', workspaceId: 'workspace' })
  useAppStore.setState({ tabs: { view: launcher }, pendingAgentLaunches: {} })
  if (entry === 'control') await initializeSpatialControlFixture()
  const native = deferred<Awaited<ReturnType<typeof api.sessions.launchAgent>>>()
  const launch = vi.spyOn(api.sessions, 'launchAgent').mockReturnValue(native.promise)
  const operation = entry === 'launcher'
    ? useAppStore.getState().launchAgent('reviewer', prompt, 'pane', { tabId: 'view', regionId: 'region' })
    : useAppStore.getState().executeControl({ schemaVersion: AGENTMUX_CONTROL_SCHEMA_VERSION, requestId: 'loading-proof',
      operation: 'agent.open', content: { kind: 'new-agent', executorId: 'reviewer', prompt },
      destination: { regionId: 'region', split: 'right' }, focus: false })
  const settled = operation.catch(() => undefined)
  try {
    await vi.waitFor(() => expect(launch).toHaveBeenCalledOnce())
    const submitted = launch.mock.calls[0]![0]
    expect(submitted.prompt).toBe(prompt)
    const id = submitted.agentSessionId!
    expect(submitted.createOperationId).toEqual(expect.any(String))
    expect(useAppStore.getState().pendingAgentLaunches[id]?.request).toMatchObject({ executorId: 'reviewer', hostId: 'local', workspacePath: _hygiene_fixturePath("repo"), prompt,
      createOperationId: submitted.createOperationId })
    await dom.render(pane(id))
    await act(async () => useAppStore.setState({ agentComposerDrafts: { [id]: 'not submitted' } }))
    expect(dom.container.querySelector('pre')?.textContent).toBe(prompt)
    expect(dom.container.querySelector('.session-connecting__executor strong')?.textContent).toBe('Code reviewer')
    expect(dom.container.querySelector('.session-connecting__executor .agent-avatar')?.getAttribute('aria-label')).toBe('Code reviewer')
    expect(dom.container.querySelector('.session-connecting__executor .agent-avatar [data-agent-provider="codex"]')).not.toBeNull()
    expect(dom.container.querySelector('.agent-avatar__badge')?.getAttribute('data-avatar-badge')).toBe('shield')
    // A connecting surface has no Runtime status fact yet; it must not borrow a status dot from a
    // neighboring Agent or imply that this process is already running.
    expect(dom.container.querySelector('.session-connecting__executor .agent-avatar .agent-avatar__status')).toBeNull()
  } finally {
    await act(async () => { native.reject(new Error('fixture complete')); await settled })
  }
})

it('lets the shared stage own one heading and renders only meaningful connection content', async () => {
  pendingFixture()
  await dom.render(pane())
  expect([...dom.container.querySelectorAll('.full-page-loading__stage > .surface-state__content > .surface-state__heading > .surface-state__title')].map(node => node.textContent)).toEqual(['Starting your agent'])
  expect(dom.container.querySelector('.full-page-loading__stage > .surface-state__content > .surface-state__heading > .surface-state__title')?.textContent).toBe('Starting your agent')
  expect(dom.container.querySelector('.full-page-loading__detail')).toBeNull()
  expect(dom.container.querySelector('.session-connecting__feedback')).toBeNull()
  expect(dom.container.querySelector('.full-page-loading__eyebrow')).toBeNull()
  expect([...dom.container.querySelectorAll('.session-connecting__eyebrow')].map(node => node.textContent)).toEqual(['Initial prompt'])
  expect(dom.container.querySelector('pre')?.textContent).toBe(prompt)
})

it('copies the entire submitted prompt through the shared clipboard outlet and reports local failure then retry success', async () => {
  pendingFixture()
  const clipboard = vi.spyOn(api.ui, 'writeClipboardText').mockRejectedValueOnce(new Error('clipboard denied')).mockResolvedValue(undefined)
  const report = vi.spyOn(useAppStore.getState(), 'reportError')
  await dom.render(pane())
  await dom.click('[aria-label="Copy initial prompt"]')
  expect(clipboard).toHaveBeenNthCalledWith(1, prompt)
  expect(dom.container.querySelector('[role="alert"]')?.textContent).toContain('clipboard denied')
  expect(dom.container.querySelector('[aria-label="Copy initial prompt"]')?.textContent).not.toBe('Copied')
  expect(dom.container.querySelector('[aria-label="Copy initial prompt"]')?.textContent).toBe('Copy')
  expect(report).not.toHaveBeenCalled()
  await dom.click('[aria-label="Copy initial prompt"]')
  expect(clipboard).toHaveBeenNthCalledWith(2, prompt)
  expect(dom.container.querySelector('[role="alert"]')).toBeNull()
  expect(dom.container.querySelector('[aria-label="Copy initial prompt"]')?.textContent).toBe('Copied')
  expect(dom.container.querySelector('.session-connecting__feedback')).toBeNull()
})

it('keeps late clipboard completion and copied feedback scoped to the original Session', async () => {
  pendingFixture()
  const clipboard = deferred<void>()
  vi.spyOn(api.ui, 'writeClipboardText').mockReturnValue(clipboard.promise)
  await dom.render(pane())
  await dom.click('[aria-label="Copy initial prompt"]')
  expect(dom.container.querySelector<HTMLButtonElement>('[aria-label="Copy initial prompt"]')?.disabled).toBe(true)
  await act(async () => useAppStore.setState((state) => ({ pendingAgentLaunches: { ...state.pendingAgentLaunches,
    second: { events: [], overflowed: false, request: { executorId: 'reviewer', prompt: 'Second request' } } } })))
  await dom.render(pane('second'))
  expect(dom.container.querySelector<HTMLButtonElement>('[aria-label="Copy initial prompt"]')?.disabled).toBe(false)
  await act(async () => clipboard.resolve())
  expect(dom.container.querySelector('[aria-label="Copy initial prompt"]')?.textContent).not.toBe('Copied')
  expect(dom.container.querySelector('pre')?.textContent).toBe('Second request')
})

it('does not invent an Executor or initial prompt for legacy pending and persisted unknown Sessions', async () => {
  const tab = pendingFixture()
  await act(async () => useAppStore.setState({ pendingAgentLaunches: { pending: { events: [], overflowed: false } } }))
  await dom.render(pane())
  expect(dom.container.textContent).toContain('Starting your agent')
  expect(dom.container.textContent).toContain('Executor not yet known')
  expect(dom.container.textContent).toContain('initial prompt is unavailable for this launch')
  expect(dom.container.querySelector('.full-page-loading__detail')).toBeNull()
  expect(dom.container.querySelector('[aria-label="Copy initial prompt"]')).toBeNull()
  await act(async () => useAppStore.setState({ pendingAgentLaunches: {} }))
  await dom.render(pane())
  expect(dom.container.textContent).toContain('Connecting to this session')
  expect(dom.container.querySelector('.full-page-loading__detail')?.textContent).toBe('Waiting for this session to reconnect.')
  expect(dom.container.textContent).toContain('Recap source is unconfirmed.')
  expect(dom.container.querySelector('[aria-label="Initial prompt"]')).toBeNull()
  expect(useAppStore.getState().tabs.view).toEqual(tab)
  expect(useAppStore.getState().layouts.workspace).toEqual(createWorkspaceLayout('pane', ['view']))
})

it('uses only the matching recovery candidate identity, never a neighbor or editable draft', async () => {
  pendingFixture()
  const session = composerSession('pending')
  await act(async () => useAppStore.setState({ pendingAgentLaunches: {}, recoveryCandidates: [{
    agentSessionId: 'pending', executorId: 'reviewer', providerId: 'codex', hostId: 'local', workspacePath: _hygiene_fixturePath("repo"),
    label: 'Saved agent', createdAt: _reshape_fixtureEpoch(0, 0, 1), updatedAt: _reshape_fixtureEpoch(0, 0, 2), capabilities: session.capabilities, run: session.control.run
  }], agentComposerDrafts: { pending: 'not the original request' } }))
  await dom.render(pane())
  expect(dom.container.textContent).toContain('Connecting to this session')
  expect(dom.container.querySelector('.full-page-loading__detail')?.textContent).toBe('Waiting for this session to reconnect.')
  expect(dom.container.textContent).toContain('Code reviewer')
  expect(dom.container.querySelector('pre')).toBeNull()
  await dom.render(pane('other-unknown'))
  expect(dom.container.textContent).toContain('Executor not yet known')
  expect(dom.container.textContent).not.toContain('Code reviewer')
})

it('passes the actual recovery Host and SID through the production Pane into one shared context read', async () => {
  const tab = pendingFixture('pending')
  const saved = composerSession('pending')
  useAppStore.setState({ pendingAgentLaunches: {}, recoveryCandidates: [{
    agentSessionId: 'pending', executorId: 'reviewer', providerId: 'codex', hostId: 'remote-original',
    workspacePath: _hygiene_fixturePath("original"), label: 'Saved agent', createdAt: _reshape_fixtureEpoch(0, 0, 1), updatedAt: Date.now(),
    capabilities: saved.capabilities, run: saved.control.run
  }], agentComposerDrafts: { pending: 'Preserve my unsent draft' }, timelines: {} })
  const read = vi.spyOn(api.sessions, 'historyPage').mockResolvedValue({ agentSessionId: 'pending',
    source: { providerId: 'codex', nativeSessionId: 'original-native' }, nextCursor: null,
    items: [{ id: 'reply', kind: 'assistant-message', startedAt: _hygiene_fixtureTime(-67225600000),
      contentParts: [{ kind: 'text', text: 'The original work is ready to continue.' }] }] })
  await dom.render(pane())
  expect(read).toHaveBeenCalledExactlyOnceWith({ hostId: 'remote-original', agentSessionId: 'pending' }, { limit: 6 })
  expect(dom.container.textContent).toContain('The original work is ready to continue.')
  expect(dom.container.textContent).toContain('1 saved record')
  expect(dom.container.querySelector('time')?.dateTime).toBe(_hygiene_fixtureIso(-67225600000))
  expect(dom.container.querySelector('[aria-label="Initial prompt"]')).toBeNull()
  expect(dom.draft('pending')).toBe('Preserve my unsent draft')
  expect(useAppStore.getState().tabs.view).toEqual(tab)
  expect(useAppStore.getState().layouts.workspace).toEqual(createWorkspaceLayout('pane', ['view']))
})

it('distinguishes an intentionally empty prompt and keeps terminal loading free of Agent claims', async () => {
  await dom.render(<SessionConnectingSurface phase="launch" surfaceKind="agent" request={{ executorId: 'removed-executor' }} />)
  expect(dom.container.textContent).toContain('removed-executor')
  expect(dom.container.textContent).toContain('No initial prompt was submitted.')
  expect(dom.container.querySelector('button')).toBeNull()
  await dom.render(<SessionConnectingSurface phase="connect" surfaceKind="terminal" />)
  expect(dom.container.textContent).toContain('Terminal')
  expect(dom.container.querySelector('[aria-label="Initial prompt"]')).toBeNull()
})

it('keeps reduced motion and readable prompt constraints on the actual imported stylesheet', () => {
  const styles = readFileSync(join(import.meta.dirname, '../src/renderer/src/styles/session-connecting.css'), 'utf8')
  const index = readFileSync(join(import.meta.dirname, '../src/renderer/src/styles/index.css'), 'utf8')
  expect(index).toContain("@import './session-connecting.css'")
  // 这里曾经还有一条 `prefers-reduced-motion` 断言。它守的是这张面自己那套扫描切片，而那套
  // 舞台已经整体归还给 `FullPageLoadingSurface`（见 session-connecting.css 头部）——动效不在
  // 这个文件里了，判据也就不该钉在这个文件上。同一件事下面那个 it 已经在**动效真正所在的**
  // full-page-loading.css 上守着（背景画面与活动信号），这里再写一遍只会
  // 让规则搬家时红在错误的位置（记忆 test-pins-a-filename-the-rule-can-leave）。
  const start = styles.indexOf('.session-connecting__prompt pre {')
  const end = styles.indexOf('}', start)
  expect(start).toBeGreaterThan(-1); expect(end).toBeGreaterThan(start)
  const promptStyle = styles.slice(start, end)
  expect(promptStyle).toContain('white-space: pre-wrap')
  expect(promptStyle).toContain('overflow-wrap: anywhere')
  expect(promptStyle).toContain('user-select: text')
})

it('keeps both state stages full-Region and gives Terminal recovery the shared static frame', () => {
  const styles = readFileSync(join(import.meta.dirname, '../src/renderer/src/styles/full-page-loading.css'), 'utf8')
  expect(styles.length).toBeGreaterThan(0)
  expect(styles).toContain('.full-page-loading--region')
  const regionRules = Array.from(styles.matchAll(/([^{}]+)\{([^{}]*)\}/g))
    .filter(([, selector]) => selector!.includes('.full-page-loading--region'))
  expect(regionRules.length).toBeGreaterThan(0)
  expect(regionRules.map(([, , declarations]) => declarations).join('\n')).not.toMatch(/animation:\s*[^;]+\binfinite\b/)
  expect(styles).toMatch(/@media\s*\(prefers-reduced-motion:\s*reduce\)[\s\S]*?animation:\s*none/)
  expect(styles).toMatch(/@media\s*\(prefers-reduced-motion:\s*reduce\)[\s\S]*?\.full-page-loading__art\s*\{\s*transform: none; transition: none;/)
})
