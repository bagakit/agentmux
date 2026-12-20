import { useState } from 'react'
import { semanticIconComponent } from '@agentmux/client-ui/icons'
import type { ObjectLinkReference } from '@agentmux/client-ui/platform'
import { api } from '../lib/api'
import { copyTextToClipboard } from '../lib/clipboard-copy'
import { useWorkbenchBrowserPresentation } from '../lib/workbench-presentation'
import { useAppStore } from '../store'
import { InlineAgentLink } from './InlineAgentLink'
import { MoteReference } from './MoteReference'

const ThemeObjectHumanIcon = semanticIconComponent('object.human')
const ThemeObjectNoteIcon = semanticIconComponent('object.note')
const ThemeObjectGoalIcon = semanticIconComponent('object.goal')
const ThemeObjectRegionIcon = semanticIconComponent('object.region')
const ThemeObjectTabIcon = semanticIconComponent('object.tab')
const ThemeObjectSpacesIcon = semanticIconComponent('object.spaces')
const ThemeObjectZoneIcon = semanticIconComponent('object.zone')
const ThemeObjectCapsuleIcon = semanticIconComponent('object.browser')
const ThemeObjectGroupIcon = semanticIconComponent('object.team')
const ThemeObjectHostIcon = semanticIconComponent('object.host')
const ThemeStatusCopiedIcon = semanticIconComponent('status.copied')
const ThemeActionCopyIcon = semanticIconComponent('action.copy')


/** Core owns the identity; the host only presents its kind and routes the unchanged URI. */
export function InlineObjectLink({ uri, target, label }: ObjectLinkReference) {
  const { reference: occurrence } = useWorkbenchBrowserPresentation()
  const [copiedUri, setCopiedUri] = useState<string | null>(null)
  const copied = copiedUri === uri
  if (target.kind === 'mote') return <MoteReference uri={uri} target={target} {...(label ? { label } : {})} />
  if (target.kind === 'agent') return <InlineAgentLink uri={uri} agentSessionId={target.agentSessionId} {...(label ? {label} : {})} />
  const kind = target.kind === 'human-chat' ? target.messageId ? 'Saved message' : 'Saved chat'
    : target.kind === 'recall' ? target.blockId === undefined ? 'Note' : 'Note block' : target.kind === 'goal' ? target.nodeId !== undefined ? 'Ticket' : target.section === 'plan' ? 'Goal plan' : 'Goal' : target.kind === 'host' ? 'Node' : target.kind === 'region' ? 'Region' : target.kind === 'tab' ? 'Tab' : target.kind === 'space' ? 'Space' : target.kind === 'capsule' ? 'Capsule' : target.kind === 'mote-group' ? '群聊' : 'Zone'
  const id = target.kind === 'human-chat' ? target.messageId ?? target.chatId
    : target.kind === 'recall' ? target.blockId ?? target.noteId : target.kind === 'goal' ? target.nodeId ?? target.goalId : target.kind === 'host' ? target.alias + (target.resource ? ` / ${target.resource.kind === 'agent' ? 'Agent' : 'Capsule'} / ${target.resource.kind === 'agent' ? target.resource.agentSessionId : target.resource.capsuleId}` : '') : target.kind === 'region' ? target.regionId : target.kind === 'tab' ? target.tabId : target.kind === 'space' ? target.spaceId : target.kind === 'capsule' ? target.capsuleId : target.kind === 'mote-group' ? target.groupId : target.zoneId
  const Icon = target.kind === 'human-chat' ? ThemeObjectHumanIcon
    : target.kind === 'recall' ? ThemeObjectNoteIcon : target.kind === 'goal' ? ThemeObjectGoalIcon : target.kind === 'host' ? ThemeObjectHostIcon : target.kind === 'region' ? ThemeObjectRegionIcon : target.kind === 'tab' ? ThemeObjectTabIcon : target.kind === 'space' ? ThemeObjectSpacesIcon : target.kind === 'capsule' ? ThemeObjectCapsuleIcon : target.kind === 'mote-group' ? ThemeObjectGroupIcon : ThemeObjectZoneIcon
  return <span className="inline-object-link" data-object-link={uri}>
    <button type="button" className="inline-object-link__open" data-object-link-open={target.kind}
      title={`${kind}: ${id}\n${uri}`} onClick={() => { void (occurrence ? api.ui.openObjectLink(uri, { occurrence }) : api.ui.openObjectLink(uri)).catch(useAppStore.getState().reportError) }}>
      <Icon size={14} strokeWidth={1.7} aria-hidden="true" />
      <span className="inline-object-link__label">{label ?? <><span className="inline-object-link__kind">{kind}</span><span className="inline-object-link__id">{id}</span></>}</span>
    </button>
    <button type="button" className="inline-object-link__copy" aria-label={copied ? `${kind} link copied` : `Copy ${kind} link`}
      title={copied ? 'Link copied' : `Copy ${kind} link`} onClick={() => {
        void copyTextToClipboard(uri, useAppStore.getState().reportError).then(ok => { if (ok) setCopiedUri(uri) })
      }}>{copied ? <ThemeStatusCopiedIcon size={12} strokeWidth={1.8} /> : <ThemeActionCopyIcon size={12} strokeWidth={1.6} />}</button>
  </span>
}
