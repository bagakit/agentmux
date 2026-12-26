import { isSurveySiteNotesPreference, SURVEY_SITE_NOTES_KEY } from '@agentmux/core'
import { BROWSER_TOOLBAR_ITEM_ORDER } from '../../../shared/browser-toolbar.js'
import { DEFAULT_CONFIG } from '../../config-store.js'
import { booleanSetting, enumSetting, integerSetting, textSetting, invalid } from '../scalar-setting.js'
import { DEFAULT_SURVEY_THUMBNAIL_LAYOUT, SURVEY_THUMBNAIL_HEIGHT, SURVEY_THUMBNAIL_COLUMNS, resolveSurveyThumbnailLayout } from '../../../shared/survey-thumbnail-layout.js'
import { DEFAULT_SURVEY_BROWSING, SURVEY_GROUP_GAP_MINUTES, SURVEY_PAGE_GROUPINGS, resolveSurveyBrowsing, type SurveyBrowsingPreferences } from '../../../shared/survey-browsing.js'
import type { ScalarSetting } from '../scalar-setting.js'
import { browserAgentControlSettings } from './browser-agent-control.js'
import { BROWSER_NEW_PAGE_SCENES, BROWSER_NEW_PAGE_DESTINATIONS, BROWSER_NEW_PAGE_PLACEMENT_DEFAULTS, resolveBrowserNewPagePlacement } from '../../../shared/browser-new-page-placement.js'
import { validBrowserProfileExitCheckUrl } from '../../../shared/browser-profile-exit-check-url.js'
import { DEFAULT_BROWSER_START_PAGE, BROWSER_START_PAGE_TITLE_LIMIT, BROWSER_START_PAGE_SUBTITLE_LIMIT, BROWSER_START_PAGE_HISTORY_LIMIT, resolveBrowserStartPage, validBrowserStartPageText, validBrowserStartPageImage, validBrowserStartPageHistoryLimit, type BrowserStartPageConfig } from '../../../shared/browser-start-page.js'

const writeStartPage = <K extends keyof BrowserStartPageConfig>(config: Parameters<ScalarSetting['entry']>[0], key: K, value: BrowserStartPageConfig[K]) =>
  ({ ...config, browser: { ...config.browser, startPage: { ...resolveBrowserStartPage(config.browser.startPage), [key]: value } } })

const writeSurveyBrowsing = <K extends keyof SurveyBrowsingPreferences>(config: Parameters<ScalarSetting['entry']>[0], key: K, value: SurveyBrowsingPreferences[K]) =>
  ({ ...config, browser: { ...config.browser, surveyBrowsing: { ...config.browser.surveyBrowsing, [key]: value } } })

export const browserSettings = [
  ...BROWSER_NEW_PAGE_SCENES.map(scene => enumSetting(`browser.newPagePlacement.${scene}`,
    BROWSER_NEW_PAGE_DESTINATIONS, BROWSER_NEW_PAGE_PLACEMENT_DEFAULTS[scene],
    config => resolveBrowserNewPagePlacement(config.browser.newPagePlacement, scene),
    (config, value) => ({ ...config, browser: { ...config.browser, newPagePlacement: { ...config.browser.newPagePlacement, [scene]: value } } }))),
  booleanSetting('browser.automaticMemoryRelease', DEFAULT_CONFIG.browser.automaticMemoryRelease !== false,
    config => config.browser.automaticMemoryRelease !== false,
    (config, automaticMemoryRelease) => ({ ...config, browser: { ...config.browser, automaticMemoryRelease } })),
  ...browserAgentControlSettings,
  textSetting(SURVEY_SITE_NOTES_KEY, config => config.browser.surveySiteNotes ?? 'off',
    (config, surveySiteNotes) => ({ ...config, browser: { ...config.browser, surveySiteNotes } }), isSurveySiteNotesPreference, 'off'),
  booleanSetting('browser.surveyBrowsing.reuseOpenPages', DEFAULT_SURVEY_BROWSING.reuseOpenPages,
    config => resolveSurveyBrowsing(config.browser.surveyBrowsing).reuseOpenPages,
    (config, value) => writeSurveyBrowsing(config, 'reuseOpenPages', value)),
  enumSetting('browser.surveyBrowsing.pageGrouping', SURVEY_PAGE_GROUPINGS, DEFAULT_SURVEY_BROWSING.pageGrouping,
    config => resolveSurveyBrowsing(config.browser.surveyBrowsing).pageGrouping,
    (config, value) => writeSurveyBrowsing(config, 'pageGrouping', value)),
  integerSetting('browser.surveyBrowsing.groupGapMinutes', SURVEY_GROUP_GAP_MINUTES, DEFAULT_SURVEY_BROWSING.groupGapMinutes,
    config => resolveSurveyBrowsing(config.browser.surveyBrowsing).groupGapMinutes,
    (config, value) => writeSurveyBrowsing(config, 'groupGapMinutes', value)),
  ...(['height', 'maxColumns'] as const).map(key => integerSetting(`browser.surveyThumbnails.${key}`,
    key === 'height' ? SURVEY_THUMBNAIL_HEIGHT : SURVEY_THUMBNAIL_COLUMNS, DEFAULT_SURVEY_THUMBNAIL_LAYOUT[key],
    config => resolveSurveyThumbnailLayout(config.browser.surveyThumbnails)[key],
    (config, value) => ({ ...config, browser: { ...config.browser, surveyThumbnails: { ...config.browser.surveyThumbnails, [key]: value } } }))),
  textSetting('browser.startPage.title', config => resolveBrowserStartPage(config.browser.startPage).title,
    (config, value) => writeStartPage(config, 'title', value), value => validBrowserStartPageText(value, BROWSER_START_PAGE_TITLE_LIMIT), DEFAULT_BROWSER_START_PAGE.title),
  textSetting('browser.startPage.subtitle', config => resolveBrowserStartPage(config.browser.startPage).subtitle,
    (config, value) => writeStartPage(config, 'subtitle', value), value => validBrowserStartPageText(value, BROWSER_START_PAGE_SUBTITLE_LIMIT), DEFAULT_BROWSER_START_PAGE.subtitle),
  ...(['icon', 'backgroundImage'] as const).map(key => textSetting(`browser.startPage.${key}`,
    config => resolveBrowserStartPage(config.browser.startPage)[key], (config, value) => writeStartPage(config, key, value), validBrowserStartPageImage)),
  booleanSetting('browser.startPage.showHistory', DEFAULT_BROWSER_START_PAGE.showHistory,
    config => resolveBrowserStartPage(config.browser.startPage).showHistory, (config, value) => writeStartPage(config, 'showHistory', value)),
  {
    key: 'browser.startPage.historyLimit',
    entry(config) { return { key: this.key, kind: 'number' as const, value: resolveBrowserStartPage(config.browser.startPage).historyLimit,
      default: DEFAULT_BROWSER_START_PAGE.historyLimit,
      enum: Array.from({ length: BROWSER_START_PAGE_HISTORY_LIMIT.max - BROWSER_START_PAGE_HISTORY_LIMIT.min + 1 }, (_, index) => index + BROWSER_START_PAGE_HISTORY_LIMIT.min) } },
    apply(config, text) {
      const value = Number(text)
      if (String(value) !== text || !validBrowserStartPageHistoryLimit(value)) throw invalid(this.key, text)
      return this.entry(config).value === value ? config : writeStartPage(config, 'historyLimit', value)
    }
  },
  booleanSetting('browser.startPage.interactiveBackground', DEFAULT_BROWSER_START_PAGE.interactiveBackground,
    config => resolveBrowserStartPage(config.browser.startPage).interactiveBackground, (config, value) => writeStartPage(config, 'interactiveBackground', value)),
  textSetting('browser.exitCheckUrl', config => config.browser.exitCheckUrl ?? '',
    (config, value) => {
      const { exitCheckUrl: _old, ...browser } = config.browser
      return { ...config, browser: value ? { ...browser, exitCheckUrl: value } : browser }
    }, validBrowserProfileExitCheckUrl),
  booleanSetting('browser.agentScreenshots', true,
    config => config.browser.agentScreenshots ?? config.browser.agentAutomation !== false,
    (config, agentScreenshots) => ({ ...config, browser: { ...config.browser, agentScreenshots } })),
  booleanSetting('browser.agentAutomation', DEFAULT_CONFIG.browser.agentAutomation === true,
    (config) => config.browser.agentAutomation === true,
    (config, agentAutomation) => ({ ...config, browser: { ...config.browser, agentAutomation } })),
  ...BROWSER_TOOLBAR_ITEM_ORDER.map((item) => booleanSetting(`browser.toolbar.${item}`, DEFAULT_CONFIG.browser.toolbar[item],
    (config) => config.browser.toolbar[item],
    (config, shown) => ({ ...config, browser: { ...config.browser, toolbar: { ...config.browser.toolbar, [item]: shown } } }))),
] satisfies readonly ScalarSetting[]
