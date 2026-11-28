import { useMemo, useState, type ComponentProps } from 'react'
import { semanticIconComponent } from '@agentmux/client-ui/icons'
import { MoteExecutorPriority } from '@agentmux/client-ui/components/MoteExecutorPriority'
import { moteExecutorPriority } from '@agentmux/core/mote-preferences'
import { MOTE_MEMORY_PATH, MOTE_QUICK_MODE_PATH, MOTE_SOUL_PATH } from '@agentmux/host/mote-model'
import type { MoteWorkfaceScope } from '../lib/mote-workface'
import { topicSpaceIconTarget } from '../lib/space-object-appearance'
import { useAppStore } from '../store'
import { SpaceObjectIcon } from './SpaceObjectIcon'

const Agent = semanticIconComponent('object.agent')
const Disclosure = semanticIconComponent('navigation.disclosure')
const Next = semanticIconComponent('navigation.next')
const Persona = semanticIconComponent('object.profile')
const Memory = semanticIconComponent('object.notebook')
const File = semanticIconComponent('file.text')

export function MoteSettingsPortrait({ scope, visible = true }: { scope: MoteWorkfaceScope; visible?: boolean }) {
  const bindings = useAppStore(state => state.spaceZoneBindings)
  const target = useMemo(() => topicSpaceIconTarget(scope.workspace, scope.topic, bindings)?.key, [scope.workspace, scope.topic, bindings])
  const icon = useAppStore(state => target ? state.spaceObjectIcons[target] ?? null : null)
  return <span className="mote-heartbeat__portrait" aria-hidden="true">
    <SpaceObjectIcon kind="mote" name={scope.topic.title} manualIcon={icon} avatarObjectKey={target}
      avatarWorkspaceId={scope.workspace.id} avatarTopicId={scope.topic.id} visible={visible} />
  </span>
}

type PriorityProps = ComponentProps<typeof MoteExecutorPriority> & { startExpanded: boolean }

export function MoteExecutorSettings({ startExpanded, ...props }: PriorityProps) {
  const order = moteExecutorPriority(props.defaults)
  const names = order.map(id => props.choices.find(option => option.id === id)?.name ?? id)
  const [open, setOpen] = useState(startExpanded)
  return <details className="mote-settings__priority" open={open} onToggle={event => setOpen(event.currentTarget.open)}>
    <summary className="mote-settings__row">
      <Agent size={15} aria-hidden /><span>Executor priority</span>
      <span className="mote-settings__value" title={names.join(' → ')}>
        {names[0] ?? 'Choose an Executor'}{names.length > 1 ? ' +' + (names.length - 1) : ''}
      </span>
      <Disclosure size={14} aria-hidden />
    </summary>
    <MoteExecutorPriority {...props} />
  </details>
}

const files = [
  { label: 'Personality', path: MOTE_SOUL_PATH, Icon: Persona },
  { label: 'Memory', path: MOTE_MEMORY_PATH, Icon: Memory },
  { label: 'Settings file', path: MOTE_QUICK_MODE_PATH, Icon: File },
]

export function MoteSettingsFiles({ onOpen }: { onOpen(path: string): void }) {
  return <section aria-label="Mote files">
    <h3 className="mote-settings__heading">Open in editor</h3>
    <div className="mote-settings__group">
      {files.map(({ label, path, Icon }) => <button key={path} type="button" className="mote-settings__row"
        onClick={() => onOpen(path)}>
        <Icon size={15} aria-hidden /><span>{label}</span>
        <span className="mote-settings__value">{path}</span><Next size={14} aria-hidden />
      </button>)}
    </div>
  </section>
}
