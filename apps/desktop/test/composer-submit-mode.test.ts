import { fixturePath as _hygiene_fixturePath } from "../scripts/lib/fixture-values.mjs"
import { describe, expect, it } from 'vitest'
import type { SessionSnapshot } from '../src/shared/contracts.js'
import { composerSubmitMode } from '../src/renderer/src/lib/composer-submit-mode.js'

function agentSession(
  overrides: Partial<Extract<SessionSnapshot, { kind: 'agent' }>> = {}
): Extract<SessionSnapshot, { kind: 'agent' }> {
  return {
    id: 'agent-1',
    kind: 'agent',
    providerId: 'codex',
    executorId: 'codex',
    capabilities: {
      terminal: true,
      timeline: 'complete-events',
      permission: 'observe',
      providerResume: true,
      replyCorrelation: 'none'
    },
    hostId: 'local',
    workspacePath: _hygiene_fixturePath("repo"),
    label: 'Codex',
    createdAt: 1,
    updatedAt: 1,
    agentSessionUpdatedAt: 1,
    processState: 'running',
    status: { state: 'working', source: 'native-hook', observedAt: 1 },
    latestOutputBytes: 0,
    control: { kind: 'agent', hostId: 'local', agentSessionId: 'agent-1', run: { runId: 'run-1' } },
    ...overrides
  }
}

const pendingInteraction: Extract<SessionSnapshot, { kind: 'agent' }>['pendingInteraction'] = {
  kind: 'permission',
  id: 'permission-1',
  agentSessionId: 'agent-1',
  title: 'Allow command?',
  options: [{ id: 'allow', label: 'Allow', kind: 'allow-once' }],
  evidence: { source: 'native-hook', observedAt: 2, run: { runId: 'run-1' }, hookReceiptId: 'permission-1' }
}

describe('composerSubmitMode', () => {
  it('keeps the draft and input available when the ended Agent’s original identity is unconfirmed', () => {
    const mode = composerSubmitMode(agentSession({ processState: 'exited', status: {
      state: 'error', source: 'run-process', observedAt: 2,
      continuity: 'unavailable', continuityReason: 'native-handle-unavailable',
    } }))
    expect(mode).toEqual({ canType: true, canSubmit: true, workingTurn: false,
      placeholder: 'Your draft is kept. The original conversation is unconfirmed…' })
  })

  it('keeps the working-turn fact independent of submit eligibility', () => {
    // The bug this whole module exists to fix: one !isWorking flag decided both questions, so a running
    // Agent could only be interrupted, never steered. These are different questions and must not agree.
    const mode = composerSubmitMode(agentSession({ status: { state: 'working', source: 'native-hook', observedAt: 1 } }))

    expect(mode.canType).toBe(true)
    expect(mode.canSubmit).toBe(true)
    expect(mode.workingTurn).toBe(true)
    expect(mode.placeholder).toBe('Ask, steer, or paste a command…')
  })

  it('offers Send, not Stop, for an idle running Agent', () => {
    const mode = composerSubmitMode(agentSession({ status: { state: 'running', source: 'run-process', observedAt: 1 } }))

    expect(mode.canType).toBe(true)
    expect(mode.canSubmit).toBe(true)
    expect(mode.workingTurn).toBe(false)
  })

  it('keeps Send usable while an interaction is pending; the caller queues it until the request ends', () => {
    const mode = composerSubmitMode(
      agentSession({ status: { state: 'waiting', source: 'native-hook', observedAt: 2 }, pendingInteraction })
    )

    // A pending request is a timing fact: Core still refuses input to the open dialog, and the
    // composer routes this submit into the queue. Taking Send away here guarded nothing.
    expect(mode.canType).toBe(true)
    expect(mode.canSubmit).toBe(true)
    // The placeholder names where the answer goes, and when this message will go out.
    expect(mode.placeholder).toBe('Answer the Agent request in its card; messages here send after it ends…')
  })

  it('keeps the queue available without pointing to a card that cannot answer the original request', () => {
    const mode = composerSubmitMode(agentSession({ pendingInteraction, interactionResponseUnavailableReason: 'Callback closed' }))
    expect(mode).toMatchObject({ canType: true, canSubmit: true })
    expect(mode.placeholder).toContain('original terminal')
    expect(mode.placeholder).not.toContain('card')
  })

  it('keeps Stop reachable while a pending card is up on a working Agent', () => {
    // A turn is still in flight, so the primary action stays Stop: Send and Stop are independent axes.
    const mode = composerSubmitMode(
      agentSession({ status: { state: 'working', source: 'native-hook', observedAt: 2 }, pendingInteraction })
    )

    expect(mode.canSubmit).toBe(true)
    expect(mode.workingTurn).toBe(true)
  })

  it('cannot type when the Agent snapshot is missing', () => {
    const mode = composerSubmitMode(undefined)

    expect(mode.canType).toBe(false)
    expect(mode.canSubmit).toBe(false)
    expect(mode.placeholder).toBe('Agent is connecting…')
  })

  it('cannot type when forceDisabled, regardless of a live working Agent', () => {
    const mode = composerSubmitMode(agentSession(), true)

    expect(mode.canType).toBe(false)
    expect(mode.canSubmit).toBe(false)
  })

  it('never lets an output-channel error gate a running composer, on ANY evidence source', () => {
    // RED-LINES.md 判定流程: greying a `running` Agent takes away an ability the daemon still honours —
    // writeAgentInput / recoverableInput reach the process regardless of the output attachment. "绕过我这段
    // 代码，这条路还能不能通？ → 能" ⇒ blocking here is the red line (原则 11 第 2 类 written as 第 1 类).
    //
    // 遍历全部三个 source 而不是只钉 run-process：reducer 对每一次 scoped agent-error 都把 state 翻成
    // 'error' 并盖一个 source，只守一侧的话换个 source 就漏。三者都不意味着「进程 running 时 Agent 不再
    // 收字节」——hook-install / launch-prompt / timeline-persist 走 'user'，prompt-readiness / OUTPUT_GAP
    // 走 'terminal-output'，实时输出故障走 'run-process'。
    //
    // run-process 这一档尤其分不得：两种故障落到这里是同一个快照 { state:'error', source:'run-process' }，
    // 因为 reducer 丢掉了 error code（SessionStatus 没有 code 字段）：
    //   (a) 通道活着但不连续：observation_discontinuity / tmux 建议事件带来的 CTXMUX_EVENT_INVALID，
    //       泵继续跑、输出继续流。锁住它就是当初报上来的那个 bug。
    //   (b) 通道真死了：RECONNECT_REATTACH_FAILED。输入照样到得了 Agent；诚实的信号是一条服务窗
    //       （「输出可能没在显示 — 把这块 pane 切到 Activity 再切回来即可重新附着」），不是一个锁死的
    //       输入框。那句恢复动作刻意不点名 Resume：running 的 Run 判出 reattachable 直接返回，不走 attach。
    // 既然分不清，就不该假装分得清。插回 `if (status.state==='error' && status.source==='run-process')
    // canType:false` 会让这条变红。
    for (const source of ['user', 'terminal-output', 'run-process'] as const) {
      const mode = composerSubmitMode(
        agentSession({ processState: 'running', status: { state: 'error', source, observedAt: 3 } })
      )

      expect(mode.canType).toBe(true)
      expect(mode.canSubmit).toBe(true)
      expect(mode.placeholder).toBe('Ask, steer, or paste a command…')
    }
  })

  it('keeps the draft but does not offer Send when there is no native conversation to continue', () => {
    // Send would only drive a recovery Core has already answered with a final fact. The draft stays
    // writable and kept; the surface's one primary action starts a new conversation instead.
    const mode = composerSubmitMode(agentSession({ processState: 'exited',
      status: { state: 'error', source: 'run-process', observedAt: 3, continuity: 'unavailable', continuityReason: 'native-conversation-absent' } }))

    expect(mode.canType).toBe(true)
    expect(mode.canSubmit).toBe(false)
    expect(mode.workingTurn).toBe(false)
    expect(mode.placeholder).not.toMatch(/restore/iu)
  })

  it('still offers Send to restore an ended Session whose native conversation exists', () => {
    const mode = composerSubmitMode(agentSession({ processState: 'exited', status: { state: 'exited', source: 'run-process', observedAt: 3 } }))

    expect(mode.canSubmit).toBe(true)
    expect(mode.placeholder).toBe('Send to restore this Agent…')
  })
})
