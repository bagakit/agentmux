import type { MoteThreadView } from '@agentmux/client-ui/components/MoteConversationThreads'
import { SurfaceModeSwitch } from './SurfaceModeSwitch'
import '../styles/mote-thread-navigation.css'

/** Read coverage, never an unread or running-task count. Null means no confirmed count. */
export type MoteThreadCount = { value: number | null; more?: boolean; unavailable?: boolean }
export type MoteThreadCounts = Record<MoteThreadView, MoteThreadCount>
export type MoteThreadPage = MoteThreadView | 'handson'
export type MoteWorkingMember = { hostId: string; agentSessionId: string; title: string }
export const emptyMoteThreadCounts = (): MoteThreadCounts => ({ work: { value: null }, private: { value: null }, group: { value: null }, members: { value: null } })
export type MoteExternalKind = 'group' | 'direct'
const externalKindOptions: readonly { value: MoteExternalKind; label: string }[] = [
  { value: 'group', label: '外部群聊' }, { value: 'direct', label: '连接器私聊' }
]
export function MoteExternalKindSwitch({ kind, active, onChange }: {
  kind: MoteExternalKind; active: boolean; onChange(kind: MoteExternalKind): void
}) {
  return <SurfaceModeSwitch<MoteExternalKind> value={kind} options={externalKindOptions} onChange={onChange}
    active={active} ariaLabel="外部交互类型" semantics="pressed" className="mote-external-kind" />
}
const names = { work: '委派工作', private: '外部交互', group: 'Club', members: '空间成员' }
const units = { work: '项关联委派', private: '条外部 Thread', group: '个 Club', members: '位空间成员' }
export function moteThreadOptions(counts: MoteThreadCounts) {
  return (['work', 'handson', 'group', 'private', 'members'] as const).map(view => {
    if (view === 'handson') return { value: view, label: 'Handson' }
    const count = counts[view]
    const coverage = count.value === null ? '数量尚未确认' : `${count.more ? '至少 ' : ''}${count.value} ${units[view]}`
    const description = coverage + (count.unavailable ? '；当前来源暂不可用，保留已确认数量' : count.more ? '；仍有未载入来源' : '')
    return { value: view, ariaLabel: names[view], ariaDescription: description, label: <span className="mote-thread-label" title={description}>{names[view]}<span className="mote-thread-count" data-zero={count.value === 0 || undefined} aria-hidden="true">{count.value === null ? '·' : `${count.value}${count.more ? '+' : ''}`}</span></span> }
  })
}
