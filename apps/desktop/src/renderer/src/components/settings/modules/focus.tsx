import { semanticIconComponent } from '@agentmux/client-ui/icons'
import { resolveFocusPreferences } from '../../../../../shared/focus-preferences'
import { saveFocusPreferences } from '../../../lib/focus-preferences'
import { FocusSettingsPane } from '../FocusSettingsPane'
import type { SettingsModule } from '../settings-catalog'

const FocusIcon = semanticIconComponent('navigation.focus')
export const focusSettingsModule = {
  id: 'focus', archetype: 'preference', group: 'work', title: 'Focus', icon: FocusIcon,
  selectionAnimation: true,
  description: 'Choose how Focus shows projects, topics, Agent previews, links and the Map.',
  keywords: 'focus work recent activity hours window project collection topic card sections lanes timeline time ruler time zone reply excerpt density selection selected background fill edge border emphasis accent color preview hover keyboard inputs links demo map motion animation reduced system polygon bezier contours LOD zoom levels information 专注 注意力 聚焦',
  searchTargets: [
    { id: 'default-view', title: 'Default Focus view', keywords: 'start opening list cards map addressing 默认视图' },
    { id: 'recent-activity', title: 'Recent activity window', keywords: 'hours projects timeline 最近活动' },
    { id: 'default-agent-pin-mode', title: 'Default Agent pin placement', keywords: 'newly pinned agents pinned and in list pinned only group' },
    { id: 'topic-presentation', title: 'Topics in Collections', keywords: 'topic collection card source sections grouping layout' },
    { id: 'reply-lines', title: 'Reply excerpt lines', keywords: 'density card summary compact context' },
    { id: 'selection-fill', title: 'Selected card background emphasis', keywords: 'selection highlight fill contrast strength' },
    { id: 'selection-border', title: 'Selected card fine-edge emphasis', keywords: 'selection border outline contrast strength' },
    { id: 'selection-accent', title: 'Selected card color', keywords: 'selection highlight neutral accent blue violet purple' },
    { id: 'preview-trigger', title: 'Automatic Agent preview', keywords: 'hover quick deliberate keyboard delay 预览 悬停' },
    { id: 'recent-inputs', title: 'Recent inputs in a new preview', keywords: 'messages reading recall bookmark' },
    { id: 'link-destination', title: 'Message and terminal links', keywords: 'focus message terminal HTTP file beside agent new tab region destination 打开链接' },
    { id: 'map-motion', title: 'Map motion', keywords: 'animation movement reduced system pause on off' },
    { id: 'map', title: 'Map boundary and zoom levels', keywords: 'polygon bezier contour LOD shape levels information status summary 地图 缩放' },
    { id: 'timeline', title: 'Timeline ruler and time zone', keywords: 'grid interval time zone' },
  ],
  savedSummary: config => { const value = resolveFocusPreferences(config.focus); return `${value.recentActivityHours} hours · ${value.topicPresentation === 'sections' ? 'Topic sections' : 'Topics on cards'} · ${value.replyLines} reply lines · ${value.previewTrigger === 'keyboard' ? 'Keyboard previews' : value.previewTrigger === 'deliberate' ? 'Deliberate previews' : 'Quick previews'}` },
  Pane({ config, active }) { return <FocusSettingsPane preferences={config.focus} active={active} onSave={saveFocusPreferences} /> }
} as const satisfies SettingsModule
