import { readDeviceWorkface } from './read-device-workface'
import { fixturePath } from '../../../test/fixture-values.mjs'
import { act } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { parseAgentMuxMessagePrefix } from '../../../packages/core/src/agent-message-render'
import { AgentMuxClient } from '../../../packages/core/src/client'
import { AgentProviderRegistry, defineAgentProvider } from '../../../packages/core/src/agent-provider'
import { AgentMuxFileAgentSessionStore } from '../../../packages/core/src/agent-session-store'
import { AgentMuxHostedRuntimeService } from '../../../packages/core/src/hosted-runtime-service'
import { connectHostedAgentMux } from '../../../packages/core/src/hosted-client'
import { AgentTerminalScreen } from '../../../packages/core/src/agent-terminal-screen'
import { AgentMuxError } from '../../../packages/core/src/errors'
import { postureControlDigest, type PostureReceipt } from '../../../packages/core/src/agent-posture'
import type { AgentInputSubmissionReceipt } from '../../../packages/core/src/agent-input-wait'
import type { AgentPromptExecutionEvidence } from '../../../packages/core/src/types'
import type { AgentScreenEvidenceStore } from '../../../packages/core/src/screen-evidence'
import type { AgentMuxHostedRpcPort } from '../../../packages/core/src/hosted-client-contract'
import { hostedTestOwner } from '../../../packages/core/test/helpers/hosted-runtime-port'
import { MobileConversationSurface } from '../src/conversation/MobileConversationSurface'
import { createBrowserPlatform } from '../src/platform/browser'
import { DEVICE_WORKFACE_KEY, DeviceWorkfaceStore, emptyDeviceWorkface, getDeviceWorkface } from '../src/recovery/device-workface'
import { button, click, deferred, editor, fixture, mount, mounted, paste, plainEnter, waitForElement } from './conversation-fixture'
import { activityStatus } from './activity-status-fixture'

const connected = { state: 'connected' as const, message: '已连接原 Host' }
const platform = () => createBrowserPlatform({ clipboard: { writeText: vi.fn().mockResolvedValue(undefined) } })
beforeEach(async () => { localStorage.clear(); await getDeviceWorkface().replaceBackup(emptyDeviceWorkface()) })
const disposers: Array<() => Promise<void>> = []
afterEach(async () => {
  vi.unstubAllGlobals()
  for (const item of mounted.splice(0)) { await act(async () => item.root.unmount()); item.element.remove() }
  for (const dispose of disposers.splice(0)) await dispose()
  vi.unstubAllEnvs()
})

/** Only the private ctxmux transport is synthetic. SDK, service, provider wrapper,
 * Core admission, original Run byte receipts and persisted Session owner are real. */
async function hostedFixture(protocol: 'ordinary' | 'interrupt' | 'stale-advertisement', interrupt = '\x1b', working = true) {
  const root = await mkdtemp(join(tmpdir(), 'amx-mobile-send-'))
  vi.stubEnv('AGENTMUX_RUNTIME_DIRECTORY', join(root, 'runtime'))
  vi.stubEnv('AGENTMUX_STATE_DIRECTORY', join(root, 'state'))
  vi.stubEnv('AGENTMUX_MESSAGE_QUEUE_PATH', join(root, 'messages.ndjson'))
  const store = new AgentMuxFileAgentSessionStore(join(root, 'sessions.json'))
  const providerId = `native-${protocol}`
  await store.compareAndSwap(null, { kind: 'agent', agentSessionId: 'original', providerId, executorId: providerId,
    hookBindingId: 'private-binding', hookToken: 'private-hook', hostId: 'local', workspacePath: root, run: { runId: 'original-run' }, retiredRuns: [], createdAt: 1, updatedAt: 1,
    semanticStatus: { state: working ? 'working' : 'done', source: 'native-hook', observedAt: 1 } })
  const screen = new AgentTerminalScreen(100, 30)
  const draw = async (text = '', busy = true) => {
    const bytes = Buffer.from(`\x1b[?2026h\x1b[2J\x1b[10;1H${busy ? 'working' : 'idle'}\x1b[15;1H> ${text}\x1b[15;${3 + text.length}H\x1b[?2026l`)
    await screen.write({ startByte: screen.throughByte, endByte: screen.throughByte + bytes.length, dataBytes: bytes })
  }
  await draw('', working)
  let native: AgentPromptExecutionEvidence = { sourceId: 'private-native', id: 'started', nativeTurnId: 'turn-1', state: working ? 'working' : 'ended', ...(!working ? { endReason: 'completed' as const } : {}) }
  const template = new AgentProviderRegistry().get('codex').catalog
  // Strip capabilities that require specific contributions not provided by this PTY fixture:
  // nativeConversationInput→prepareNativeInput, asyncQuestionReply→prepareNativeInput+planQuestionReply,
  // providerResume→buildResumeArgs, providerFork→buildForkArgs (already removed).
  const { promptExecution: _unused, providerFork: _fork, followUpPrompts: _followUps, nativeConversationInput: _nci, asyncQuestionReply: _aqr, providerResume: _res, ...ordinaryCapabilities } = template.capabilities
  const provider = defineAgentProvider({ catalog: { ...template, id: providerId, label: 'Private native protocol',
    // resumeStrategy must agree with providerResume (removed above); override to 'none'.
    resumeStrategy: { kind: 'none' },
    // permission 'observe' because fixture does not provide interaction or hook.permissionDecision.
    capabilities: { ...ordinaryCapabilities, providerResume: false, permission: 'observe' as const, ...(protocol === 'ordinary' ? {} : { promptExecution: { immediate: 'interrupt-before-input' as const } }) },
    hookStrategy: { kind: 'native', installation: 'unmanaged' } }, buildArgs: (_, args) => [...args], hook: { rules: [] },
    ...(protocol !== 'ordinary' ? {
      terminalPromptRender: { frameStart: '\x1b[?2026h', frameEnd: '\x1b[?2026l', activeComposer: '>' },
      planPromptInput: (prompt: string, context?: { execution?: string }) => ({ kind: 'render-then-submit' as const,
        payload: prompt, renderedText: prompt, submit: '\r', ...(context?.execution === 'immediate' ? { prepare: { interrupt, endEvent: 'native-ended' } } : {}) }),
      verifyPromptExecutionTransport: async () => true,
      readPromptExecutionEvidence: async () => native,
      inspectPromptExecution: (snapshot: ReturnType<AgentTerminalScreen['snapshot']>) => snapshot.lines[snapshot.cursor.row]?.text.trimEnd() !== '>'
        ? 'unavailable' as const : snapshot.lines[9]?.text === 'working' ? 'interruptible' as const : 'idle' as const
    } : {}) })
  // A previously valid owner can become stale; definition itself must satisfy
  // the public capability/contribution contract before exercising that refusal.
  if (protocol === 'stale-advertisement') provider.planPromptInput = () => {
    throw new AgentMuxError('The original provider cannot currently apply immediate input.', 'AGENT_PROMPT_IMMEDIATE_UNSUPPORTED')
  }
  const core = new AgentMuxClient({ store, providers: [provider] })
  const inner = core as unknown as { connected: boolean; registry: { load(hostId: string): Promise<void> }; kernel: Record<string, unknown>; screenEvidence: AgentScreenEvidenceStore }
  await inner.registry.load('local'); inner.connected = true
  let cursor = 0, lostAck = false
  const writes: string[] = []
  const run = () => ({ runId: 'original-run', lifecycleOperationId: null, program: fixturePath("private-worker"), args: [],
    workspacePath: root, pid: 421, state: { type: 'running' as const }, cols: 100, rows: 30,
    latestOutputBytes: screen.throughByte, firstAvailableByte: 0, acceptedInputBytes: cursor })
  const input = vi.fn(async (_id: string, operation: { expectedByte: number; data: string }) => {
    expect(operation.expectedByte).toBe(cursor)
    writes.push(operation.data)
    const range = { startByte: cursor, endByte: cursor + Buffer.byteLength(operation.data) }; cursor = range.endByte
    if (operation.data === interrupt) {
      native = { sourceId: 'private-native', id: 'cancelled', nativeTurnId: 'turn-1', state: 'ended', endReason: 'interrupted' }
      await draw('', false)
    } else if (operation.data !== '\r') await draw(operation.data, false)
    if (lostAck) { lostAck = false; throw new AgentMuxError('private lost input ACK', 'CTXMUX_INPUT_UNCONFIRMED', 'unknown') }
    return { run: run(), appliedByteRange: range }
  })
  const stop = vi.fn()
  Object.assign(inner.kernel, { isConnected: () => true, identity: () => ({ daemonInstanceId: 'private-daemon', protocolVersion: 18, buildIdentity: 'private-worker' }),
    status: async () => run(), list: async () => [run()], input, stop })
  vi.spyOn(inner.screenEvidence, 'wait').mockImplementation(async (...args: Parameters<AgentScreenEvidenceStore['wait']>) => {
    if (!args[3](screen)) throw new AgentMuxError('Private screen unconfirmed', 'AGENT_PROMPT_RENDER_TIMEOUT')
    return screen.throughByte
  })
  vi.spyOn(core, 'connect').mockResolvedValue()
  const submit = vi.spyOn(core, 'submitAgentPrompt')
  const terminalConfirmation = new Promise<AgentInputSubmissionReceipt>(resolve => {
    const unsubscribe = core.onEvent(event => {
      if (event.type === 'agent-input' && event.receipt.persistence === 'confirmed' && event.receipt.status === 'terminal-confirmed') {
        resolve(event.receipt)
      }
    }, { observeMessages: false })
    disposers.push(async () => unsubscribe())
  })
  const service = new AgentMuxHostedRuntimeService(core, store.path, () => hostedTestOwner(core))
  const calls: Array<{ method: string; params: unknown }> = []
  const wire = (value: unknown) => JSON.parse(JSON.stringify(value))
  const pending = new Set<Promise<unknown>>()
  async function tracked<T>(operation: Promise<T>): Promise<T> {
    pending.add(operation)
    try { return await operation } finally { pending.delete(operation) }
  }
  const port = {
    call: (method: string, params: unknown, options?: { signal?: AbortSignal }) => tracked((async () => {
      calls.push({ method, params: wire(params) })
      try { return wire(await service.call(method, wire(params), options)) }
      catch (error) {
        if (error instanceof AgentMuxError) throw Object.assign(new Error(error.message), wire({ code: error.code, detail: error.detail, controlFailure: error.controlFailure }))
        throw error
      }
    })()),
    subscribe: (method: string, params: unknown, handlers: { onInitial(value: unknown): void; onEvent(value: unknown): void; signal?: AbortSignal }) => tracked((async () => {
      const stream = await service.subscribe(method, params, event => handlers.onEvent(wire(event)), handlers.signal ? { signal: handlers.signal } : {})
      handlers.onInitial(wire(stream.initial)); await stream.start?.()
      return { dispose: async () => await stream.dispose() }
    })())
  } as unknown as AgentMuxHostedRpcPort
  const client = await connectHostedAgentMux({ rpc: port })
  disposers.push(async () => {
    await client.dispose(); await service.dispose()
    while (pending.size) await Promise.allSettled([...pending])
    await core.dispose()
    // Core releases business ownership without waiting for diagnostic IO. This
    // fixture also owns the directory, so release its exact writer before rm.
    await inner.startupDiagnostics.dispose()
    screen.dispose(); await rm(root, { recursive: true })
  })
  return { core, client, input, writes, stop, submit, terminalConfirmation, calls, loseAck: () => { lostAck = true } }
}
function expectHumanInput(writes: string[], body: string, split = false) {
  const wire = writes[0]?.replace(/\r$/, '') ?? ''
  const messageId = parseAgentMuxMessagePrefix(wire)?.declaredHumanMessageId
  expect(messageId).toMatch(/^[1-9A-HJ-NP-Za-km-z]{12}$/u)
  const envelope = `<amux><msg h2a id="${messageId}">\n${body}\n</msg></amux>`
  expect(writes).toEqual(split ? [envelope, '\r'] : [envelope + '\r'])
}

async function originalSurface(f: { client: Awaited<ReturnType<typeof hostedFixture>>['client'] }, id = 'original') {
  return await mount(<MobileConversationSurface client={f.client} agentSessionId={id} connection={connected} platform={platform()} />)
}
async function settle(view: Awaited<ReturnType<typeof mount>>, phase: 'confirmed' | 'rejected' | 'unknown', f: Awaited<ReturnType<typeof hostedFixture>>) {
  await vi.waitFor(() => expect(f.submit).toHaveBeenCalledOnce())
  await act(async () => { await f.submit.mock.results[0]!.value.catch(() => {}) })
  const original = f.submit.mock.calls[0]![0]
  if (phase === 'confirmed' && original.admissionIntent) {
    // First save may legitimately return waiting while the original PTY input is still in flight.
    const confirmed = await f.terminalConfirmation
    expect(confirmed.key).toMatchObject({ kind: 'prompt', agentSessionId: original.agentSessionId,
      expectedRun: original.expectedRun, submissionId: original.operationId })
  }
  await vi.waitFor(() => {
    const record = getDeviceWorkface().snapshot().record.conversation.attempts[0]?.[1]
    expect(record?.phase, JSON.stringify({ message: record?.message, inputReceipt: record?.inputReceipt, writes: f.writes })).toBe(phase)
  })
  if (phase === 'confirmed') expect(view.element.querySelector('.message-delivery-failure')).toBeNull()
}

describe('public Provider capability controls one fresh explicit mobile Send', () => {
  it('sends healthy ordinary input through the actual Hosted/Core owner while its turn is working', async () => {
    const f = await hostedFixture('ordinary'), view = await originalSurface(f)
    await paste(view.element, 'ORDINARY_AUTHORIZED_MESSAGE'); await click(button(view.element, 'Send'))
    await settle(view, 'confirmed', f)
    expect(f.submit).toHaveBeenCalledOnce()
    expect(f.submit.mock.calls[0]![0]).toMatchObject({ agentSessionId: 'original', expectedRun: { runId: 'original-run' }, execution: 'immediate', admissionIntent: { kind: 'manual-actor' } })
    expectHumanInput(f.writes, 'ORDINARY_AUTHORIZED_MESSAGE')
    expect(f.core.agentSession('original').promptCompletionAdmission).toMatchObject({ acknowledged: true, intent: { execution: 'immediate', run: { runId: 'original-run' } } })
    await vi.waitFor(() => expect(editor(view.element).textContent).toBe(''))
    expect(f.stop).not.toHaveBeenCalled()
  })

  it.each(['\x1b', '\x04'])('sends manual-actor input through native render-then-submit protocol %s', async interrupt => {
    const f = await hostedFixture('interrupt', interrupt), view = await originalSurface(f)
    await paste(view.element, 'IMMEDIATE_AUTHORIZED_MESSAGE'); await click(button(view.element, 'Send'))
    await settle(view, 'confirmed', f)
    expect(f.submit.mock.calls[0]![0]).toMatchObject({ execution: 'immediate', admissionIntent: { kind: 'manual-actor' } })
    expectHumanInput(f.writes, 'IMMEDIATE_AUTHORIZED_MESSAGE', true)
    expect(f.core.agentSession('original').terminalPromptSubmission).toMatchObject({ submit: { acknowledged: true } })
    await vi.waitFor(() => expect(editor(view.element).textContent).toBe(''))
    expect(f.stop).not.toHaveBeenCalled()
  })

  it('labels plain Enter as ordinary input for an immediate-capable original Provider without claiming unsupported capability', async () => {
    const f = await hostedFixture('interrupt', '\x1b', false), view = await originalSurface(f)
    await paste(view.element, 'ORDINARY_ENTER_MESSAGE')
    await plainEnter(view.element)
    await settle(view, 'confirmed', f)
    expect(f.submit.mock.calls[0]![0].execution).toBe('default')
    expect(f.submit.mock.calls[0]![0]).not.toHaveProperty('allowUncertainTurn')
    expectHumanInput(f.writes, 'ORDINARY_ENTER_MESSAGE', true)
    await vi.waitFor(() => expect(editor(view.element).textContent).toBe(''))
  })

  it('retains a manual-actor waiting receipt when Provider planPromptInput fails before PTY write without replaying or disabling fresh Send', async () => {
    const f = await hostedFixture('stale-advertisement'), view = await originalSurface(f)
    await paste(view.element, 'UNAPPLIED_MESSAGE'); await click(button(view.element, 'Send'))
    await settle(view, 'unknown', f)
    expect(view.element.querySelector('[data-phase="unknown"]')).not.toBeNull()
    expect(editor(view.element).textContent).toContain('UNAPPLIED_MESSAGE')
    expect(button(view.element, '继续确认原投递').disabled).toBe(false)
    await paste(view.element, 'NEW_MANUAL_BODY')
    expect(button(view.element, 'Send').disabled).toBe(false)
    expect(f.input).not.toHaveBeenCalled(); expect(f.submit).toHaveBeenCalledOnce()
    await act(async () => { await Promise.resolve() }); expect(f.submit).toHaveBeenCalledOnce()
  })

  it.each(['throw', 'empty', 'other-only'])('keeps manual input available when catalog is %s', async kind => {
    const f = await hostedFixture('ordinary'), original = f.client.catalog(), read = vi.spyOn(f.client, 'catalog')
    if (kind === 'throw') read.mockImplementation(() => { throw new Error('private catalog transport failed') })
    else read.mockReturnValue(kind === 'empty' ? [] : [{ ...original[0]!, id: 'unrelated-provider', capabilities: { ...original[0]!.capabilities, promptExecution: { immediate: 'interrupt-before-input' } } }])
    const view = await originalSurface(f)
    await paste(view.element, 'CATALOG_FAILURE_HEALTHY_MESSAGE'); await click(button(view.element, 'Send'))
    await settle(view, 'confirmed', f)
    expectHumanInput(f.writes, 'CATALOG_FAILURE_HEALTHY_MESSAGE')
    await paste(view.element, 'NEXT_MANUAL_MESSAGE'); expect(button(view.element, 'Send').disabled).toBe(false)
    const onStatusChange = vi.fn()
    await view.render(<MobileConversationSurface onStatusChange={onStatusChange} client={f.client} agentSessionId="original" connection={{ state: 'disconnected', message: '原 Host 连接暂未确认' }} platform={platform()} />)
    expect(onStatusChange.mock.calls.at(-1)?.[0].connection).toMatchObject({ state: 'disconnected', message: '原 Host 连接暂未确认' })
    expect(view.element.querySelector('.mobile-conversation__connection')).toBeNull()
    expect(button(view.element, 'Send').disabled).toBe(false)
    expect(editor(view.element).textContent).toContain('NEXT_MANUAL_MESSAGE')
    await view.render(<MobileConversationSurface client={f.client} agentSessionId="original" connection={connected} platform={platform()} />)
    read.mockReturnValue(original)
    if (kind === 'throw') await click(button(view.element, '重新核对问题能力'))
    expect(f.writes).toHaveLength(1)
  })

  it('uses the exact original Session provider rather than an unrelated advertised catalog entry', async () => {
    const f = await hostedFixture('ordinary'), catalog = f.client.catalog()
    vi.spyOn(f.client, 'catalog').mockReturnValue([{ ...catalog[0]!, id: 'unrelated', capabilities: { ...catalog[0]!.capabilities, promptExecution: { immediate: 'interrupt-before-input' } } }, ...catalog])
    const view = await originalSurface(f)
    await paste(view.element, 'EXACT_ORIGINAL_PROVIDER'); await click(button(view.element, 'Send'))
    await settle(view, 'confirmed', f); expectHumanInput(f.writes, 'EXACT_ORIGINAL_PROVIDER')
  })

  it.each(['immediate', 'default'] as const)('keeps a confirmed restored draft after a lost Hosted reply until explicit repeat (%s)', async execution => {
    const f = await hostedFixture('ordinary'), body = 'DELIVERED_BEFORE_DISCONNECT'
    const submit = f.client.submitAgentPrompt.bind(f.client)
    const lost = vi.spyOn(f.client, 'submitAgentPrompt').mockImplementationOnce(async input => {
      await submit(input)
      await f.terminalConfirmation
      throw new AgentMuxError('Lost return path', 'CONTROL_UNAVAILABLE')
    })
    const onEvent = f.client.onEvent.bind(f.client)
    const disconnected = vi.spyOn(f.client, 'onEvent').mockImplementation(listener =>
      onEvent(event => { if (event.type !== 'agent-input') listener(event) }))
    const view = await originalSurface(f)
    await paste(view.element, body)
    await click(button(view.element, 'Send'))
    await settle(view, 'unknown', f)
    const { operationId } = f.submit.mock.calls[0]![0]
    const saved = () => readDeviceWorkface().conversation.attempts[0]?.[1]
    await vi.waitFor(() => expect(saved()).toMatchObject({ operationId, phase: 'unknown', inputRequested: true }))
    expectHumanInput(f.writes, body)
    await view.render(null)
    lost.mockRestore()
    disconnected.mockRestore()

    const read = vi.spyOn(f.client, 'inspectAgentInput')
    const cold = await originalSurface(f)
    await vi.waitFor(() => expect(saved()).toMatchObject({ operationId, phase: 'confirmed' }))
    expect(read).toHaveBeenCalledWith({ key: (await f.terminalConfirmation).key })
    expect(editor(cold.element).textContent).toBe(body)
    await click(button(cold.element, '已发过，查看发送选项'))
    await vi.waitFor(() => expect(f.writes.length === 2 || cold.element.textContent?.includes('作为新消息发送')).toBe(true))
    expectHumanInput(f.writes, body)
    await plainEnter(cold.element)
    expect(button(cold.element, '按普通方式另发').disabled).toBe(false)
    await click(button(cold.element, '已发过，查看发送选项'))
    expect(f.submit).toHaveBeenCalledOnce()
    expectHumanInput(f.writes, body)
    expect(saved()?.operationId).toBe(operationId)

    if (execution === 'default') {
      const trigger = button(cold.element, 'Send options')
      await act(async () => trigger.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })))
      const items = document.getElementById(trigger.getAttribute('aria-controls')!)!.querySelectorAll<HTMLElement>('[role="menuitem"]')
      expect(items[1]?.textContent).toBe('Send if ready')
      await click(items[1]!)
    }
    expect(f.submit).toHaveBeenCalledOnce()
    await click(button(cold.element, execution === 'default' ? '按普通方式另发' : '作为新消息发送'))
    await vi.waitFor(() => expect(f.submit).toHaveBeenCalledTimes(2))
    const repeated = f.submit.mock.calls[1]![0]
    expect(repeated.operationId).not.toBe(operationId)
    expect(repeated).toMatchObject({ agentSessionId: 'original', prompt: body, execution })
    if (execution === 'default') expect(repeated).not.toHaveProperty('admissionIntent')
    else {
      await vi.waitFor(() => expect(f.writes).toHaveLength(2))
      expectHumanInput(f.writes.slice(1), body)
    }
  })

  it('retains a real partial ordinary input and its original operation after a lost Hosted/Core receipt without automatic replay', async () => {
    const f = await hostedFixture('ordinary'), view = await originalSurface(f)
    f.loseAck()
    await paste(view.element, 'PARTIAL_ORIGINAL_MESSAGE'); await click(button(view.element, 'Send'))
    await settle(view, 'unknown', f)
    await vi.waitFor(() => expectHumanInput(f.writes, 'PARTIAL_ORIGINAL_MESSAGE'))
    expect(view.element.querySelector('[data-phase="unknown"]')).not.toBeNull()
    expect(editor(view.element).textContent).toContain('PARTIAL_ORIGINAL_MESSAGE')
    const operationId = f.submit.mock.calls[0]![0].operationId
    expect(readDeviceWorkface().conversation.attempts[0][1]).toMatchObject({ operationId, phase: 'unknown' })
    vi.spyOn(f.client, 'catalog').mockImplementation(() => { throw new Error('later capability failure') })
    await view.render(<MobileConversationSurface client={f.client} agentSessionId="original" connection={connected} platform={platform()} />)
    expect(f.submit).toHaveBeenCalledOnce(); expect(f.writes).toHaveLength(1)
    await paste(view.element, 'NEW_AFTER_PARTIAL')
    expect(button(view.element, 'Send').disabled).toBe(false)
    expect(f.submit).toHaveBeenCalledOnce(); expect(f.writes).toHaveLength(1)
  })

  it('retains the question capability service window when catalog throws and recovers on explicit recheck', async () => {
    const f = fixture(), read = vi.spyOn(f.client, 'catalog')
    read.mockImplementation(() => { throw new Error('original catalog unavailable') })
    const view = await originalSurface(f, 'session-original')
    await paste(view.element, 'ORIGINAL_ORDINARY_MESSAGE'); await click(button(view.element, 'Send'))
    expect(view.element.textContent).toContain('original catalog unavailable')
    read.mockReturnValue(new AgentProviderRegistry().catalog())
    await view.render(<MobileConversationSurface client={f.client} agentSessionId="other" connection={connected} platform={platform()} />)
    await paste(view.element, 'OTHER_EXPLICIT_MESSAGE'); await click(button(view.element, 'Send'))
    expect(view.element.textContent).not.toContain('original catalog unavailable')
    await view.render(<MobileConversationSurface client={f.client} agentSessionId="session-original" connection={connected} platform={platform()} />)
    expect(f.submit).toHaveBeenCalledTimes(2)
  })

  it('preserves an old unknown intent through changed capability facts without dispatching again', async () => {
    const f = fixture(), catalog = vi.spyOn(f.client, 'catalog')
    f.submit.mockRejectedValueOnce(Object.assign(new Error('partial original'), { code: 'AGENT_PROMPT_IMMEDIATE_UNSUPPORTED', detail: 'unknown' }))
    const view = await originalSurface(f, 'session-original')
    await paste(view.element, 'OLD_UNKNOWN_MESSAGE'); await click(button(view.element, 'Send'))
    expect(view.element.querySelector('[data-phase="unknown"]')).not.toBeNull()
    catalog.mockReturnValue([])
    await view.render(<MobileConversationSurface client={f.client} agentSessionId="session-original" connection={connected} platform={platform()} />)
    expect(f.submit).toHaveBeenCalledOnce()
    expect(editor(view.element).textContent).toContain('OLD_UNKNOWN_MESSAGE')
    expect(catalog).toHaveBeenCalled()
  })

  it('interrupts the current working turn via signalAgent without retiring the Session/Run or losing a draft, and switches declared Provider posture via setAgentPosture', async () => {
    const f = fixture(), current = f.sessions.get('session-original')!
    f.sessions.set('session-original', { ...current, providerId: 'grok', semanticStatus: { state: 'working', source: 'native-hook', observedAt: Date.now() } })
    const view = await originalSurface(f, 'session-original')
    await click(button(view.element, 'Interrupt the current turn'))
    expect(f.signalAgent).toHaveBeenCalledExactlyOnceWith('session-original', { runId: 'run-original' }, 'SIGINT')
    await paste(view.element, 'Keep draft while interrupting')
    expect(button(view.element, 'Send').disabled).toBe(false)
    await click(button(view.element, 'Interrupt the current turn'))
    expect(f.signalAgent).toHaveBeenCalledTimes(2)
    expect(editor(view.element).textContent).toBe('Keep draft while interrupting')
    expect(f.submit).not.toHaveBeenCalled()
    const postureTrigger = view.element.querySelector<HTMLButtonElement>('.mobile-posture-picker button')!
    expect(postureTrigger, 'Grok declares postureControl').not.toBeNull()
    await click(postureTrigger)
    const firstMode = document.querySelector<HTMLButtonElement>('.mobile-posture-menu__item')!
    expect(firstMode).not.toBeNull()
    expect(view.element.querySelector('.composer__toolbar')!.contains(firstMode)).toBe(false)
    await click(firstMode)
    expect(f.setAgentPosture).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      target: expect.objectContaining({ agentSessionId: 'session-original', expectedRun: { runId: 'run-original' } }),
      operationId: expect.any(String), expectedControlDigest: expect.stringMatching(/^sha256:/u)
    }))
    f.sessions.set('session-original', { ...f.sessions.get('session-original')!, run: { runId: 'changed-run' } })
    await click(button(view.element, 'Interrupt the current turn'))
    expect(f.signalAgent).toHaveBeenCalledTimes(2)
    expect(view.element.textContent).toContain('对话已变化，没有发送中断')
  })

  it('submits the displayed posture declaration and recovers its refusal after a device cleanup fault', async () => {
    const f = fixture(), current = f.sessions.get('session-original')!
    f.sessions.set(current.agentSessionId, { ...current, providerId: 'grok' })
    const declared = new AgentProviderRegistry().get('grok').catalog.postureControl!
    const changed = { ...declared, modes: declared.modes.map(mode => ({ ...mode, description: 'The original mode changed' })) }
    const freshDigest = postureControlDigest(changed)
    const inspect = f.inspectAgentPosture.getMockImplementation()!
    let refusal: PostureReceipt | undefined
    f.inspectAgentPosture.mockImplementation(async input => {
      if (refusal && input.operationId === refusal.operationId) {
        return { kind: 'operation', agentSessionId: current.agentSessionId, operationId: refusal.operationId, operation: refusal }
      }
      const result = await inspect(input)
      return result.kind === 'declaration' ? { ...result, control: changed, controlDigest: freshDigest } : result
    })
    const apply = f.setAgentPosture.getMockImplementation()!
    const storage = localStorage
    let blockPublication = false
    f.setAgentPosture.mockImplementation(async input => {
      if (input.expectedControlDigest !== freshDigest) {
        const issue = 'The Provider posture declaration changed.'
        refusal = { ...await apply(input), outcome: 'not-applied', acknowledgement: null, issue }
        blockPublication = true
        throw new AgentMuxError(issue, 'STALE_POSTURE_CONTROL')
      }
      return apply(input)
    })
    const view = await originalSurface(f, current.agentSessionId)
    await paste(view.element, 'Original draft remains')
    vi.stubGlobal('localStorage', new Proxy(storage, {
      get(target, key) {
        if (key === 'setItem') return (name: string, value: string) => {
          if (blockPublication && name === DEVICE_WORKFACE_KEY) throw new Error('设备视图暂不可发布')
          storage.setItem(name, value)
        }
        const value = Reflect.get(target, key, target)
        return typeof value === 'function' ? value.bind(target) : value
      }
    }))
    const choose = async () => {
      await click(view.element.querySelector<HTMLButtonElement>('.mobile-posture-picker button')!)
      const item = await waitForElement(document, '.mobile-posture-menu__item')
      const label = item.textContent
      await click(item)
      return label
    }
    await choose()
    expect(f.setAgentPosture).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      expectedControlDigest: postureControlDigest(declared),
      target: expect.objectContaining({ agentSessionId: current.agentSessionId, expectedRun: current.run })
    }))
    expect(view.element.textContent).toContain('原 Provider 的权限选项已更新')
    expect(view.element.textContent).toContain('本机查询记录清理尚未确认')
    expect(editor(view.element).textContent).toBe('Original draft remains')
    blockPublication = false
    vi.unstubAllGlobals()
    await act(async () => {
      const reopened = new DeviceWorkfaceStore(() => localStorage)
      await vi.waitFor(() => expect(reopened.snapshot().record.postureIntents).toEqual([]))
    })
    const recheck = await choose()
    expect(recheck).toContain('仅核对原操作')
    expect(recheck).not.toContain('The original mode changed')
    expect(f.inspectAgentPosture).toHaveBeenLastCalledWith({
      hostId: 'local', agentSessionId: current.agentSessionId, operationId: refusal!.operationId
    })
    expect(f.setAgentPosture).toHaveBeenCalledTimes(1)
    expect(view.element.textContent).toContain('未应用')
    expect(await choose()).toContain('The original mode changed')
    expect(f.setAgentPosture).toHaveBeenCalledTimes(2)
    expect(f.setAgentPosture).toHaveBeenLastCalledWith(expect.objectContaining({ expectedControlDigest: freshDigest }))
    expect(f.submit).not.toHaveBeenCalled()
  })

  it('only reads the displayed posture request after another page clears its device record', async () => {
    const f = fixture(), session = { ...f.sessions.get('session-original')!, providerId: 'grok' }
    f.sessions.set(session.agentSessionId, session)
    const apply = f.setAgentPosture.getMockImplementation()!, inspect = f.inspectAgentPosture.getMockImplementation()!
    let receipt: PostureReceipt | undefined
    f.setAgentPosture.mockImplementationOnce(async input => {
      receipt = await apply(input)
      throw new Error('Lost reply on original page')
    })
    f.inspectAgentPosture.mockImplementation(input => receipt && receipt.operationId === input.operationId
      ? Promise.resolve({ kind: 'operation', agentSessionId: input.agentSessionId, operationId: receipt.operationId, operation: receipt })
      : inspect(input))
    const choose = async (view: Awaited<ReturnType<typeof originalSurface>>) => {
      await click(view.element.querySelector<HTMLButtonElement>('.mobile-posture-picker button')!)
      await click(await waitForElement(document, '.mobile-posture-menu__item'))
    }
    const original = await originalSurface(f, session.agentSessionId)
    await paste(original.element, 'Keep the original draft')
    await choose(original)
    const operationId = f.setAgentPosture.mock.calls[0]![0].operationId
    const other = await originalSurface({ client: { ...f.client } }, session.agentSessionId)
    await choose(other)
    expect(readDeviceWorkface().postureIntents).toEqual([])
    expect(f.setAgentPosture).toHaveBeenCalledOnce()
    expect(original.element.textContent).toContain('Lost reply on original page')
    await choose(original)
    expect(f.setAgentPosture.mock.calls.map(([input]) => input.operationId)).toEqual([operationId])
    expect(f.inspectAgentPosture.mock.calls.slice(1).map(([input]) => input)).toEqual(Array.from({ length: 2 }, () => ({
      hostId: 'local', agentSessionId: session.agentSessionId, operationId
    })))
    expect(editor(original.element).textContent).toBe('Keep the original draft')
    expect(f.submit).not.toHaveBeenCalled()
    expect(f.signalAgent).not.toHaveBeenCalled()
  })

  it('keeps a named read-only posture check through another selection, navigation, a missing menu and a mismatched reply', async () => {
    const f = fixture(), session = { ...f.sessions.get('session-original')!, providerId: 'grok' }
    f.sessions.set(session.agentSessionId, session)
    const declared = new AgentProviderRegistry().get('grok').catalog.postureControl!
    const [first, next] = declared.modes
    const apply = f.setAgentPosture.getMockImplementation()!
    let accepted!: PostureReceipt
    f.setAgentPosture.mockImplementationOnce(async input => {
      accepted = await apply(input)
      throw new Error('Reply lost')
    })
    const reads = vi.spyOn(getDeviceWorkface(), 'snapshotPostureIntents')
    const view = await originalSurface(f, session.agentSessionId)
    const trigger = () => view.element.querySelector<HTMLButtonElement>('.mobile-posture-picker button')!
    await click(trigger())
    await click(await waitForElement(document, '.mobile-posture-menu__item'))
    const original = f.setAgentPosture.mock.calls[0]![0]
    const name = `核对「${first!.label}」`
    expect(button(view.element, name).disabled).toBe(false)
    await click(trigger())
    const menu = await waitForElement(document, '.mobile-posture-menu[role=menu]')
    const options = menu.querySelectorAll('[role=menuitem]')
    expect(options[0]!.textContent).toContain(`核对 · ${first!.label}`)
    expect(options[1]!.textContent).not.toContain('核对')
    await click(options[1]!)
    expect(f.setAgentPosture.mock.calls.map(([input]) => input.modeId)).toEqual([first!.id, next!.id])
    expect(view.element.textContent).toContain(original.operationId)
    expect(readDeviceWorkface().postureIntents?.map(item => item.request)).toEqual([original])
    await view.render(<MobileConversationSurface client={f.client} agentSessionId="other" connection={connected} platform={platform()} />)
    expect(view.element.textContent).not.toContain(original.operationId)
    const noCatalog = { ...f.client, catalog: () => [] }
    await view.render(<MobileConversationSurface client={noCatalog} agentSessionId={session.agentSessionId} connection={connected} platform={platform()} />)
    expect(trigger()).toBeNull()
    expect(view.element.textContent).toContain(original.operationId)
    const coldReads = reads.mock.calls.length
    expect(coldReads).toBeGreaterThan(0)
    await paste(view.element, '编辑仍可用')
    expect(reads).toHaveBeenCalledTimes(coldReads)
    const { operationId, target: { hostId, agentSessionId } } = original
    const check = () => click(button(view.element, `核对「${first!.id}」`))
    f.inspectAgentPosture.mockResolvedValueOnce({ kind: 'operation', operationId, agentSessionId,
      operation: { ...accepted, target: { ...accepted.target, expectedRun: { runId: 'other-run' } } } })
    await check()
    expect(view.element.textContent).toContain('另一项操作')
    expect(readDeviceWorkface().postureIntents?.map(item => item.request)).toEqual([original])
    f.inspectAgentPosture.mockResolvedValueOnce({ kind: 'operation', operationId, agentSessionId, operation: accepted })
    await check()
    expect(f.inspectAgentPosture.mock.calls.slice(-2).map(([input]) => input)).toEqual([
      { hostId, agentSessionId, operationId }, { hostId, agentSessionId, operationId }
    ])
    expect(view.element.textContent).not.toContain(operationId)
    expect(readDeviceWorkface().postureIntents).toEqual([])
    expect(editor(view.element).textContent).toBe('编辑仍可用')
    expect(f.setAgentPosture).toHaveBeenCalledTimes(2)
    expect(f.submit).not.toHaveBeenCalled()
    expect(f.signalAgent).not.toHaveBeenCalled()
  })

  async function postureRace() {
    const f = fixture(), session = { ...f.sessions.get('session-original')!, providerId: 'grok' }
    f.sessions.set(session.agentSessionId, session)
    const control = new AgentProviderRegistry().get(session.providerId).catalog.postureControl!
    const view = await originalSurface(f, session.agentSessionId)
    async function menu(index: number) {
      await click(view.element.querySelector<HTMLButtonElement>('.mobile-posture-picker button')!)
      await waitForElement(document, '.mobile-posture-menu[role=menu] [role=menuitem]')
      return document.querySelectorAll('.mobile-posture-menu[role=menu] [role=menuitem]')[index]!
    }
    const choose = async (index: number) => click(await menu(index))
    const check = (index: number) => button(view.element, `核对「${control.modes[index]!.label}」`)
    const visit = (id: string) => view.render(<MobileConversationSurface client={f.client} agentSessionId={id} connection={connected} platform={platform()} />)
    const apply = f.setAgentPosture.getMockImplementation()!, inspect = f.inspectAgentPosture.getMockImplementation()!
    const holdCheck = async (index: number) => {
      f.setAgentPosture.mockRejectedValueOnce(new Error('Lost first reply'))
      await choose(index)
      const request = f.setAgentPosture.mock.calls.at(-1)![0]
      const receipt = await apply(request), release = deferred<void>()
      f.inspectAgentPosture.mockImplementationOnce(async input => {
        await release.promise
        return { kind: 'operation', agentSessionId: input.agentSessionId, operationId: receipt.operationId, operation: receipt }
      })
      await click(check(index))
      expect(f.inspectAgentPosture).toHaveBeenLastCalledWith({ hostId: 'local', agentSessionId: session.agentSessionId, operationId: receipt.operationId })
      return { receipt, finish: () => act(async () => release.resolve()) }
    }
    return { f, session, control, view, menu, choose, check, visit, apply, inspect, holdCheck }
  }

  it('never turns a held posture recheck into a fresh write on release after the original receipt settles', async () => {
    const { f, menu, holdCheck } = await postureRace()
    const { receipt, finish } = await holdCheck(1)
    const held = await menu(1)
    expect(held.textContent).toContain('核对')
    await act(async () => { held.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, pointerType: 'touch' })) })
    await finish()
    expect(readDeviceWorkface().postureIntents).toEqual([])
    await act(async () => { held.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, pointerType: 'touch' })) })
    await click(held)
    expect(f.setAgentPosture.mock.calls.map(([input]) => input.operationId)).toEqual([receipt.operationId])
    expect(f.signalAgent).not.toHaveBeenCalled()
    expect(f.submit).not.toHaveBeenCalled()
  })

  it('keeps a reopened posture menu active when the earlier close returns focus late', async () => {
    const { f, view, menu } = await postureRace()
    const trigger = view.element.querySelector<HTMLButtonElement>('.mobile-posture-picker button')!
    const first = await menu(0)
    const returnFocus = vi.spyOn(trigger, 'focus')
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      await click(first)
      expect(trigger.getAttribute('aria-expanded')).toBe('false')
      expect(returnFocus).not.toHaveBeenCalled()
      await click(trigger)
      expect(trigger.getAttribute('aria-expanded')).toBe('true')
      await act(async () => { await vi.runOnlyPendingTimersAsync() })
      expect(trigger.getAttribute('aria-expanded')).toBe('true')
      expect(returnFocus).not.toHaveBeenCalled()
      expect(f.setAgentPosture).toHaveBeenCalledTimes(1)
    } finally {
      vi.useRealTimers()
      returnFocus.mockRestore()
    }
    await click(document.querySelectorAll('.mobile-posture-menu [role=menuitem]')[1]!)
    await vi.waitFor(() => expect(document.activeElement).toBe(trigger))
    expect(f.setAgentPosture).toHaveBeenCalledTimes(2)
  })

  it('does not reuse a pressed posture button for another pending action', async () => {
    const { f, choose, check, apply } = await postureRace()
    const release = deferred<void>()
    f.setAgentPosture.mockImplementationOnce(async input => {
      await release.promise
      return { ...await apply(input), outcome: 'unknown', acknowledgement: null }
    })
    await choose(0)
    f.setAgentPosture.mockRejectedValueOnce(new Error('Lost second reply'))
    await choose(1)
    const held = check(1)
    await act(async () => { held.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true })) })
    await act(async () => release.resolve())
    expect(readDeviceWorkface().postureIntents).toHaveLength(2)
    await click(held)
    expect(f.inspectAgentPosture.mock.calls.filter(([request]) => request.operationId)).toEqual([])
    expect(f.setAgentPosture).toHaveBeenCalledTimes(2)
  })

  it.each(['applied', 'unknown'] as const)('keeps the other posture refusal when a late check returns %s', async outcome => {
    const { f, view, control, choose, apply, holdCheck } = await postureRace()
    const { receipt, finish } = await holdCheck(0)
    if (outcome === 'unknown') { receipt.outcome = 'unknown'; receipt.acknowledgement = null }
    f.setAgentPosture.mockImplementationOnce(async input => ({ ...await apply(input), outcome: 'not-applied',
      acknowledgement: null, issue: 'Rejected second choice' }))
    await choose(1)
    expect(view.element.textContent).toContain('Rejected second choice')
    await finish()
    expect(view.element.textContent).toContain('Rejected second choice')
    expect(view.element.textContent).toContain(control.modes[1]!.label)
    expect(view.element.textContent?.includes(receipt.operationId)).toBe(outcome === 'unknown')
    expect(f.setAgentPosture).toHaveBeenCalledTimes(2)
  })

  it('does not publish a late posture refusal on a replacement Run of the same Session', async () => {
    const { f, view, session, holdCheck } = await postureRace()
    const { receipt, finish } = await holdCheck(0)
    receipt.outcome = 'not-applied'
    receipt.acknowledgement = null
    receipt.issue = 'Only for the earlier Run'
    expect(view.element.textContent).toContain(receipt.operationId)
    await act(async () => { f.emit({ type: 'agent-session', session: { ...session, run: { runId: 'replacement' } } }) })
    expect(view.element.textContent).not.toContain(receipt.operationId)
    await finish()
    expect(view.element.textContent).not.toContain(receipt.issue)
    expect(readDeviceWorkface().postureIntents).toEqual([])
    expect(f.setAgentPosture).toHaveBeenCalledOnce()
  })

  it.each(['unknown', 'not-applied'] as const)('merges a late %s posture result after leaving and returning to the same target', async outcome => {
    const { f, session, view, choose, check, visit, inspect, apply } = await postureRace()
    const release = deferred<void>()
    if (outcome === 'unknown') f.inspectAgentPosture.mockImplementationOnce(async input => {
      await release.promise
      return inspect(input)
    })
    f.setAgentPosture.mockImplementationOnce(async input => {
      await release.promise
      return { ...await apply(input), outcome, acknowledgement: null, issue: 'Late original receipt' }
    })
    await choose(0)
    expect(f.inspectAgentPosture).toHaveBeenCalledOnce()
    expect(f.setAgentPosture).toHaveBeenCalledTimes(outcome === 'unknown' ? 0 : 1)
    await visit('other')
    expect(view.element.textContent).not.toContain('Late original receipt')
    await visit(session.agentSessionId)
    await act(async () => release.resolve())
    expect(f.setAgentPosture).toHaveBeenCalledOnce()
    expect(view.element.textContent).toContain('Late original receipt')
    if (outcome === 'unknown') {
      await click(check(0))
      expect(f.inspectAgentPosture).toHaveBeenLastCalledWith({ hostId: 'local', agentSessionId: session.agentSessionId,
        operationId: f.setAgentPosture.mock.calls[0]![0].operationId })
      expect(f.setAgentPosture).toHaveBeenCalledOnce()
    } else {
      expect(view.element.textContent).toContain('未应用')
      expect(view.element.querySelector('.mobile-posture-result')).toBeNull()
      expect(readDeviceWorkface().postureIntents).toEqual([])
    }
  })

  it('checks the same original posture receipt after reopening with a refreshed catalog and new connection', async () => {
    const f = fixture(), session = f.sessions.get('session-original')!
    f.sessions.set(session.agentSessionId, { ...session, providerId: 'grok' })
    const declared = new AgentProviderRegistry().get('grok').catalog.postureControl!
    const refreshed = { ...declared, modes: declared.modes.map((mode, index) => index === 1 ? { ...mode, label: 'Updated other mode' } : { ...mode, label: 'New meaning' }) }
    const latestDigest = postureControlDigest(refreshed)
    expect(latestDigest).not.toBe(postureControlDigest(declared))
    const apply = f.setAgentPosture.getMockImplementation()!, inspect = f.inspectAgentPosture.getMockImplementation()!
    let receipt: PostureReceipt | undefined
    f.setAgentPosture.mockImplementationOnce(async input => {
      receipt = await apply(input)
      throw new Error('Original Host reply was lost.')
    })
    f.inspectAgentPosture.mockImplementation(input => receipt && receipt.operationId === input.operationId
      ? Promise.resolve({ kind: 'operation', agentSessionId: input.agentSessionId, operationId: receipt.operationId, operation: receipt })
      : inspect(input))
    let view = await originalSurface(f, session.agentSessionId)
    await paste(view.element, '原草稿保持可用')
    const choose = async (index = 0, stale = false) => {
      await click(view.element.querySelector<HTMLButtonElement>('.mobile-posture-picker button')!)
      await waitForElement(document, '.mobile-posture-menu__item')
      const item = document.querySelectorAll('.mobile-posture-menu__item')[index]!
      if (stale) {
        expect(item.querySelector('small')?.textContent).toBe('仅核对原操作')
        expect(item.hasAttribute('data-tier')).toBe(false)
      }
      await click(item)
    }
    await choose()
    expect(f.setAgentPosture).toHaveBeenCalledTimes(1)
    const operationId = f.setAgentPosture.mock.calls[0]![0].operationId
    const saved = readDeviceWorkface().postureIntents
    expect(saved).toEqual([expect.objectContaining({ request: expect.objectContaining({ operationId, expectedControlDigest: postureControlDigest(declared) }) })])
    const notice = view.element.querySelector('.mobile-composer-feedback [role="status"] details')
    expect(notice?.hasAttribute('open')).toBe(false)
    const summary = notice?.querySelector('summary')?.textContent
    expect(summary).toContain(declared.modes[0]!.label)
    expect(summary).toContain('切换待确认')
    expect(summary).not.toContain(operationId)
    expect(notice?.textContent).toContain(operationId)
    expect(notice?.textContent).toContain('Original Host reply was lost.')
    await view.render(null)
    const client = { ...f.client, catalog: () => f.client.catalog().map(provider => provider.id === 'grok' ? { ...provider, postureControl: refreshed } : provider) }
    view = await originalSurface({ ...f, client }, session.agentSessionId)
    expect(view.element.querySelector('.mobile-posture-result summary')?.textContent).toContain(declared.modes[0]!.id)
    expect(view.element.textContent).not.toContain('New meaning')
    await choose(0, true)
    expect(f.setAgentPosture.mock.calls.map(([input]) => input.operationId)).toEqual([operationId])
    expect(f.inspectAgentPosture).toHaveBeenLastCalledWith({ hostId: 'local', agentSessionId: session.agentSessionId, operationId })
    expect(editor(view.element).textContent).toBe('原草稿保持可用')
    expect(readDeviceWorkface().postureIntents).toEqual([])

    await view.render(null)
    view = await originalSurface({ ...f, client }, session.agentSessionId)
    await choose(1)
    const freshRequest = f.setAgentPosture.mock.calls[1]![0]
    expect(f.setAgentPosture).toHaveBeenCalledTimes(2)
    expect(freshRequest.operationId).not.toBe(operationId)
    expect(freshRequest).toMatchObject({ modeId: refreshed.modes[1]!.id, expectedControlDigest: latestDigest,
      target: { agentSessionId: session.agentSessionId, expectedRun: session.run } })
    expect(readDeviceWorkface().postureIntents).toEqual([])
    expect(editor(view.element).textContent).toBe('原草稿保持可用')
    expect(f.submit).not.toHaveBeenCalled()
  })

  it.each([
    ['applied', 'record'],
    ['applied', 'projection'],
    ['not-applied', 'record']
  ] as const)('reports the original %s posture receipt when its device %s write fails', async (outcome, failure) => {
    const f = fixture(), session = { ...f.sessions.get('session-original')!, providerId: 'grok' }
    f.sessions.set(session.agentSessionId, session)
    const apply = f.setAgentPosture.getMockImplementation()!, inspect = f.inspectAgentPosture.getMockImplementation()!
    let receipt: PostureReceipt | undefined, observable = false
    f.setAgentPosture.mockImplementationOnce(async input => {
      const accepted = await apply(input)
      receipt = outcome === 'applied' ? accepted : { ...accepted, outcome, acknowledgement: null, issue: '原 Run 拒绝此次输入。' }
      throw new Error('Original Host reply was lost.')
    })
    f.inspectAgentPosture.mockImplementation(input => observable && receipt && receipt.operationId === input.operationId
      ? Promise.resolve({ kind: 'operation', agentSessionId: input.agentSessionId, operationId: receipt.operationId, operation: receipt })
      : inspect(input))
    let view = await originalSurface(f, session.agentSessionId)
    const draft = '原工作面的草稿保持可用'
    await paste(view.element, draft)
    const choose = async () => {
      const item = () => document.querySelector<HTMLButtonElement>('.mobile-posture-menu__item')
      if (!item()) {
        const trigger = view.element.querySelector<HTMLButtonElement>('.mobile-posture-picker button')!
        expect(trigger.disabled).toBe(false)
        await click(trigger)
      }
      await click(await waitForElement(document, '.mobile-posture-menu__item'))
    }
    await choose()
    const original = f.setAgentPosture.mock.calls[0]![0]
    const retained = readDeviceWorkface().postureIntents
    expect(retained?.[0]?.request).toEqual(original)
    const status = () => Array.from(view.element.querySelectorAll('.mobile-composer-feedback [role="status"]')).map(item => item.textContent).join(' ')
    await choose()
    expect(status()).toContain(`操作 ${original.operationId} 尚未确认`)
    expect(readDeviceWorkface().postureIntents).toEqual(retained)
    await view.render(null)
    view = await originalSurface({ ...f, client: { ...f.client } }, session.agentSessionId)

    const storage = localStorage, oldHead = storage.getItem(DEVICE_WORKFACE_KEY)
    let blocked = true
    const write = vi.fn((key: string, value: string) => {
      const fail = failure === 'record' ? key.startsWith(`${DEVICE_WORKFACE_KEY}/`) : key === DEVICE_WORKFACE_KEY
      if (blocked && fail) throw new Error('设备写入暂不可用')
      storage.setItem(key, value)
    })
    vi.stubGlobal('localStorage', new Proxy(storage, {
      get(target, key) {
        if (key === 'setItem') return write
        const value = Reflect.get(target, key, target)
        return typeof value === 'function' ? value.bind(target) : value
      }
    }))
    try {
      observable = true
      await choose()
      const result = outcome === 'applied' ? 'Mac 已确认收到原姿态输入' : '未应用'
      expect(status()).toContain(result)
      expect(status()).toContain(original.operationId)
      expect(status()).toContain('本机查询记录清理尚未确认')
      expect(status()).toContain('恢复设备存储后，点「核对」重试清理')
      expect(status()).not.toContain(`操作 ${original.operationId} 尚未确认`)
      expect(write).toHaveBeenCalled()
      expect(storage.getItem(DEVICE_WORKFACE_KEY)).toBe(oldHead)
      expect(getDeviceWorkface().snapshot().record.postureIntents).toEqual(retained)
      expect(f.setAgentPosture).toHaveBeenCalledOnce()

      blocked = false
      if (failure === 'projection') {
        // A newly opened workface can finish publishing the committed view ahead of this UI.
        await act(async () => {
          const reopened = new DeviceWorkfaceStore(() => localStorage)
          await vi.waitFor(() => expect(reopened.snapshot().record.postureIntents).toEqual([]))
        })
      }
      await choose()
      expect(status()).not.toContain('本机查询记录清理尚未确认')
      if (outcome === 'not-applied') expect(status()).toContain('未应用')
      expect(f.inspectAgentPosture.mock.calls.slice(1).map(([input]) => input)).toEqual(Array.from({ length: 3 }, () => ({
        hostId: 'local', agentSessionId: session.agentSessionId, operationId: original.operationId
      })))
      expect(f.setAgentPosture).toHaveBeenCalledOnce()
      expect(readDeviceWorkface().postureIntents).toEqual([])
      expect(f.sessions.get(session.agentSessionId)).toBe(session)
      expect(editor(view.element).textContent).toBe(draft)
      expect(f.signalAgent).not.toHaveBeenCalled()
      expect(f.submit).not.toHaveBeenCalled()
    } finally { vi.unstubAllGlobals() }
  })

  it.each(['exited', 'interrupted'] as const)('omits raw posture on an authoritatively %s Run while typed Send and draft remain usable', async process => {
    const f = fixture(), current = { ...f.sessions.get('session-original')!, providerId: 'grok' }
    f.sessions.set('session-original', current)
    f.client.statusAgent = vi.fn(async () => activityStatus(current, process))
    const view = await originalSurface(f, 'session-original')
    expect(view.element.querySelector('.mobile-posture-picker')).toBeNull()
    await paste(view.element, '原会话的新消息')
    expect(button(view.element, 'Send').disabled).toBe(false)
    await click(button(view.element, 'Send'))
    expect(f.submit).toHaveBeenCalledOnce(); expect(f.setAgentPosture).not.toHaveBeenCalled()
  })

  it.each([false, true])('keeps unconfirmed posture in the mode menu while reading and editing (observation recovers before selection: %s)', async recover => {
    const f = fixture(), current = { ...f.sessions.get('session-original')!, providerId: 'grok' }
    f.sessions.set('session-original', current)
    const status = vi.fn().mockRejectedValue(new Error('status observation unavailable'))
    f.client.statusAgent = status
    const view = await originalSurface(f, 'session-original')
    await vi.waitFor(() => expect(status).toHaveBeenCalled())
    const trigger = view.element.querySelector<HTMLButtonElement>('.mobile-posture-picker button')!
    const draft = '继续编辑，暂不发送'
    const hint = '运行状态未确认'
    expect(trigger.disabled).toBe(false)
    expect(view.element.textContent).not.toContain(hint)
    await paste(view.element, draft)
    expect(view.element.querySelector('.composer-feedback')).toBeNull()
    await click(trigger)
    const selector = '.mobile-posture-menu[role="menu"]'
    const menu = await waitForElement(document, selector)
    expect(menu.textContent).toContain(hint)
    expect(document.getElementById(menu.getAttribute('aria-describedby')!)?.textContent).toContain(hint)
    expect(f.setAgentPosture).not.toHaveBeenCalled()
    if (recover) {
      status.mockResolvedValue(activityStatus(current))
      await act(async () => { f.emit({ type: 'agent-session', session: current }) })
      await vi.waitFor(() => expect(menu.textContent).not.toContain(hint))
      expect(menu.isConnected).toBe(true)
      expect(menu.hasAttribute('aria-describedby')).toBe(false)
    }
    await click(menu.querySelector('[role="menuitem"]')!)
    await vi.waitFor(() => expect(document.querySelector(selector)).toBeNull())
    expect(f.setAgentPosture).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      target: expect.objectContaining({ agentSessionId: current.agentSessionId, expectedRun: { runId: current.run.runId } })
    }))
    expect(view.element.textContent).not.toContain(hint)
    expect(editor(view.element).textContent).toBe(draft)
    expect(f.setAgentPosture).toHaveBeenCalledOnce()
    expect(f.submit).not.toHaveBeenCalled()
  })
})
