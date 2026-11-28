import { createRoot } from 'react-dom/client'
import { flushSync } from 'react-dom'
import { SettingsPanel } from '../../../src/renderer/src/components/SettingsPanel'
import { DesktopClientUiProvider } from '../../../src/renderer/src/components/DesktopClientUiProvider'
import { SessionTakeoverSurface } from '../../../src/renderer/src/components/SessionTakeoverSurface'
import { AgentMenuContent } from '../../../src/renderer/src/components/AgentMenuContent'
import { WorkbenchMenuScope } from '../../../src/renderer/src/components/WorkbenchMenuScope'
import * as Menu from '../../../src/renderer/src/components/HoverDropdownMenu'
import { semanticIconComponent } from '@agentmux/client-ui/icons'
const ForkIcon = semanticIconComponent('action.fork-conversation'), DerivedIcon = semanticIconComponent('action.derived-action')
import { useAppStore } from '../../../src/renderer/src/store'
import { api } from '../../../src/renderer/src/lib/api'
import { mountThemeRuntime, updateThemeSelection } from '@agentmux/client-ui/theme'
import '../../../src/renderer/src/styles/index.css'

// Real Settings and takeover components in a private document. Config is local preview data;
// durable saves, the resource owner and agent open --derive are proved by the owning tests.
const config = await api.config.get()
const params = new URLSearchParams(location.search)
const prompts = params.get('scene') === 'prompts'
const defaultExecutor = Object.keys(config.executors)[1] ?? Object.keys(config.executors)[0]!
const actions = [
  { id: 'review-this-work', label: 'Review this work', base: 'new-agent' as const, instruction: 'Review the original Agent’s changes. Find concrete bugs and regressions, cite files and explain why each matters. Do not edit files.',
    executorId: defaultExecutor, allowedExecutorIds: [defaultExecutor], skipDerivePage: true },
  { id: 'try-another-approach', label: 'Try another approach', base: 'fork' as const, instruction: 'Set the current approach aside. Propose a different way to reach the same goal, then try it and compare the results.' }
]
useAppStore.setState({ config: { ...config, agentDerivedActions: { actions, hidden: ['pass-on-experience'] },
  ...(prompts ? { composerShortcuts: [{ id: 'review', label: 'Review changes', keyword: 'review',
    body: 'Review the original work and cite concrete findings.', providerId: 'codex' }] } : {}) }, loading: false })
mountThemeRuntime(window, { ...config.appearance, appAppearance: 'dark' })
api.config.save = async next => { useAppStore.setState({ config: next }) }
const root = createRoot(document.getElementById('root')!)
if (params.get('scene') === 'menu') {
  // The shared Agent menu body with official and saved custom actions, in a real open dropdown.
  flushSync(() => root.render(<DesktopClientUiProvider><div style={{ padding: 24 }}><Menu.Root open modal={false}><Menu.Trigger>More</Menu.Trigger>
    <Menu.Content className="tab-context-menu agent-region-menu" side="bottom" align="start"><WorkbenchMenuScope.Provider value={Menu}>
      <AgentMenuContent name="Mote dialogue and Threads" executorLabel="Claude" sessionId="preview-session" executionHost={{ id: 'local', label: 'This Mac', kind: 'local', configured: true, cwd: '/preview/repo' }} links={null}
        onHistory={() => {}} onTakeOver={() => {}} onLearn={() => {}} onRestart={() => {}} onStop={() => {}} onDerived={() => {}} onCustomize={() => {}}
        extensions={{ controls: { reason: null, control: <Menu.Item className="tab-context-menu__item" data-derive-trigger="" data-preview-fork=""><ForkIcon size={14} /><span>Fork current conversation…</span></Menu.Item> },
          forkAction: action => ({ reason: null, control: <Menu.Item className="tab-context-menu__item" data-derive-trigger="" data-derived-action={action.id}><DerivedIcon size={14} /><span>{action.label}…</span></Menu.Item> }) }} />
    </WorkbenchMenuScope.Provider></Menu.Content></Menu.Root></div></DesktopClientUiProvider>))
} else if (params.get('scene') === 'surface') {
  const executorId = actions[0]!.executorId!
  flushSync(() => root.render(<DesktopClientUiProvider><div className="agent-surface" style={{ position: 'relative', flex: 1 }}>
    <SessionTakeoverSurface active onClose={() => {}} source={{ agentSessionId: 'preview-session', hostId: 'local', cwd: '/preview/repo', label: 'Mote dialogue and Threads', executorId,
      diagnostic: 'Preview', origin: { workspaceId: 'preview', tabGroupId: 'preview', tabId: 'preview', regionId: 'preview' },
      derived: actions[0]! }} />
  </div></DesktopClientUiProvider>))
} else flushSync(() => root.render(<DesktopClientUiProvider><SettingsPanel initialSection={prompts ? 'prompts' : 'derived-actions'} onClose={() => {}} /></DesktopClientUiProvider>))
Object.assign(window, { derivedVisual: { appearance: (mode: 'dark' | 'light') => updateThemeSelection({ ...config.appearance, appAppearance: mode }) } })
