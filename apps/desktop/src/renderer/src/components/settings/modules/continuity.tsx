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
  description: 'Review recovery attempts by Host or set the policy for restoring a Session.',
  keywords: 'execution session continuity recovery resume restart idle wait recheck 会话恢复 恢复会话 执行 连续性 恢复 重启 retry backoff budget 重试 退避',
  searchTargets: [
    { id: 'recoveryActivity', title: 'Recovery activity', keywords: 'queue progress dependency wait start receipt 观测 恢复进度 恢复活动', kind: 'info' },
    { id: 'activeRecovery', title: 'Automatic native recovery', keywords: 'automatic on demand resume recovery policy 自动恢复 原生恢复 按需恢复 恢复策略' },
    { id: 'activeRecoveryDelayMs', title: 'Recovery wait', keywords: 'interruption delay seconds 恢复等待时间' },
    { id: 'confirmedIdleWindowMs', title: 'Automatic recovery window', keywords: 'active idle duration seconds 自动恢复窗口' },
    { id: 'resumeAfterExit', title: 'Resume after confirmed exit', keywords: 'exit missing native resume 退出后恢复' },
    { id: 'recheckMaxAttempts', title: 'Recheck count', keywords: 'recovery attempts 复查次数' },
    { id: 'recheckIntervalMs', title: 'Recheck interval', keywords: 'recovery seconds delay 复查间隔' },
    { id: 'retryInitialDelayMs', title: 'First retry base delay', keywords: 'failed recovery retry seconds backoff 首次重试延迟' },
    { id: 'retryMaxDelayMs', title: 'Maximum retry base delay', keywords: 'failed recovery maximum backoff offset 最大重试延迟' },
    { id: 'retryMaxAttempts', title: 'Additional retries', keywords: 'failed recovery budget attempts zero context only 额外重试次数' },
  ],
  savedSummary: config => { const saved = normalizeAgentContinuityPolicy(config.continuity); return `${saved.activeRecovery === 'automatic' ? 'Automatic' : 'On demand'} · ${saved.retryMaxAttempts} retries` },
  Pane: ContinuityPane
} as const satisfies SettingsModule
