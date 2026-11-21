import { createContext, useContext, type ReactNode } from 'react'
import type { MoteThreadView } from '@agentmux/client-ui/components/MoteConversationThreads'
import { SemanticIcon } from '@agentmux/client-ui/icons'
import { SelectionField, type SelectionOption } from './SelectionField'
import '../styles/mote-thread-navigation.css'

/** Counts describe the loaded directory, including an unconfirmed or paginated source. */
export type MoteThreadCount = { value: number | null; more?: boolean; unavailable?: boolean }
export type MoteThreadCounts = Record<MoteThreadView, MoteThreadCount>
export type MoteThreadPage = MoteThreadView | 'handson'
export type MoteWorkingMember = { hostId: string; agentSessionId: string; title: string }
export type MoteExternalKind = 'group' | 'direct'
export const emptyMoteThreadCounts = (): MoteThreadCounts => ({ work: { value: null }, private: { value: null }, group: { value: null }, members: { value: null } })

const groups = {
  external: { id: 'external', label: '外部交互' },
  records: { id: 'records', label: '记录' }
}
const destinations = [
  { id: 'members', view: 'members', label: '内部', icon: 'object.agent' },
  { id: 'group', view: 'group', label: 'Club', icon: 'object.club' },
  { id: 'handson', view: 'handson', label: 'Handson', icon: 'object.folder-link' },
  { id: 'external-group', view: 'private', kind: 'group', group: groups.external, label: '外部群聊', icon: 'object.team' },
  { id: 'external-direct', view: 'private', kind: 'direct', group: groups.external, label: '连接器私聊', icon: 'object.user' },
  { id: 'work', view: 'work', group: groups.records, label: '委派记录', icon: 'object.link' }
] as const

function description(count: MoteThreadCount | undefined) {
  if (!count) return undefined
  if (count.value === null) return count.unavailable ? '来源暂不可用' : undefined
  return (count.more ? '至少 ' : '') + count.value + ' 项' + (count.unavailable ? ' · 保留已读结果' : '')
}

const options: SelectionOption[] = destinations.map(destination => ({
  value: destination.id, label: destination.label,
  icon: <SemanticIcon name={destination.icon} size={15} />,
  ...('group' in destination ? { group: destination.group } : {})
}))
const ThreadCategories = createContext<{ current: string; select(id: string): void } | null>(null)

export function MoteThreadDirectory({ view, externalKind, counts, active, children, onSelect }: {
  view: MoteThreadPage; externalKind: MoteExternalKind; counts: MoteThreadCounts; active: boolean; children: ReactNode
  onSelect(view: MoteThreadPage, kind?: MoteExternalKind): void
}) {
  const current = view === 'private' ? `external-${externalKind}` : view
  const select = (id: string) => {
    const destination = destinations.find(value => value.id === id)
    if (destination) onSelect(destination.view, 'kind' in destination ? destination.kind : undefined)
  }
  return <>
    {active ? <nav className="mote-thread-directory" aria-label="Thread 分类">
      {destinations.map((destination, index) => {
        const group = 'group' in destination ? destination.group : undefined
        const previous = destinations[index - 1]
        const priorGroup = previous && 'group' in previous ? previous.group : undefined
        const count = destination.view === 'private' || destination.view === 'handson' ? undefined : counts[destination.view]
        const groupCount = group?.id === 'external' ? counts.private : undefined
        return <div key={destination.id} data-thread-directory-group={group?.id}>
          {group && group !== priorGroup ? <div className="mote-thread-directory__label" title={description(groupCount)}>
            <span>{group.label}</span>{groupCount?.value ? <small>{groupCount.value}{groupCount.more ? '+' : ''}</small> : null}
          </div> : null}
          <button type="button" className="mote-thread-directory__item" aria-current={destination.id === current ? 'page' : undefined}
            aria-description={description(count)} data-thread-category={destination.id} onClick={() => select(destination.id)}>
            <SemanticIcon name={destination.icon} size={15} aria-hidden="true" />
            <span>{destination.label}</span>{count?.value ? <small aria-hidden="true">{count.value}{count.more ? '+' : ''}</small> : null}
          </button>
        </div>
      })}
    </nav> : null}
    <ThreadCategories.Provider value={active ? { current, select } : null}>{children}</ThreadCategories.Provider>
  </>
}

export function MoteThreadPicker({ label }: { label?: string } = {}) {
  const choices = useContext(ThreadCategories)
  return choices ? <div className="mote-thread-directory__compact">
    <SelectionField className="mote-thread-directory__picker" menuClassName="mote-thread-directory__menu"
      label="选择 Thread 分类" value={choices.current} options={options} onValueChange={choices.select} triggerLabel={label} />
  </div> : null
}

export function MoteThreadHeading({ title, children }: { title: string; children?: ReactNode }) {
  return <header className="mote-thread-heading"><h2>{title}</h2><MoteThreadPicker />{children}</header>
}
