import { APP_PAGE_ACTIONS, HUMAN_CONTEXT_PAGE_KEY, type HumanContextPageDefaults } from '@agentmux/core/control'
import type { ConfigOwner } from '../../config-owner.js'
import { booleanSetting } from '../scalar-setting.js'

export const humanContextSettings = APP_PAGE_ACTIONS.map(action => booleanSetting(
  `${HUMAN_CONTEXT_PAGE_KEY}.${action}`, true,
  config => config.humanContext?.agentPage?.[action] ?? true,
  (config, enabled) => ({ ...config, humanContext: { ...config.humanContext,
    agentPage: { ...config.humanContext?.agentPage, [action]: enabled } } })
))

export function observeHumanContextPageDefaults(owner: Pick<ConfigOwner, 'current' | 'subscribe'>) {
  return (update: (defaults: HumanContextPageDefaults) => void) => {
    update(owner.current.humanContext?.agentPage ?? {})
    return owner.subscribe((saved, previous) => {
      if (saved.humanContext?.agentPage !== previous.humanContext?.agentPage)
        update(saved.humanContext?.agentPage ?? {})
    })
  }
}
