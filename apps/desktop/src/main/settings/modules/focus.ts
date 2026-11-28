import { FOCUS_ADDRESSING_VIEWS, resolveFocusDefaultView, FOCUS_RECENT_ACTIVITY_HOURS, DEFAULT_FOCUS_RECENT_ACTIVITY_HOURS, resolveFocusRecentActivityHours, FOCUS_TOPIC_PRESENTATIONS, resolveFocusTopicPresentation, FOCUS_AGENT_PIN_MODES, resolveFocusAgentPinMode, FOCUS_LINK_DESTINATIONS, DEFAULT_FOCUS_LINK_DESTINATION, resolveFocusLinkDestination, FOCUS_REPLY_LINES, resolveFocusReplyLines, FOCUS_PREVIEW_TRIGGERS, resolveFocusPreviewTrigger, FOCUS_RECENT_INPUTS, resolveFocusRecentInputs, FOCUS_MAP_MOTION, resolveFocusMapMotion, FOCUS_SELECTION_FILL_PERCENT, FOCUS_SELECTION_BORDER_PERCENT, FOCUS_SELECTION_ACCENTS, DEFAULT_FOCUS_SELECTION_ACCENT, resolveFocusSelectionFillPercent, resolveFocusSelectionBorderPercent, resolveFocusSelectionAccent } from '../../../shared/focus-preferences.js'
import type { AppConfig } from '../../../shared/contracts.js'
import { enumSetting, integerSetting, invalid, type ScalarSetting } from '../scalar-setting.js'
import { parseFocusProjects } from '../../../shared/focus-project-preferences.js'
import { parseFocusZonePresentations } from '../../../shared/focus-zone-presentation.js'

export const focusSettings = [
  {
    key: 'focus.zonePresentations',
    entry(config: AppConfig) { return { key: this.key, kind: 'string' as const, value: JSON.stringify(config.focus?.zonePresentations ?? []), default: '[]' } },
    apply(config: AppConfig, value: string): AppConfig {
      const zonePresentations = parseFocusZonePresentations(JSON.parse(value))
      if (JSON.stringify(zonePresentations) === this.entry(config).value) return config
      return { ...config, focus: { recentActivityHours: resolveFocusRecentActivityHours(config.focus?.recentActivityHours), ...config.focus, zonePresentations } }
    }
  },
  {
    key: 'focus.recentActivityHours',
    entry(config: AppConfig) { return { key: this.key, kind: 'number' as const,
      value: resolveFocusRecentActivityHours(config.focus?.recentActivityHours),
      default: DEFAULT_FOCUS_RECENT_ACTIVITY_HOURS, enum: [...FOCUS_RECENT_ACTIVITY_HOURS] } },
    apply(config: AppConfig, value: string): AppConfig {
      const next = Number(value)
      if (!FOCUS_RECENT_ACTIVITY_HOURS.some(hours => String(hours) === value)) throw invalid(this.key, value)
      if (this.entry(config).value === next) return config
      return { ...config, focus: { ...config.focus, recentActivityHours: resolveFocusRecentActivityHours(next) } }
    }
  },
  enumSetting('focus.defaultView', FOCUS_ADDRESSING_VIEWS, resolveFocusDefaultView(undefined),
    config => resolveFocusDefaultView(config.focus?.defaultView),
    (config, defaultView) => ({ ...config, focus: { recentActivityHours: resolveFocusRecentActivityHours(config.focus?.recentActivityHours), ...config.focus, defaultView } })),
  enumSetting('focus.topicPresentation', FOCUS_TOPIC_PRESENTATIONS, resolveFocusTopicPresentation(undefined),
    config => resolveFocusTopicPresentation(config.focus?.topicPresentation),
    (config, topicPresentation) => ({ ...config, focus: { recentActivityHours: resolveFocusRecentActivityHours(config.focus?.recentActivityHours), ...config.focus, topicPresentation } })),
  enumSetting('focus.defaultAgentPinMode', FOCUS_AGENT_PIN_MODES, resolveFocusAgentPinMode(undefined),
    config => resolveFocusAgentPinMode(config.focus?.defaultAgentPinMode),
    (config, defaultAgentPinMode) => ({ ...config, focus: { recentActivityHours: resolveFocusRecentActivityHours(config.focus?.recentActivityHours), ...config.focus, defaultAgentPinMode } })),
  enumSetting('focus.linkDestination', FOCUS_LINK_DESTINATIONS, DEFAULT_FOCUS_LINK_DESTINATION,
    config => resolveFocusLinkDestination(config.focus?.linkDestination),
    (config, linkDestination) => ({ ...config, focus: { recentActivityHours: resolveFocusRecentActivityHours(config.focus?.recentActivityHours),
      ...config.focus, linkDestination } })),
  ...([
    ['replyLines', FOCUS_REPLY_LINES, resolveFocusReplyLines],
    ['recentInputs', FOCUS_RECENT_INPUTS, resolveFocusRecentInputs],
  ] as const).map(([field, choices, resolve]) => ({
    key: `focus.${field}`,
    entry(config: AppConfig) { return { key: this.key, kind: 'number' as const, value: resolve(config.focus?.[field]), default: resolve(undefined), enum: [...choices] } },
    apply(config: AppConfig, value: string): AppConfig {
      if (!choices.some(choice => String(choice) === value)) throw invalid(this.key, value)
      if (this.entry(config).value === Number(value)) return config
      return { ...config, focus: { recentActivityHours: resolveFocusRecentActivityHours(config.focus?.recentActivityHours), ...config.focus, [field]: Number(value) } }
    }
  })),
  enumSetting('focus.previewTrigger', FOCUS_PREVIEW_TRIGGERS, 'quick',
    config => resolveFocusPreviewTrigger(config.focus?.previewTrigger),
    (config, previewTrigger) => ({ ...config, focus: { recentActivityHours: resolveFocusRecentActivityHours(config.focus?.recentActivityHours), ...config.focus, previewTrigger } })),
  enumSetting('focus.mapMotion', FOCUS_MAP_MOTION, 'system',
    config => resolveFocusMapMotion(config.focus?.mapMotion),
    (config, mapMotion) => ({ ...config, focus: { recentActivityHours: resolveFocusRecentActivityHours(config.focus?.recentActivityHours), ...config.focus, mapMotion } })),
  integerSetting('focus.selectionFillPercent', FOCUS_SELECTION_FILL_PERCENT, FOCUS_SELECTION_FILL_PERCENT.default,
    config => resolveFocusSelectionFillPercent(config.focus?.selectionFillPercent),
    (config, selectionFillPercent) => ({ ...config, focus: { recentActivityHours: resolveFocusRecentActivityHours(config.focus?.recentActivityHours), ...config.focus, selectionFillPercent } })),
  integerSetting('focus.selectionBorderPercent', FOCUS_SELECTION_BORDER_PERCENT, FOCUS_SELECTION_BORDER_PERCENT.default,
    config => resolveFocusSelectionBorderPercent(config.focus?.selectionBorderPercent),
    (config, selectionBorderPercent) => ({ ...config, focus: { recentActivityHours: resolveFocusRecentActivityHours(config.focus?.recentActivityHours), ...config.focus, selectionBorderPercent } })),
  enumSetting('focus.selectionAccent', FOCUS_SELECTION_ACCENTS, DEFAULT_FOCUS_SELECTION_ACCENT,
    config => resolveFocusSelectionAccent(config.focus?.selectionAccent),
    (config, selectionAccent) => ({ ...config, focus: { recentActivityHours: resolveFocusRecentActivityHours(config.focus?.recentActivityHours), ...config.focus, selectionAccent } })),
  {
    key: 'focus.projects',
    entry(config: AppConfig) { return { key: this.key, kind: 'string' as const, value: JSON.stringify(config.focus?.projects ?? []), default: '[]' } },
    apply(config: AppConfig, value: string): AppConfig {
      const projects = parseFocusProjects(JSON.parse(value))
      if (JSON.stringify(projects) === this.entry(config).value) return config
      return { ...config, focus: { recentActivityHours: resolveFocusRecentActivityHours(config.focus?.recentActivityHours), ...config.focus, projects } }
    }
  },
] satisfies readonly ScalarSetting[]
