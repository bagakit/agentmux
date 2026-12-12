import '../focus-context-card-interaction/entry.mjs'
// The Desktop bundle shares these styles even with Settings closed.
import '../../../src/renderer/src/components/settings/settings-agents-editor.css'
import '../../../src/renderer/src/components/settings/recovery-activity.css'
import '../../../src/renderer/src/components/settings/host-network-panel.css'
import { createElement } from 'react'
import { flushSync } from 'react-dom'
import { createRoot } from 'react-dom/client'
import { ReadingFind } from '@agentmux/client-ui/components/ReadingFind'
import { useAppStore } from '../../../src/renderer/src/store'
import { agentOperationKey } from '../../../src/renderer/src/lib/agent-operation'
import { createAgentInformationRoot } from '../../../test/helpers/agent-information-root'

// Extend the maintained typed preview scene with exact source-qualified held
// recaps. Production Global/Row/Reader/projection and input owners stay intact.
const readerHost = document.createElement('div'); document.body.append(readerHost)
createAgentInformationRoot(readerHost).render(null)
window.mountIdleReader = host => {
  const root = createRoot(host)
  flushSync(() => root.render(createElement(ReadingFind, {
    source: 'retained', active: false, label: 'retained text', bodySelector: 'p', scrollSelector: 'p'
  }, createElement('p', null, 'Retained text'))))
  return () => root.unmount()
}
const held = useAppStore.getState(), template = held.timelines['recap-a']
const completeReason = 'Original Runtime interrupted this Run. 原 Session、草稿和已记录回复仍保留；请在原工作面核对并恢复，不创建替代会话。'
const originalReply = '历史摘录：已核对调用链与滚动锚点，下一步比较窄窗口。原文与准确来源保留，不能把历史摘录当作当前执行结果。'
const now = Date.now()
const replies = Object.fromEntries(['offline', 'recap-b'].map(id => {
  const at = now - (id === 'offline' ? 52 : 3) * 3_600_000
  return [id, { ...template, agentSessionId: id, items: [
    { id: 'held-reply-' + id, agentSessionId: id, kind: 'assistant_message', source: 'native-hook', status: 'complete', title: 'Reply', content: originalReply, createdAt: at, updatedAt: at }
  ] }]
}))
useAppStore.setState({
  sessions: held.sessions.map(session => session.id === 'offline' ? { ...session, processState: 'interrupted', status: { state: 'running', source: 'run-process', observedAt: Date.now(), detail: completeReason } }
    : session.id === 'recap-b' ? { ...session, status: { state: 'running', source: 'run-process', observedAt: Date.now() } } : session),
  agentNames: { ...held.agentNames, 'recap-a': '核对滚动锚点与保留原会话，同时检查窄窗口里的任务摘录和完整阅读入口', 'recap-b': '未知活动保持原工作能力', offline: '恢复原工作面并接续已有任务' },
  timelines: { ...held.timelines, ...replies }
})
const summaryBaseline = useAppStore.getState()
Object.assign(window.cardInteractionScene, { summaryReady: true, completeReason, originalReply,
  theme: appearance => window.recapProof.theme(appearance),
  showFocus: visible => useAppStore.setState({ mainSurface: visible ? 'agents' : 'workbench' }),
  titleLayout(count = 60, replyLines = 2, workingCount = 0) {
    const finished = summaryBaseline.sessions.find(session => session.id === 'result')
    const active = summaryBaseline.sessions.find(session => session.id === 'recap-a')
    const request = summaryBaseline.sessions.find(session => session.id === 'permission')
    const titles = ['AgentMux 能力全景梳理与工作台交互核对', '提交', 'Extract workbench-input lessons from recent sessions']
    const names = {}, timelines = {}
    const sessions = Array.from({ length: count }, (_, i) => {
      const work = i < workingCount ? active : finished
      const id = 'title-' + i, at = now - i * 60_000
      names[id] = titles[i % titles.length]
      timelines[id] = { agentSessionId: id, revision: 1, items: [{
        id: 'reply-' + i, agentSessionId: id, kind: 'assistant_message', source: 'native-hook',
        status: 'complete', title: 'Reply', content: '已核对原工作台的输入与任务记录。', createdAt: at, updatedAt: at
      }] }
      return { ...work, id, label: names[id], status: { ...work.status, observedAt: i < workingCount ? now : at },
        nativeHandle: { ...work.nativeHandle, sessionId: 'native-' + id },
        control: { ...work.control, agentSessionId: id, run: { runId: 'run-' + id } } }
    })
    const question = '允许查看最近的输入记录并核对本次提交吗？'
    useAppStore.setState({ sessions: workingCount ? sessions : [{ ...request, pendingInteraction: { ...request.pendingInteraction, title: question } }, ...sessions],
      config: { ...summaryBaseline.config, focus: { ...summaryBaseline.config.focus, replyLines } },
      timelines, agentNames: { ...names, permission: '核对输入记录' } })
    return { titles, question }
  },
  recoveryDensity() {
    const original = summaryBaseline.sessions.find(session => session.id === 'offline')
    const recovery = ['recap-b', 'offline', 'unobserved', 'peer'].map(id => summaryBaseline.sessions.find(session => session.id === id) ?? {
      ...original, id, runUnobserved: id === 'unobserved', control: { ...original.control, agentSessionId: id, run: { runId: id + '-run' } }
    })
    useAppStore.setState({ sessions: recovery, config: summaryBaseline.config, agentFocus: summaryBaseline.agentFocus,
      agentNames: { ...summaryBaseline.agentNames, unobserved: '原 Run 等待重新观测', peer: '核对原任务和工作面' },
      timelines: { ...summaryBaseline.timelines, ...Object.fromEntries(['unobserved', 'peer'].map(id => [id, {
        ...replies.offline, agentSessionId: id, items: replies.offline.items.map(item => ({ ...item, agentSessionId: id }))
      }])) }, agentOperations: {} })
  },
  recoveryFeedback() {
    const { control } = summaryBaseline.sessions.find(session => session.id === 'offline')
    const operation = { kind: 'stop', operationId: 'density-stop', subject: { hostId: control.hostId, agentSessionId: control.agentSessionId },
      control, phase: 'unconfirmed', startedAt: now }
    useAppStore.setState({ agentOperations: { [agentOperationKey(operation)]: operation } })
  },
  crowded() {
    const hostId = 'preview-remote', id = 'remote-summary'
    const original = summaryBaseline.sessions.find(session => session.id === 'recap-b')
    const workspace = { ...summaryBaseline.config.workspaces[0], id: 'preview-remote-workspace', hostId, name: '终端远端工作面' }
    const remote = { ...original, id, hostId, control: { ...original.control, hostId, agentSessionId: id, run: { runId: 'remote-summary-run' } } }
    useAppStore.setState({ sessions: [...summaryBaseline.sessions, remote],
      config: { ...summaryBaseline.config, workspaces: [...summaryBaseline.config.workspaces, workspace], hosts: [...summaryBaseline.config.hosts,
        { id: hostId, kind: 'ssh', label: 'Remote Render Lab · Asia Pacific Development', hostname: 'preview.invalid' }] },
      agentNames: { ...summaryBaseline.agentNames, [id]: '远端长标题验证：检查已保存的原工作面、目标关系及设备信息' },
      timelines: { ...summaryBaseline.timelines, [id]: { ...replies['recap-b'], agentSessionId: id, items: replies['recap-b'].items.map(item => ({ ...item, agentSessionId: id })) } },
      demands: { ...summaryBaseline.demands, scan: { id: 'scan', title: 'Read original device relationships', status: 'todo',
        participations: [{ id: 'fixture-relationship', hostId, agentSessionId: id, kind: 'discussion' }] } }
    })
  },
  summaryFacts: () => ({ sessionRefsPreserved: useAppStore.getState().sessions === summaryBaseline.sessions, timelineRefsPreserved: useAppStore.getState().timelines === summaryBaseline.timelines, sessions: useAppStore.getState().sessions.map(session => ({ id: session.id, runId: session.control.run.runId, processState: session.processState })), draft: useAppStore.getState().agentComposerDrafts['recap-b'], selected: useAppStore.getState().agentFocus.execution.sessionId })
})
