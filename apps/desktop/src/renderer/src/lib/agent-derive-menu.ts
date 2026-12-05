import { agentDeriveRoutes, type AgentDeriveCatalogEntry } from '@agentmux/core/agent-derived-actions'

/** A task menu may sit beside the exact Agent menu. Present each custom action
 * only once, and resolve the same controls for the real menu and Settings. */
export function agentDeriveMenu(catalogue: readonly AgentDeriveCatalogEntry[], count: number, menu: 'agent' | 'tasks', hasAgentMenu = false) {
  return catalogue.flatMap(item => {
    if (item.hidden) return []
    const routes = agentDeriveRoutes(item, count, menu === 'tasks' ? 'material' : 'agent')
    if (!routes.length) return []
    if (menu === 'agent') {
      if (item.kind === 'preset') return []
    } else if (hasAgentMenu && item.kind !== 'preset') return []
    const direct = routes.some(route => route.trigger === 'launch-if-ready')
    return [{ ...item, routes, direct }]
  })
}
