import { PERFORMANCE_STATUS_BAR_IDS, PERFORMANCE_STATUS_METRICS, DEFAULT_PERFORMANCE_PREFERENCES, resolvePerformancePreferences, MOBILE_CONNECTION_STATUS_BAR_IDS, DEFAULT_MOBILE_CONNECTION_PREFERENCES, resolveMobileConnectionPreferences } from '../../../shared/toolkit-preferences.js'
import { booleanSetting, enumSetting, textSetting, type ScalarSetting } from '../scalar-setting.js'

export const toolkitSettings = [
  booleanSetting('toolkit.agentObservation.enabled', false,
    config => config.toolkit?.agentObservation?.enabled ?? false,
    (config, enabled) => ({ ...config, toolkit: { ...config.toolkit, agentObservation: { enabled } } })),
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
