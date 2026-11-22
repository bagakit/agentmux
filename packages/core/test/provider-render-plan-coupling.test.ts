import { describe, expect, it } from 'vitest'
import {
  AgentProviderRegistry,
  defineAgentProvider,
  type AgentProviderDefinition
} from '../src/agent-provider.js'
import { catalog } from '../src/providers/shared.js'
import type { AgentPromptInputPlan, AgentTerminalPromptRenderMatcher } from '../src/types.js'

const VALID_MATCHER: AgentTerminalPromptRenderMatcher = {
  frameStart: '[?2026h',
  activeComposer: '›',
  frameEnd: '[?2026l'
}

/** 一份最小但合法的 Provider 定义，套用一层覆盖来构造四种「匹配器在场 × 计划种类」组合。 */
function defineWith(overrides: {
  id: string
  matcher?: AgentTerminalPromptRenderMatcher
  plan?: (prompt: string) => AgentPromptInputPlan
}): AgentProviderDefinition {
  return {
    catalog: catalog({
      id: overrides.id,
      label: `Probe ${overrides.id}`,
      executable: overrides.id,
      expectedProcess: overrides.id,
      promptDelivery: 'positional-argv',
      hookStrategy: { kind: 'none' },
      resumeStrategy: { kind: 'none' },
      acpStrategy: { kind: 'none' },
      capabilities: {
        terminal: true, timeline: 'unavailable', permission: 'none',
        providerResume: false, replyCorrelation: 'none'
      }
    }),
    buildArgs: (prompt, args) => [...args, ...(prompt ? [prompt] : [])],
    hook: { rules: [] },
    ...(overrides.matcher ? { terminalPromptRender: overrides.matcher } : {}),
    ...(overrides.plan ? { planPromptInput: overrides.plan } : {})
  }
}

const renderThenSubmit = (prompt: string): AgentPromptInputPlan => ({
  kind: 'render-then-submit',
  payload: prompt,
  renderedText: prompt,
  submit: '\r'
})

const singlePhase = (prompt: string): AgentPromptInputPlan => ({ kind: 'single-phase', data: `${prompt}\r` })

describe('terminal input planning', () => {
  it('registers and discovers a provider without generating input', () => {
    const calls: string[] = []
    const provider = defineAgentProvider(defineWith({
      id: 'original-planner',
      plan(prompt) { calls.push(prompt); return singlePhase(prompt) }
    }))
    const registry = new AgentProviderRegistry([provider])
    expect(registry.list().map(entry => entry.id)).toEqual([provider.id])
    expect(calls).toEqual([])
    expect(registry.get(provider.id).planPromptInput('original body')).toEqual(singlePhase('original body'))
    expect(calls).toEqual(['original body'])
  })

  it('rejects only the actual render plan that lacks its matcher', () => {
    const provider = defineAgentProvider(defineWith({
      id: 'branching-input',
      plan: prompt => prompt === 'needs matcher' ? renderThenSubmit(prompt) : singlePhase(prompt)
    }))
    expect(() => provider.planPromptInput('needs matcher')).toThrow(expect.objectContaining({
      code: 'INVALID_AGENT_PROVIDER', detail: provider.id
    }))
    expect(provider.planPromptInput('ordinary body')).toEqual(singlePhase('ordinary body'))
  })

  it('requires a planner for a declared matcher', () => {
    expect(() => defineAgentProvider(defineWith({ id: 'missing-planner', matcher: VALID_MATCHER })))
      .toThrow(expect.objectContaining({ code: 'INVALID_AGENT_PROVIDER' }))
  })

  it('validates payload consumption on the input that selected that carrier', () => {
    const provider = defineAgentProvider(defineWith({
      id: 'missing-receipt',
      plan: prompt => prompt === 'phased body' ? {
        kind: 'payload-then-submit', payload: prompt, payloadText: prompt, submit: '\r', minimumSubmitDelayMs: 0
      } : singlePhase(prompt)
    }))
    expect(() => provider.planPromptInput('phased body')).toThrow(expect.objectContaining({ code: 'INVALID_AGENT_PROVIDER', detail: provider.id }))
    expect(provider.planPromptInput('ordinary body')).toEqual(singlePhase('ordinary body'))
  })

  it('exercises the built-in planners on representative inputs', () => {
    const providers = new AgentProviderRegistry().list()
    expect(providers.length).toBeGreaterThanOrEqual(12)
    expect(providers.some(provider => provider.terminalPromptRender)).toBe(true)
    for (const provider of providers) {
      for (const prompt of ['single line', 'first\nsecond', 'x'.repeat(801)]) {
        expect(provider.planPromptInput(prompt).kind === 'render-then-submit').toBe(Boolean(provider.terminalPromptRender))
      }
    }
  })
})
