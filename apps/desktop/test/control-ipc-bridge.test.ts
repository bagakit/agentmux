import { fixturePath as _hygiene_fixturePath } from "../scripts/lib/fixture-values.mjs"
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AgentMuxControlRequest } from '@agentmux/core'
import {
  AGENTMUX_CONTROL_SCHEMA_VERSION,
  AGENTMUX_CONTROL_LONG_REQUEST_TIMEOUT_MS,
  AGENTMUX_CONTROL_REQUEST_TIMEOUT_MS,
  agentMuxControlTimeoutMs,
  isLongAgentMuxControlOperation
} from '@agentmux/core/control'
import { DesktopControlIpcBridge } from '../src/main/control-ipc-bridge.js'

vi.mock('@agentmux/core/control', async importOriginal => {
  const core = await importOriginal<typeof import('@agentmux/core/control')>()
  return { ...core, agentMuxControlTimeoutMs: vi.fn(core.agentMuxControlTimeoutMs) }
})

function inspectRequest(requestId: string): AgentMuxControlRequest {
  return {
    schemaVersion: AGMUX_CONTROL_SCHEMA_VERSION,
    requestId,
    operation: 'inspect.tab',
    caller: { agentSessionId: 'caller' },
    target: { kind: 'self' }
  }
}

function openRequest(requestId: string): AgentMuxControlRequest {
  return {
    schemaVersion: AGMUX_CONTROL_SCHEMA_VERSION,
    requestId,
    operation: 'agent.open',
    caller: { agentSessionId: 'caller' },
    content: { kind: 'new-agent', executorId: 'codex' },
    destination: { zoneId: 'caller-zone', newTab: true },
    focus: false
  }
}

const AGMUX_CONTROL_SCHEMA_VERSION = AGENTMUX_CONTROL_SCHEMA_VERSION

afterEach(() => vi.useRealTimers())

describe('Desktop Control IPC bridge', () => {
  it.each(['inspect.tab', 'inspect.region'] as const)('uses the original short budget for %s and rejects its late reply', async operation => {
    vi.useFakeTimers()
    const request: AgentMuxControlRequest = operation === 'inspect.tab' ? inspectRequest('original-tab-timeout') : {
      schemaVersion: AGMUX_CONTROL_SCHEMA_VERSION, requestId: 'original-region-timeout', operation,
      target: { kind: 'region', regionId: 'original-region' }
    }
    const cancellations: unknown[] = [], sent: unknown[] = []
    const bridge = new DesktopControlIpcBridge({ isAvailable: () => true,
      sendRequest: input => sent.push(input), sendCancellation: input => cancellations.push(input) })
    let settled = false
    const pending = bridge.execute(request).then(value => { settled = true; return { ok: true, value } },
      error => { settled = true; return { ok: false, error } })
    try {
      expect(sent).toEqual([request])
      await vi.advanceTimersByTimeAsync(AGENTMUX_CONTROL_REQUEST_TIMEOUT_MS - 1)
      expect(settled).toBe(false); expect(cancellations).toEqual([])
      await vi.advanceTimersByTimeAsync(1)
      expect(cancellations).toEqual([{ requestId: request.requestId, code: 'CONTROL_TIMEOUT', message: 'Desktop Control request timed out.' }])
      expect(settled).toBe(true)
      expect(await pending).toMatchObject({ ok: false, error: { code: 'CONTROL_TIMEOUT' } })
      const region = { kind: 'view' as const, tabId: 'original-tab', regionId: 'original-region', workspaceId: 'original-workspace',
        bounds: { x: 0, y: 0, width: 1, height: 1 }, neighbors: {
          left: { kind: 'none' as const }, right: { kind: 'none' as const }, up: { kind: 'none' as const }, down: { kind: 'none' as const }
        } }
      expect(bridge.accept({ requestId: request.requestId, ok: true, result: operation === 'inspect.tab'
        ? { operation, tab: { tabId: region.tabId, workspaceId: region.workspaceId, regions: [region] } }
        : { operation, region } })).toBe(false)
      expect(cancellations).toHaveLength(1)
    } finally { bridge.dispose(); await pending }
  })

  it('cancels the Renderer transaction when a long request times out and ignores its late response', async () => {
    vi.useFakeTimers()
    const sent: unknown[] = []
    const cancellations: unknown[] = []
    const bridge = new DesktopControlIpcBridge({
      isAvailable: () => true,
      sendRequest: (request) => sent.push(request),
      sendCancellation: (cancellation) => cancellations.push(cancellation)
    })

    const pending = bridge.execute(openRequest('open-timeout'))
    const rejected = expect(pending).rejects.toMatchObject({ code: 'CONTROL_TIMEOUT' })
    expect(sent).toHaveLength(1)
    // 不硬写 60_000：那会是这个预算的第三份手抄（core 两条路各一份 + 测试一份），于是把其中一处
    // 改掉时测试照旧绿。这里问的是「这条路等的就是 core 说的那个数」。
    await vi.advanceTimersByTimeAsync(agentMuxControlTimeoutMs('agent.open'))

    await rejected
    expect(cancellations).toEqual([{
      requestId: 'open-timeout',
      code: 'CONTROL_TIMEOUT',
      message: 'Desktop Control request timed out.'
    }])
    expect(bridge.accept({
      requestId: 'open-timeout',
      ok: true,
      result: {
        operation: 'agent.open',
        requestId: 'open-timeout', outcome: 'opened', from: null,
        to: { spaceId: 'space', zoneId: 'caller-zone', tabId: 'late-tab',
          regionId: 'late-region', workspaceId: 'workspace', displayWorkspaceId: 'workspace', groupId: 'group' },
        agent: { agentSessionId: 'late', runId: 'late-run', providerId: 'codex',
          executorId: 'codex', hostId: 'local', cwd: _hygiene_fixturePath("repo"),
          createOperationId: 'open-timeout', initialPrompt: 'not-requested' },
        resource: null,
        save: { layoutApplied: true, clientStateWritten: true,
          storageFlushRequested: true, diskDurability: 'unconfirmed', reason: null },
        issues: []
      }
    })).toBe(false)
  })

  it('cancels every pending Renderer transaction when the owner is disposed', async () => {
    const cancellations: unknown[] = []
    const bridge = new DesktopControlIpcBridge({
      isAvailable: () => true,
      sendRequest: () => {},
      sendCancellation: (cancellation) => cancellations.push(cancellation)
    })
    const pending = bridge.execute(inspectRequest('dispose-me'))
    const rejected = expect(pending).rejects.toMatchObject({ code: 'CONTROL_UNAVAILABLE' })

    bridge.dispose()

    await rejected
    expect(cancellations).toEqual([expect.objectContaining({ requestId: 'dispose-me' })])
  })
})

/**
 * 等待预算是**一处**，两条到达路共用。
 *
 * 同一条 `amux agent open` 有两条到达执行方的路，各有一个等待方：CLI→daemon 的 socket
 * （core 的 control-host），以及 Renderer 拥有屏幕时 main→Renderer 的这条 IPC 桥。此前两侧各手抄
 * `2_000` / `60_000`，而**「哪些操作算慢」在 core 是命名函数、在桥这边被内联展开成同样的四项析取**。
 * 后果：加一个慢操作（将来的 `open.file` 等磁盘、`arrange` 等布局落定）时，只改 core 那个函数的人
 * 会得到一个全绿的仓库，而这条路静默给它 2 秒——用户看到的是「同一个命令有时能开出来、有时报
 * CONTROL_TIMEOUT」，差别只在当时是谁拥有屏幕。取值手抄会漂移，判据手抄同样会且更难看出来。
 *
 * 上面那条行为测试已经用 `agentMuxControlTimeoutMs('agent.open')` 推进定时器，所以桥**取的数**有人守。
 * 下面补的是它守不住的那一层：桥有没有真的**从那一处取**，还是自己又算了一遍恰好相等的数。
 */
describe('Control 等待预算只有一处', () => {
  it('长操作等长预算、短操作等短预算——取值本身', () => {
    expect(agentMuxControlTimeoutMs('agent.open')).toBe(AGENTMUX_CONTROL_LONG_REQUEST_TIMEOUT_MS)
    expect(agentMuxControlTimeoutMs('inspect.tab')).toBe(AGENTMUX_CONTROL_REQUEST_TIMEOUT_MS)
    // 自检：两个预算相等时上面两条恒真，整族退化成装饰。
    expect(
      AGENTMUX_CONTROL_LONG_REQUEST_TIMEOUT_MS,
      '长短预算相等，这一族分辨不出任何东西'
    ).toBeGreaterThan(AGENTMUX_CONTROL_REQUEST_TIMEOUT_MS)
  })

  it('慢的是「要等外面」的那些，快的是只读/只动本地状态的', () => {
    // 等进程、composer、Provider 或进程收尾用长档；只读、布局和信号用短档。
    // 到期说明未及时得到完整回复，不证明 owner 已坏。
    for (const operation of ['agent.open', 'open.terminal', 'open.browser', 'message.pending.send', 'resume', 'stop'] as const) {
      expect(isLongAgentMuxControlOperation(operation), `${operation} 要等外面，必须走长预算`).toBe(true)
    }
    for (const operation of ['inspect.tab', 'inspect.region', 'focus', 'arrange', 'list.agents'] as const) {
      expect(isLongAgentMuxControlOperation(operation), `${operation} 只读或只动本地状态，不该占长预算`).toBe(false)
    }
  })

  it.each(['agent.open', 'inspect.tab'] as const)('桥按 Core 给 %s 的预算取消等待', async operation => {
    vi.useFakeTimers()
    const budget = vi.mocked(agentMuxControlTimeoutMs)
    budget.mockClear().mockReturnValueOnce(37)
    const cancellations: string[] = []
    const bridge = new DesktopControlIpcBridge({ isAvailable: () => true,
      sendRequest: () => {}, sendCancellation: input => cancellations.push(input.requestId) })
    try {
      const pending = bridge.execute(operation === 'agent.open' ? openRequest('timed') : inspectRequest('timed'))
        .catch(error => error)
      expect(budget).toHaveBeenCalledWith(operation)
      await vi.advanceTimersByTimeAsync(36)
      expect(cancellations).toEqual([])
      await vi.advanceTimersByTimeAsync(1)
      expect(cancellations).toEqual(['timed'])
      expect(await pending).toMatchObject({code:'CONTROL_TIMEOUT'})
    } finally { bridge.dispose(); budget.mockReset() }
  })
})

it('authorizes delegated navigation only on delivery to the original document and retires stale tickets', async () => {
  const sent: (string | undefined)[] = []
  const bridge = new DesktopControlIpcBridge({ isAvailable: () => true,
    sendRequest: (_, ticket) => sent.push(ticket), sendCancellation: () => {} })
  const request = { schemaVersion: AGMUX_CONTROL_SCHEMA_VERSION, requestId: 'navigation',
    operation: 'focus', target: { kind: 'surface', surface: 'human-context' }, inputPolicy: 'preserve' } as const
  const cancel = new AbortController()
  const first = vi.fn(async () => {})
  const queued = bridge.execute(request, cancel.signal, first)
  expect(sent[0]).toBeTruthy()
  cancel.abort()
  await expect(queued).rejects.toMatchObject({code:'CONTROL_UNAVAILABLE'})
  const expired = vi.fn(async () => { throw new Error('Document changed') })
  const changed = bridge.execute(request, undefined, expired)
  expect(await bridge.admitPageFocus(request.requestId, sent[0]!)).toBe(false)
  expect(expired).not.toHaveBeenCalled()
  expect(first).not.toHaveBeenCalled()
  expect(await bridge.admitPageFocus(request.requestId, sent[1]!)).toBe(false)
  await expect(changed).rejects.toThrow('Document changed')
  const current = bridge.execute(request, undefined, first)
  expect(await bridge.admitPageFocus(request.requestId, sent[2]!)).toBe(true)
  expect(await bridge.admitPageFocus(request.requestId, sent[2]!)).toBe(false)
  expect(first).toHaveBeenCalledOnce()
  bridge.dispose()
  await expect(current).rejects.toMatchObject({code:'CONTROL_UNAVAILABLE'})
})
