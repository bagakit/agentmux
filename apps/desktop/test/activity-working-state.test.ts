import { describe, expect, it } from 'vitest'
import { projectConversationRecords } from '@agentmux/core/conversation'
import type { AgentDisplayState, AgentSessionHistoryItem } from '@agentmux/core'
import type { AgentTimelineItem } from '../src/shared/contracts.js'
import {
  showEmptyState,
  showWorkingIndicator,
  turnWorking
} from '@agentmux/client-ui/activity-working-state'

// 要修的那一幕：刚发完 prompt，首行还没落地，窗格显示「暂无活动」——看上去是空的、停的。

function item(overrides: Partial<AgentTimelineItem> = {}): AgentTimelineItem {
  return {
    id: 'i1',
    agentSessionId: 'agent-1',
    kind: 'assistant_message',
    status: 'complete',
    source: 'native-hook',
    createdAt: 1,
    updatedAt: 1,
    title: 'Assistant response',
    ...overrides
  }
}


describe('turn 在不在工作', () => {
  it('starting 与 working 算在工作', () => {
    expect(turnWorking('starting')).toBe(true)
    expect(turnWorking('working')).toBe(true)
  })

  it('其余状态都不算', () => {
    const idle: AgentDisplayState[] = ['running', 'disconnected', 'waiting', 'blocked', 'done', 'exited']
    for (const state of idle) expect(turnWorking(state)).toBe(false)
  })

  it('状态未知时不算在工作——不猜', () => {
    expect(turnWorking(undefined)).toBe(false)
  })
})

describe('「在进行」指示', () => {
  it('刚发完 prompt、还没有任何条目时就显示——这正是今天最刺眼的那一幕', () => {
    expect(showWorkingIndicator('working', [])).toBe(true)
  })

  it('仅原来源的本轮正文可以收起提示，即使另一个原生会话复用了同一个回合 ID', () => {
    const source = { providerId: 'codex', nativeSessionId: 'native-A' }
    const turnId = 'shared-turn'
    const reply: AgentSessionHistoryItem = { id: 'response', kind: 'assistant-message', turnId, contentParts: [{ kind: 'text', text: 'Original reply' }] }
    const records = projectConversationRecords({ executionHostId: 'local', agentSessionId: 'agent-1',
      historyPage: { agentSessionId: 'agent-1', source, items: [reply], nextCursor: null } })
    const handle = { kind: 'provider' as const, providerId: source.providerId, sessionId: source.nativeSessionId }
    expect(records).toHaveLength(1)
    expect(showWorkingIndicator('working', records, turnId, handle)).toBe(false)
    expect(showWorkingIndicator('working', records, turnId, { ...handle, sessionId: 'native-B' })).toBe(true)
    expect(showWorkingIndicator('working', records, turnId)).toBe(true)
  })

  it('没在工作就不显示，哪怕时间轴是空的', () => {
    expect(showWorkingIndicator('done', [])).toBe(false)
    expect(showWorkingIndicator(undefined, [])).toBe(false)
  })
})

describe('空状态', () => {
  it('真的没有活动、也没在工作时才显示', () => {
    expect(showEmptyState('done', [])).toBe(true)
  })

  it('正在想的时候绝不显示空状态——这是本 task 要修的那一幕', () => {
    expect(showEmptyState('working', [])).toBe(false)
    expect(showEmptyState('starting', [])).toBe(false)
  })

  it('有条目时不显示空状态', () => {
    expect(showEmptyState('done', [item()])).toBe(false)
  })
})
