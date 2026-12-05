import { normalizeAgentContinuityPolicy } from '@agentmux/core/agent-session-recovery'
import { semanticIconComponent } from '@agentmux/client-ui/icons'
import { saveContinuitySettings } from '../save-continuity-settings'
import { ContinuitySettingsPane } from '../ContinuitySettingsPane'
import { useId, useState } from 'react'
import { useAppStore } from '../../../store'
import { RecoveryActivityPane } from '../RecoveryActivityPane'
import type { SettingsModule, SettingsPaneProps } from '../settings-catalog'

function ContinuityPane({ config, active, onClose, navigationRequest }: SettingsPaneProps) {
  const id = useId()
  // Reveal a search destination in the same render as the shell's field lookup.
  const [choice, choose] = useState<{ request: typeof navigationRequest; view: 'policy' | 'activity' }>({ request: undefined, view: 'activity' })
  const view = choice.request !== navigationRequest && navigationRequest?.field
    ? navigationRequest.field === 'recoveryActivity' ? 'activity' : 'policy' : choice.view
  if (choice.request !== navigationRequest) choose({ request: navigationRequest, view })
  const setView = (next: typeof view) => choose({ request: navigationRequest, view: next })
  return <>
    <div className="recovery-view-switch" role="group" aria-label="Session recovery views">
      <button type="button" aria-pressed={view === 'activity'} aria-controls={`${id}-activity`} onClick={() => setView('activity')}>Recovery activity</button>
      <button type="button" aria-pressed={view === 'policy'} aria-controls={`${id}-policy`} onClick={() => setView('policy')}>Policy</button>
    </div>
    <div id={`${id}-activity`} data-settings-field="recoveryActivity" hidden={view !== 'activity'} inert={view !== 'activity'}>
      <RecoveryActivityPane hosts={config.hosts} active={active && view === 'activity'}
        onOpen={(hostId, agentSessionId) => { useAppStore.getState().revealFocusAgent({ hostId, agentSessionId }); onClose() }} />
    </div>
    <div id={`${id}-policy`} hidden={view !== 'policy'} inert={view !== 'policy'}>
      <ContinuitySettingsPane preferences={config.continuity} onSave={saveContinuitySettings} />
    </div>
  </>
}

const SessionRecoveryIcon = semanticIconComponent('object.session-recovery')
export const continuitySettingsModule = {
  id: 'continuity', archetype: 'preference', group: 'agents', title: 'Session recovery', icon: SessionRecoveryIcon,
  description: 'Reconnect sessions and restore conversations with native recovery.',
  keywords: 'execution session continuity recovery resume restart idle wait recheck 会话 执行 连续性 恢复 重启 retry backoff budget 重试 退避',
  searchTargets: [
    { id: 'recoveryActivity', title: 'Recovery activity', keywords: 'queue progress dependency wait start receipt 观测 恢复进度' },
    { id: 'activeRecovery', title: 'Automatic native recovery', keywords: 'automatic on demand resume' },
    { id: 'activeRecoveryDelayMs', title: 'Recovery wait', keywords: 'interruption delay seconds' },
    { id: 'confirmedIdleWindowMs', title: 'Automatic recovery window', keywords: 'active idle duration seconds' },
    { id: 'resumeAfterExit', title: 'Resume after confirmed exit', keywords: 'exit missing native resume' },
    { id: 'recheckMaxAttempts', title: 'Recheck count', keywords: 'recovery attempts' },
    { id: 'recheckIntervalMs', title: 'Recheck interval', keywords: 'recovery seconds delay' },
    { id: 'retryInitialDelayMs', title: 'First retry base delay', keywords: 'failed recovery retry seconds backoff' },
    { id: 'retryMaxDelayMs', title: 'Maximum retry base delay', keywords: 'failed recovery maximum backoff offset' },
    { id: 'retryMaxAttempts', title: 'Additional retries', keywords: 'failed recovery budget attempts zero context only' },
  ],
  savedSummary: config => { const saved = normalizeAgentContinuityPolicy(config.continuity); return `${saved.activeRecovery === 'automatic' ? 'Automatic' : 'On demand'} · ${saved.retryMaxAttempts} retries` },
  Pane: ContinuityPane
} as const satisfies SettingsModule
