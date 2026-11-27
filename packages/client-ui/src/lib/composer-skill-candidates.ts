import type { AgentSkill } from '@agentmux/core'
import { encodeSemanticReference, semanticReferenceKind, semanticReferenceLabel } from './composer-semantic-reference.js'

export function composerSkillId(skill: AgentSkill): string {
  return `skill:${skill.source}:${skill.path}`
}

function skillSearchText(skill: AgentSkill): string {
  const source = skill.source === 'project' ? 'project 项目' : 'user 用户'
  return [skill.name, skill.description, source, skill.path, skill.version].filter(Boolean).join(' ')
}

export function matchingComposerSkills(skills: readonly AgentSkill[], query: string): AgentSkill[] {
  return skills.filter(skill => skillSearchText(skill).toLocaleLowerCase().includes(query))
}

export function composerSkillCandidate(skill: AgentSkill) {
  const kind = semanticReferenceKind(skill.path), token = `$${skill.name}`
  return { id: composerSkillId(skill), text: token, label: skill.name, kind,
    description: skill.description || skill.path, searchText: skillSearchText(skill),
    insertText: encodeSemanticReference({ token, label: semanticReferenceLabel(skill.name), kind,
      reference: kind === 'subcommand' ? skill.path : `@${skill.path}` }) }
}
