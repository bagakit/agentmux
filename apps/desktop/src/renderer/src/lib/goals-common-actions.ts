import { promptLibrary } from '@agentmux/core/prompt-library'
import { mintObjectId } from '@agentmux/core/object-id'
import type { AppConfig, ComposerShortcut, GoalsCommonActionRef, GoalsCommonActionsConfig } from '../../../shared/contracts'
import { resolveComposerShortcuts } from '../../../shared/composer-shortcut-library'
import { configuredExecutors, type ConfiguredExecutor } from './executors'
import { GOAL_EXPLORATION_ACTIONS, goalExplorationNextText, type GoalExplorationProject } from './goals-entry-actions'
import { resolveGoalsCommonActions } from '@agentmux/host/goals-preferences'
export { DEFAULT_GOALS_COMMON_ACTIONS } from '@agentmux/host/goals-preferences'

export const commonActionKey = (ref: GoalsCommonActionRef): string => `${ref.kind}:${ref.id}`
export const commonActionsDirectory = (config: AppConfig | null): GoalsCommonActionsConfig => resolveGoalsCommonActions(config?.goalsCommonActions)
export type GoalsCommonAction = {
  ref: GoalsCommonActionRef; key: string; body: string; label: string
  executor?: ConfiguredExecutor | undefined; initialExecutor?: boolean; project?: GoalExplorationProject; reason?: string; conditional?: boolean
}

/** Resolve one directory or chooser against its own snapshot. Built-ins never read the Prompt library. */
export function createGoalsCommonActionResolver(config: AppConfig | null, project: GoalExplorationProject | null, primaryExecutorId?: string, initialExecutor = false) {
  const primaryExecutor = configuredExecutors(config).find(executor => executor.id === primaryExecutorId)
  let library: ReturnType<typeof promptLibrary<ComposerShortcut>> | undefined
  return (ref: GoalsCommonActionRef): GoalsCommonAction => {
    const key = commonActionKey(ref)
    if (ref.kind === 'builtin') {
      if (ref.id === 'next') return { ref, key, label: '项目的下一步', body: project ? goalExplorationNextText(project) : '根据项目情况，建议我下一步应该做什么', executor: primaryExecutor, initialExecutor, ...(project ? { project } : { conditional: true, reason: '打开过项目后显示' }) }
      const action = GOAL_EXPLORATION_ACTIONS.find(action => action.id === ref.id)!
      return { ref, key, body: action.text, label: ref.id === 'understand' ? '了解我并给我建议' : '尝试一个项目', executor: primaryExecutor, initialExecutor }
    }
    library ??= promptLibrary(resolveComposerShortcuts(config))
    const prompt = library.resolved.get(ref.id)
    const issue = library.problems.get(ref.id)
    if (issue) return { ref, key, label: ref.id, body: '', reason: issue }
    if (!prompt) return { ref, key, label: '指令已删除', body: '', reason: '原指令已从指令库删除，可以移出常用操作。' }
    const incompatible = prompt.providerId && primaryExecutor && primaryExecutor.providerId !== prompt.providerId
    return { ref, key, label: prompt.label, body: prompt.body, executor: incompatible ? undefined : primaryExecutor, initialExecutor,
      ...(incompatible ? { reason: `主 Mote 的 ${primaryExecutor.label} 不适用 ${prompt.providerId}，请先在主 Mote 中选择适用 Agent。` }
        : prompt.providerId && !primaryExecutor ? { reason: `主 Mote 的 Agent 尚未确认，请先选择适用 ${prompt.providerId} 的 Agent。` } : {}) }
  }
}

/** Only the body is required by this entry; helper fields meet the original library contract. */
export function createCommonActionPrompt(body: string, prompts: readonly ComposerShortcut[], id = mintObjectId()): ComposerShortcut {
  const used = new Set(prompts.map(prompt => prompt.keyword))
  const base = `action-${id.replace(/^prompt-/, '').slice(0, 8)}`
  let keyword = base, suffix = 2
  while (used.has(keyword)) keyword = `${base}-${suffix++}`
  return { id, keyword, label: body.trim().split('\n').find(line => line.trim())?.slice(0, 48) || '新操作', body }
}
