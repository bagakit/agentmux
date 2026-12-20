import { useEffect, useMemo, useState, useSyncExternalStore } from 'react'
import { useShallow } from 'zustand/react/shallow'
import type { ComposerSuggestion } from '@agentmux/client-ui/components/AgentComposer'
import { MoteIcon } from '@agentmux/client-ui/components/MoteIcon'
import { encodeSemanticReference } from '@agentmux/client-ui/composer-semantic-reference'
import { formatAmuxObjectLink } from '@agentmux/core/sharing'
import { sameMotePreferencesTarget, type MotePreferencesTarget } from '@agentmux/core/mote-preferences'
import { mintObjectId } from '@agentmux/core/object-id'
import { isMoteNewTarget } from '@agentmux/host/mote-model'
import type { AppState } from '../store'
import { SpaceObjectIcon } from '../components/SpaceObjectIcon'
import { originalTopicAddress } from '../../../shared/space-addresses'
import { ensureMoteAddress } from './mote-address-copy'
import { readPmoTeamsTopicFloatingState, subscribePmoTeamsTopicFloatingState } from './pmo-teams-topic-floating'
import { scratchTopicsForWorkspace } from './scratch-topic-snapshots'
import { useAppStoreWhen } from './use-observed-app-store'
import { useComposerMoteThreads } from './use-composer-mote-threads'

const inactive = () => () => {}
const linkedMotes = () => readPmoTeamsTopicFloatingState()?.linkedMotes
const closed = () => undefined
type Entry = { main: ComposerSuggestion; identity: string; target?: MotePreferencesTarget }
type Selection = { id: string; target: MotePreferencesTarget; scope: string; query: string; revision: string }

function mention(label: string, link: () => Promise<string>) {
  const token = '@' + label
  return { text: token, label, resolveInsertText: async () =>
    encodeSemanticReference({ kind: 'mention', token, label, reference: await link() }) }
}

/** Only an explicit selection publishes a new link. A linked Mote keeps its original Runtime and receipt. */
export function useComposerMoteMentions(active: boolean, query: string, scope: string) {
  const directory = useAppStoreWhen(active, useShallow((state: AppState) => active ? {
    workspaces: state.config?.workspaces, hosts: state.config?.hosts, icons: state.spaceObjectIcons,
    snapshots: state.scratchTopicSnapshots, bindings: state.spaceZoneBindings
  } : null))
  const linked = useSyncExternalStore(active ? subscribePmoTeamsTopicFloatingState : inactive, active ? linkedMotes : closed, closed)
  const entries = useMemo(() => {
    const rows = new Map<string, Entry>()
    if (!directory) return rows
    const base = (id: string, label: string, location: string, identity: string): ComposerSuggestion => ({
      id, text: '@' + label, label, group: 'Motes', layout: 'list', icon: <MoteIcon size={18} />,
      description: location, contextLabel: '主对话', searchText: [label, location, identity].join(' ')
    })
    for (const workspace of directory.workspaces ?? []) {
      const topics = scratchTopicsForWorkspace(directory.snapshots, workspace)
      if (!topics) continue
      const host = directory.hosts?.find(item => item.id === workspace.hostId)
      for (const topic of topics) {
        if (!isMoteNewTarget(topic)) continue
        const address = originalTopicAddress(workspace, topic, directory.bindings)
        const id = JSON.stringify(address ? ['mote', address.spaceId] : ['unconfirmed-mote', workspace.id, topic.id])
        if (rows.has(id)) continue
        const identity = [workspace.id, topic.id].join('/')
        const main = base(id, topic.title, [host?.label ?? workspace.hostId, workspace.name].join(' · '), identity)
        if (!address) {
          rows.set(id, { identity, main: { ...main, unavailableReason: 'The original Mote identity is unavailable.' } })
          continue
        }
        const target = { ...address, expectedResource: { hostId: workspace.hostId, workspaceId: workspace.id, workspacePath: workspace.path } }
        rows.set(id, { target, identity, main: { ...main, ...mention(topic.title, async () => (await ensureMoteAddress({ spaceId: address.spaceId })).url),
          icon: <SpaceObjectIcon kind="mote" name={topic.title} manualIcon={directory.icons[address.spaceId] ?? null}
            avatarObjectKey={address.spaceId} avatarWorkspaceId={workspace.id} avatarTopicId={topic.id} /> } })
      }
    }
    for (const { reference, address, name, baseName, workspaceName } of linked ?? []) {
      const id = JSON.stringify(['mote', reference.runtimeId, reference.spaceId])
      const identity = [reference.runtimeId, address.linkId].join('/')
      rows.set(id, { identity, main: { ...base(id, name, [baseName, workspaceName].join(' · '), identity),
        ...mention(name, async () => formatAmuxObjectLink({ kind: 'mote', address })) } })
    }
    const names = new Map<string, Entry>()
    // Keep genuinely distinct Motes distinguishable even when both name and location coincide.
    for (const entry of rows.values()) {
      const { main } = entry
      const key = JSON.stringify([main.label, main.description])
      const previous = names.get(key)
      if (!previous) names.set(key, entry)
      else {
        previous.main.contextLabel = '主对话 · ' + previous.identity
        main.contextLabel = '主对话 · ' + entry.identity
      }
    }
    return rows
  }, [directory, linked])

  const [selection, select] = useState<Selection | null>(null)
  const current = selection?.scope === scope && selection.query === query ? entries.get(selection.id) : null
  const browsing = current?.target && selection && sameMotePreferencesTarget(current.target, selection.target) ? selection : null
  useEffect(() => { if (selection && !browsing) select(null) }, [selection, browsing])
  const threads = useComposerMoteThreads(browsing?.target, browsing?.revision)
  const items = useMemo<ComposerSuggestion[]>(() => {
    if (browsing && current) {
      const { main } = current
      const { spaceId } = browsing.target
      return [
        { ...main, related: { label: '返回', open: () => select(null) } },
        ...threads.map(row => {
          const { eventId, title } = row
          const choice = { group: '讨论串', layout: 'list' as const, description: row.description, searchText: main.searchText! }
          if (eventId === undefined) return { ...choice, text: title, ...row.action }
          return { ...choice, id: JSON.stringify(['mote', spaceId, eventId]),
            ...mention(main.label + ' · ' + title, async () => (await ensureMoteAddress({ spaceId, eventId })).url) }
        })
      ]
    }
    const search = query.toLocaleLowerCase()
    const result: ComposerSuggestion[] = []
    for (const [id, { main, target }] of entries) {
      if (search && !main.searchText!.toLocaleLowerCase().includes(search)) continue
      result.push(target ? { ...main, related: { label: '讨论串', open: () => select({ id, target, scope, query, revision: mintObjectId() }) } } : main)
    }
    return result
  }, [entries, scope, query, browsing, current, threads])
  return { items, browsing: Boolean(browsing) }
}
