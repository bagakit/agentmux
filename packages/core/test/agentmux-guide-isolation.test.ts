import { expect, it } from 'vitest'
import { guideActionsKnowledgeConsolidate } from '../src/generated/agentmux-guides.js'
import { MODULE_GUIDES } from '../src/generated/agentmux-guides-index.js'

it('lists modules and renders the requested guide without reading an unrelated broken body', async () => {
  const unselected = MODULE_GUIDES.settings.guide
  const original = Object.getOwnPropertyDescriptor(unselected, 'text')!
  const broken = 'x'.repeat(1_000_000) + '<!-- amux:generated command:missing.fact -->'
  let reads = 0
  Object.defineProperty(unselected, 'text', { configurable: true, get() { reads++; return broken } })
  try {
    // Include module initialization in the cost. The directory must still advertise the affected module.
    const skills = await import('../src/agentmux-cli-module-skills.js')
    expect(skills.agentMuxBaseSkill()).toContain('amux settings --skill')
    expect(skills.agentMuxModuleSkill('mote')).toContain('amux knowledge playbook consolidate')
    expect(skills.agentMuxPlaybook('actions/knowledge-consolidate').document).toBe(guideActionsKnowledgeConsolidate.text)
    expect(reads).toBe(0)
    expect(() => skills.agentMuxModuleSkill('settings')).toThrow('modules/settings: command:missing.fact')
    expect(reads).toBe(1)
    expect(skills.agentMuxPlaybook('actions/mote-pmo').document).toContain('amux goal create')
    expect(reads).toBe(1)
  } finally {
    Object.defineProperty(unselected, 'text', original)
  }
})
