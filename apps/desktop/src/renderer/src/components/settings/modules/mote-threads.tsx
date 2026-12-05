import { Button } from '@agentmux/client-ui/components/Button'
import { SemanticIcon, semanticIconComponent, type SemanticIconId } from '@agentmux/client-ui/icons'
import { requestPmoTeamsTopicFloatingOpen, type MoteThreadDestination } from '../../../lib/pmo-teams-topic-floating'
import type { SettingsModule, SettingsPaneProps } from '../settings-catalog'
import '../settings-mote-threads.css'

const ThreadsIcon = semanticIconComponent('object.conversations')

const threadKinds = [
  {
    id: 'mote-thread-internal', title: 'Internal', icon: 'object.agent', destination: 'Inside the Mote',
    description: 'Main is the default conversation. Start a separate Agent to keep a strand of work in its own Thread.',
    action: 'Main settings', route: 'main-settings',
    keywords: 'internal default main executor 分身 主对话'
  },
  {
    id: 'mote-thread-club', title: 'Club', icon: 'object.club', destination: 'Mote group chat',
    description: 'Each participating Mote has its own conversation in the Club. Open its Thread to pick up where it left off.',
    action: 'Open Club Threads', route: 'group',
    keywords: 'club group member 群 群内会话'
  },
  {
    id: 'mote-thread-external', title: 'External', icon: 'object.settings-channels', destination: 'Connected conversation',
    description: 'Authorized messages from a connection can start or resume its Agent. Available conversation types depend on the connector.',
    action: 'Open External Threads', route: 'private',
    keywords: 'external connector private direct group 外部 连接器 私聊 群聊'
  },
  {
    id: 'mote-thread-handson', title: 'Handson', icon: 'object.folder-link', destination: 'Project',
    description: 'Choose a Project for the Agent to work in. Both the Project and the Mote Thread open the same Session.',
    action: 'Open Handson Threads', route: 'handson',
    keywords: 'handson project session work thread 项目 执行'
  }
] as const satisfies readonly { id: string; title: string; icon: SemanticIconId; destination: string; description: string; action: string; route: MoteThreadDestination; keywords: string }[]

function MoteThreadsSettingsPane({ onClose }: Pick<SettingsPaneProps, 'onClose'>) {
  return <div className="settings-pane-stack mote-thread-settings">
    <div className="mote-thread-settings__kinds">
      {threadKinds.map(kind => <section key={kind.id} className="mote-thread-settings__kind" data-settings-field={kind.id}>
        <header><span className="mote-thread-settings__icon"><SemanticIcon name={kind.icon} size={17} aria-hidden="true" /></span>
          <div><h3>{kind.title}</h3><span>{kind.destination}</span></div></header>
        <div className="mote-thread-settings__details"><p>{kind.description}</p>
          {kind.id === 'mote-thread-external' ? <ul aria-label="Supported conversation types vary by connection"><li>Private chats</li><li>Group chats</li></ul> : null}
        </div>
        <Button type="button" onClick={() => { onClose(); requestPmoTeamsTopicFloatingOpen({ threadDestination: kind.route }) }}>{kind.action}</Button>
      </section>)}
    </div>
    <section className="settings-group mote-thread-settings__destination" data-settings-field="mote-thread-workface">
      <div><h3>Threads and settings per Mote</h3>
        <p>Choose a Mote to find its Main settings, connected conversations and active work.</p></div>
      <Button type="button" onClick={() => { onClose(); requestPmoTeamsTopicFloatingOpen() }}>Open Motes</Button>
    </section>
  </div>
}

export const moteThreadsSettingsModule = {
  id: 'mote-threads', archetype: 'reference', group: 'mote', title: 'Threads', icon: ThreadsIcon,
  description: 'Where a Mote’s Agents work, and where to return to their conversations.',
  keywords: 'mote thread agent session type 伙伴会话 对话线程 线程 会话 创建 接续',
  searchTargets: [
    ...threadKinds.map(({ id, title, keywords }) => ({ id, title: `${title} Thread`, keywords, kind: 'info' as const })),
    { id: 'mote-thread-workface', title: 'Open Motes for Thread settings', keywords: 'quick main executor profile connection 设置 配置', kind: 'action' }
  ],
  savedSummary: () => 'Internal, Club, External and Handson',
  Pane: MoteThreadsSettingsPane
} as const satisfies SettingsModule
