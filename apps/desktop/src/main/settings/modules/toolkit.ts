import {
  PERFORMANCE_STATUS_BAR_IDS, PERFORMANCE_STATUS_METRICS, DEFAULT_PERFORMANCE_PREFERENCES, resolvePerformancePreferences,
  MOBILE_CONNECTION_STATUS_BAR_IDS, DEFAULT_MOBILE_CONNECTION_PREFERENCES, resolveMobileConnectionPreferences,
  AGENT_OBSERVATION_METRICS, DEFAULT_AGENT_OBSERVATION_PREFERENCES, resolveAgentObservationPreferences, type AgentObservationPreferences
} from '../../../shared/toolkit-preferences.js'
import { configValuesEqual } from '../../../shared/config-edit.js'
import type { AppConfig } from '../../../shared/contracts.js'
import { agentObservationScopeSchema } from '../../config-store.js'
import { booleanSetting, enumSetting, invalid, textSetting, type ScalarSetting } from '../scalar-setting.js'

const patchObservation = (config: AppConfig, patch: Partial<AgentObservationPreferences>): AppConfig => ({
  ...config, toolkit: { ...config.toolkit, agentObservation: { ...config.toolkit?.agentObservation, ...patch } }
})

const scopeKey = 'toolkit.agentObservation.scope'
// Scalar settings carry a whole structured address as JSON, just like goals.workflow.reviewer.
const observationScope: ScalarSetting = {
  key: scopeKey,
  entry: config => ({
    key: scopeKey, kind: 'string', value: JSON.stringify(resolveAgentObservationPreferences(config).scope),
    default: JSON.stringify(DEFAULT_AGENT_OBSERVATION_PREFERENCES.scope)
  }),
  apply(config, text) {
    let value: unknown
    try { value = JSON.parse(text) } catch { throw invalid(scopeKey, text) }
    const parsed = agentObservationScopeSchema.safeParse(value)
    if (!parsed.success) throw invalid(scopeKey, text)
    return configValuesEqual(parsed.data, resolveAgentObservationPreferences(config).scope) ? config : patchObservation(config, { scope: parsed.data })
  }
}

export const toolkitSettings = [
  booleanSetting('toolkit.agentObservation.enabled', DEFAULT_AGENT_OBSERVATION_PREFERENCES.enabled,
    config => resolveAgentObservationPreferences(config).enabled, (config, enabled) => patchObservation(config, { enabled })),
  observationScope,
  enumSetting('toolkit.agentObservation.sessionMetric', AGENT_OBSERVATION_METRICS, DEFAULT_AGENT_OBSERVATION_PREFERENCES.metric,
    config => resolveAgentObservationPreferences(config).metric, (config, metric) => patchObservation(config, { metric })),
  booleanSetting('toolkit.mobileConnection.enabled', DEFAULT_MOBILE_CONNECTION_PREFERENCES.enabled,
    config => resolveMobileConnectionPreferences(config).enabled,
    (config, enabled) => ({ ...config, toolkit: { ...config.toolkit, mobileConnection: { ...resolveMobileConnectionPreferences(config), enabled } } })),
  enumSetting('toolkit.mobileConnection.statusBar', MOBILE_CONNECTION_STATUS_BAR_IDS, DEFAULT_MOBILE_CONNECTION_PREFERENCES.statusBar,
    config => resolveMobileConnectionPreferences(config).statusBar,
    (config, statusBar) => ({ ...config, toolkit: { ...config.toolkit, mobileConnection: { ...resolveMobileConnectionPreferences(config), statusBar } } })),
  booleanSetting('toolkit.mobileConnection.showActiveDevices', false,
    config => resolveMobileConnectionPreferences(config).showActiveDevices ?? false,
    (config, showActiveDevices) => ({ ...config, toolkit: { ...config.toolkit, mobileConnection: { ...resolveMobileConnectionPreferences(config), showActiveDevices } } })),
  booleanSetting('toolkit.performance.enabled', DEFAULT_PERFORMANCE_PREFERENCES.enabled,
    config => resolvePerformancePreferences(config).enabled,
    (config, enabled) => ({ ...config, toolkit: { ...config.toolkit, performance: { ...resolvePerformancePreferences(config), enabled } } })),
  enumSetting('toolkit.performance.statusBar', PERFORMANCE_STATUS_BAR_IDS, DEFAULT_PERFORMANCE_PREFERENCES.statusBar,
    config => resolvePerformancePreferences(config).statusBar,
    (config, statusBar) => ({ ...config, toolkit: { ...config.toolkit, performance: { ...resolvePerformancePreferences(config), statusBar } } })),
  ...PERFORMANCE_STATUS_METRICS.map(({ id }) => booleanSetting(`toolkit.performance.statusMetrics.${id}`, false,
    config => resolvePerformancePreferences(config).statusMetrics?.[id] ?? false,
    (config, shown) => {
      const performance = resolvePerformancePreferences(config)
      return { ...config, toolkit: { ...config.toolkit, performance: { ...performance, statusMetrics: { ...performance.statusMetrics, [id]: shown } } } }
    })),
  textSetting('toolkit.performance.networkInterface', config => resolvePerformancePreferences(config).networkInterface ?? '',
    (config, networkInterface) => ({ ...config, toolkit: { ...config.toolkit, performance: { ...resolvePerformancePreferences(config), networkInterface } } }),
    value => /^[a-zA-Z0-9_.:-]{0,64}$/u.test(value))
] satisfies readonly ScalarSetting[]
