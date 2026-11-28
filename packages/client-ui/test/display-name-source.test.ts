import { describe, expect, it } from 'vitest'
import { resolveAgentPresentationName } from '../src/lib/display-name'

describe('resolveAgentPresentationName', () => {
  it.each(['manual', 'launch', 'derived', 'retained'] as const)('preserves authoritative durable label source %s via durableLabel or matching userName', source => {
    expect(resolveAgentPresentationName({
      userName: '  [Recall] 审查阅读点  ',
      durableLabel: { value: ' [Recall] 审查阅读点 ', source },
      firstPrompt: 'ignored prompt',
      fallback: 'Codex · repo'
    })).toEqual({ name: '[Recall] 审查阅读点', nameSource: source })

    expect(resolveAgentPresentationName({
      durableLabel: { value: ' [Recall] 审查阅读点 ', source },
      firstPrompt: 'ignored prompt',
      fallback: 'Codex · repo'
    })).toEqual({ name: '[Recall] 审查阅读点', nameSource: source })
  })

  it('omits nameSource rather than fabricating manual when a displayed override has no matching durable label', () => {
    for (const durableLabel of [null, undefined, { value: null, source: 'manual' as const }, { value: 'Different saved label', source: 'manual' as const }]) {
      const result = resolveAgentPresentationName({ userName: 'Local unconfirmed override', durableLabel, fallback: 'Codex · repo' })
      expect(result).toEqual({ name: 'Local unconfirmed override' })
      expect(Object.hasOwn(result, 'nameSource')).toBe(false)
    }
  })

  it('distinguishes launch, promptTitle, firstPrompt, and fallback', () => {
    expect(resolveAgentPresentationName({
      launchName: 'Launch task',
      firstPrompt: 'first prompt',
      fallback: 'Codex · repo'
    })).toEqual({ name: 'Launch task', nameSource: 'launch' })

    expect(resolveAgentPresentationName({
      userName: undefined,
      durableLabel: { value: null, source: 'manual' },
      promptTitle: 'Committed first input title',
      fallback: 'Codex · repo'
    })).toEqual({ name: 'Committed first input title', nameSource: 'prompt' })

    expect(resolveAgentPresentationName({
      durableLabel: { value: null, source: 'manual' },
      firstPrompt: 'Investigate flaky restart recovery',
      fallback: 'Codex · repo'
    })).toEqual({ name: 'Investigate flaky restart recovery', nameSource: 'prompt' })

    expect(resolveAgentPresentationName({
      fallback: 'Antigravity · agentmux'
    })).toEqual({ name: 'Antigravity · agentmux', nameSource: 'fallback' })
  })
})
