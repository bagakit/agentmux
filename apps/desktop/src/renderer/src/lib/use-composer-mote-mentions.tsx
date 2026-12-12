import { useMemo, useSyncExternalStore } from 'react'
import { useShallow } from 'zustand/react/shallow'
import type { ComposerSuggestion } from '@agentmux/client-ui/components/AgentComposer'
import { MoteIcon } from '@agentmux/client-ui/components/MoteIcon'
import { encodeSemanticReference } from '@agentmux/client-ui/composer-semantic-reference'
import { formatAmuxObjectLink } from '@agentmux/core/sharing'
import { isMoteNewTarget } from '@agentmux/host/mote-model'
import type { AppState } from '../store'
import { originalTopicAddress } from '../../../shared/space-addresses'
import { ensureMoteAddress } from './mote-address-copy'
import { readPmoTeamsTopicFloatingState, subscribePmoTeamsTopicFloatingState } from './pmo-teams-topic-floating'
import { scratchTopicsForWorkspace } from './scratch-topic-snapshots'
import { useAppStoreWhen } from './use-observed-app-store'

const inactive = () => () => {}
const linkedMotes = () => readPmoTeamsTopicFloatingState()?.linkedMotes
const closed = () => undefined
const empty: ComposerSuggestion[] = []

/** Only an explicit selection publishes a new link. A linked Mote keeps its original Runtime and receipt. */
export function useComposerMoteMentions(active: boolean, query: string): ComposerSuggestion[] {
  const directory = useAppStoreWhen(active, useShallow((state: AppState) => active ? {
    workspaces: state.config?.workspaces, hosts: state.config?.hosts,
    snapshots: state.scratchTopicSnapshots, bindings: state.spaceZoneBindings
  } : null))
  const linked = useSyncExternalStore(active ? subscribePmoTeamsTopicFloatingState : inactive, active ? linkedMotes : closed, closed)
  const entries = useMemo(() => {
    if (!directory) return empty
    const rows = new Map<string, ComposerSuggestion>()
    const counts = new Map<string, number>()
    const add = (id: string, label: string, location: string, identity: string, link?: () => Promise<string>) => {
      if (rows.has(id)) return
      const token = '@' + label
      counts.set(label, (counts.get(label) ?? 0) + 1)
      rows.set(id, {
        id, text: token, label, group: 'Motes', layout: 'list', icon: <MoteIcon size={18} />,
        description: location, contextLabel: identity, searchText: [label, location, identity].join(' '),
        ...(link ? { resolveInsertText: async () => encodeSemanticReference({ kind: 'mention', token, label, reference: await link() }) }
          : { unavailableReason: 'The original Mote identity is unavailable.' })
      })
    }
    for (const workspace of directory.workspaces ?? []) {
      const topics = scratchTopicsForWorkspace(directory.snapshots, workspace)
      if (!topics) continue
      const host = directory.hosts?.find(item => item.id === workspace.hostId)
      for (const topic of topics) {
        if (!isMoteNewTarget(topic)) continue
        const address = originalTopicAddress(workspace, topic, directory.bindings)
        const id = address ? ['mote', address.spaceId] : ['unconfirmed-mote', workspace.id, topic.id]
        add(JSON.stringify(id), topic.title, [host?.label ?? workspace.hostId, workspace.name].join(' · '),
          [workspace.id, topic.id].join('/'), address ? async () => (await ensureMoteAddress({ spaceId: address.spaceId })).url : undefined)
      }
    }
    for (const entry of linked ?? []) {
      const { reference, address } = entry
      add(JSON.stringify(['mote', reference.runtimeId, reference.spaceId]), entry.name,
        [entry.baseName, entry.workspaceName].join(' · '), [reference.runtimeId, address.linkId].join('/'),
        async () => formatAmuxObjectLink({ kind: 'mote', address }))
    }
    const items = [...rows.values()]
    for (const item of items) if (counts.get(item.label!) === 1) delete item.contextLabel
    return items
  }, [directory, linked])
  const search = query.toLocaleLowerCase()
  return useMemo(() => !search ? entries : entries.filter(entry => entry.searchText!.toLocaleLowerCase().includes(search)), [entries, search])
}
