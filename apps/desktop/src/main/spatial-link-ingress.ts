import { mintObjectId } from '@agentmux/core/object-id'
import { AGENTMUX_CONTROL_SCHEMA_VERSION, parseAmuxObjectLink, formatAmuxObjectLink, agentSessionInspectCommand, type AgentMuxControlFocusRequest, type AgentMuxControlRequest, type AgentMuxControlResult } from '@agentmux/core'
import { hasRecallLinkLibrary, RECALL_LINK_LIBRARY_REQUIRED, type AmuxObjectLinkTarget, type ScopedAmuxRecallLinkTarget } from '@agentmux/core/sharing'
import type { CapsuleOpenResult, CapsuleParamsMap } from '@agentmux/core/capsule'
import { parseNodeLocateResult, type NodeLocateParams, type NodeLocateResult, type NodeLocatedMatch } from '@agentmux/core/node-locator'
import { nearbyCapsulePlacement, type ObjectLinkOccurrence } from '../shared/object-link-source.js'

type CapsuleOpen = CapsuleParamsMap['capsule.open']
type HostLink = Extract<ReturnType<typeof parseAmuxObjectLink>, { kind: 'host' }>

export type HostLinkPorts = {
  focusMote?(request: AgentMuxControlFocusRequest, signal: AbortSignal): Promise<AgentMuxControlResult>
  locate(input: NodeLocateParams, signal: AbortSignal): Promise<NodeLocateResult>
  openCapsule(input: CapsuleOpen & { hostId: string; expectedRuntimeId: string; objectLink?: string }, signal: AbortSignal): Promise<CapsuleOpenResult>
}

export async function locateObjectLinkHost(target: HostLink, locate: (input: NodeLocateParams, signal?: AbortSignal) => Promise<NodeLocateResult>, signal?: AbortSignal) {
  const input = { alias: target.alias, ...(target.runtimeId === undefined ? {} : { expectedRuntimeId: target.runtimeId }) }
  const result = parseNodeLocateResult(await locate(input, signal), input)
  signal?.throwIfAborted()
  if (result.status !== 'unique') throw new Error(`Node location is ${result.status}. Confirmed candidates: ${JSON.stringify(result.matches.map(match => ({ hostId: match.hostId, runtimeId: match.publication.node.runtimeId, alias: match.publication.node.alias })))}. ${result.issues.map(issue => `${issue.hostId}: ${issue.message}`).join(' ')} Inspect the configured Hosts or use a link pinned to the original Runtime; no resource was opened.`)
  const node = result.matches[0]!
  return { node, objectLink: formatAmuxObjectLink({ ...target, runtimeId: node.publication.node.runtimeId }) }
}

type Execute = (request: AgentMuxControlRequest, signal: AbortSignal) => Promise<AgentMuxControlResult>
type OpeningTarget = Exclude<AmuxObjectLinkTarget, { kind: 'recall' }> | ScopedAmuxRecallLinkTarget
type Opening = { target: OpeningTarget; occurrence?: ObjectLinkOccurrence; finish: (issue: string | null) => void }
type Execution = Opening & { controller: AbortController }
const SUPERSEDED = 'This object link opening was superseded by a newer link before confirmation. Inspect its exact original object before retrying. The original workface and healthy Agents are kept.'
const INTERRUPTED = 'Object link opening was interrupted before confirmation. Your current workface and healthy Agents are kept; retry the exact object link.'

/** One native URL intent, handed to the original control owner after real renderer initialization. */
export class SpatialLinkIngress {
  private readonly pending = new Map<string, Opening>()
  private readonly executions = new Map<string, Execution>()
  private execute: Execute | null = null
  private report: ((message: string) => void) | null = null
  private issue: string | null = null
  private openCapsule: ((capsuleId: string, operationId: string, signal: AbortSignal, placement?: CapsuleOpen['placement']) => Promise<CapsuleOpenResult>) | null = null
  private hostLinks: HostLinkPorts | null = null

  /** Resolves only this opening's original diagnostic; fire-and-forget consumers never reject. */
  receive(raw: string, occurrence?: ObjectLinkOccurrence): Promise<string | null> {
    let decoded: AmuxObjectLinkTarget
    try { decoded = parseAmuxObjectLink(raw) }
    catch (error) {
      const issue = `This object link was not opened. ${error instanceof Error ? error.message : String(error)} Copy its exact object link again. Your current workface is kept.`
      this.publish(issue)
      return Promise.resolve(issue)
    }
    if (decoded.kind === 'recall' && !hasRecallLinkLibrary(decoded)) {
      const issue = `${RECALL_LINK_LIBRARY_REQUIRED} Your current workface is kept.`
      this.publish(issue)
      return Promise.resolve(issue)
    }
    const target: OpeningTarget = decoded
    this.issue = null
    const contextual = occurrence && (target.kind === 'capsule' || target.kind === 'host' && target.resource?.kind === 'capsule')
    const key = contextual ? occurrence.tabId : ''
    const previous = this.executions.get(key)
    this.executions.delete(key)
    previous?.controller.abort()
    previous?.finish(SUPERSEDED)
    this.pending.get(key)?.finish(SUPERSEDED)
    const result = new Promise<string | null>(finish => { this.pending.set(key, { target, ...(contextual ? { occurrence } : {}), finish }) })
    this.drain()
    return result
  }

  ready(execute: Execute, report: (message: string) => void, openCapsule?: NonNullable<SpatialLinkIngress['openCapsule']>, hostLinks?: HostLinkPorts): void {
    this.execute = execute; this.report = report
    this.openCapsule = openCapsule ?? null
    this.hostLinks = hostLinks ?? null
    this.drain()
  }

  unavailable(): void {
    this.execute = null; this.report = null; this.openCapsule = null; this.hostLinks = null
    const executions = [...this.executions.values()]
    this.executions.clear()
    for (const execution of executions) {
      execution.controller.abort()
      if (!execution.occurrence) this.issue = INTERRUPTED
      execution.finish(INTERRUPTED)
    }
  }

  private publish(issue: string): void {
    this.issue = issue
    if (!this.report) return
    try { this.report(issue); this.issue = null }
    catch { /* Keep the original diagnostic for readiness; reporting cannot reject the opening. */ }
  }

  private drain(): void {
    if (!this.execute || !this.report) return
    if (this.issue) this.publish(this.issue)
    for (const [key, opening] of this.pending) {
      this.pending.delete(key)
      this.start(key, opening, this.execute)
    }
  }

  private start(key: string, opening: Opening, execute: Execute): void {
    let { target } = opening
    const controller = new AbortController()
    const execution: Execution = { ...opening, controller }
    this.executions.set(key, execution)
    const current = () => !controller.signal.aborted && this.executions.get(key) === execution
    const navigate = async (): Promise<string | null> => {
      let node: NodeLocatedMatch | undefined
      let objectLink: string | undefined
      if (target.kind === 'host') {
        const hostLinks = this.hostLinks
        if (!hostLinks) throw new Error('The original Node link owner is unavailable. Configure and inspect the original Host before retrying.')
        const located = await locateObjectLinkHost(target, input => hostLinks.locate(input, controller.signal), controller.signal)
        if (!current()) return null
        node = located.node
        objectLink = located.objectLink
        if (target.resource) target = target.resource
      }
      if (target.kind === 'capsule') {
        const local = !node || node.hostId === 'local'
        if (local && !this.openCapsule || !local && !this.hostLinks) throw new Error('The original Capsule presentation owner is unavailable.')
        const operationId = mintObjectId()
        const placement = nearbyCapsulePlacement(opening.occurrence)
        const result = local ? await this.openCapsule!(target.capsuleId, operationId, controller.signal, placement.placement)
          : await this.hostLinks!.openCapsule({ hostId: node!.hostId, expectedRuntimeId: node!.publication.node.runtimeId,
            capsuleId: target.capsuleId, operationId, ...placement, ...(objectLink === undefined ? {} : { objectLink }) }, controller.signal)
        if (!current()) return null
        if (result.capsuleId !== target.capsuleId || result.operationId !== operationId) throw new Error('The Capsule owner returned another object or operation.')
        return result.rendering.status === 'unavailable'
          ? `Capsule opening is unconfirmed. ${result.rendering.reason} Inspect this Desktop's original Browser/Region opening ${operationId}; the page and current workface are kept.` : null
      }
      let request: AgentMuxControlFocusRequest
      const base = { schemaVersion: AGENTMUX_CONTROL_SCHEMA_VERSION, requestId: mintObjectId(), operation: 'focus' as const, inputPolicy: 'preserve' as const }
      if (target.kind === 'host') {
        request = { ...base, target: { kind: 'settings', sectionId: 'hosts', hostId: node!.hostId } }
      } else if (target.kind === 'goal' || target.kind === 'mote' || target.kind === 'mote-group' || target.kind === 'human-chat' || target.kind === 'recall') {
        request = { ...base, target }
      } else if (target.kind === 'agent') {
        const discovery = await execute({ schemaVersion: AGENTMUX_CONTROL_SCHEMA_VERSION, requestId: mintObjectId(), operation: 'space.ls', target: {} }, controller.signal)
        if (controller.signal.aborted) return null
        if (discovery.operation !== 'space.ls') throw new Error('The spatial discovery owner returned another operation.')
        const agentId = target.agentSessionId
        const regions = discovery.catalog.regions.filter(region => region.kind === 'agent' && region.agentSessionId === agentId &&
          (!node || region.execution !== null && node.hostIds.includes(region.execution.hostId)))
        const regionIds = new Set(regions.map(region => region.regionId))
        const locations = discovery.catalog.locations.filter(location => regionIds.has(location.regionId))
        if (locations.length !== 1) throw new Error(`Agent ${JSON.stringify(target.agentSessionId)} has ${locations.length} confirmed display candidates. Its existence and health are not determined by this observation. Candidates: ${JSON.stringify(locations)}. Inspect the original Session with ${agentSessionInspectCommand(target.agentSessionId, node?.hostId)}; use amux --skill to choose its exact current position or original open/resume action.`)
        const location = locations[0]!
        request = { ...base, target: { kind: 'space', regionId: location.regionId, tabId: location.tabId,
          displayWorkspaceId: location.displayWorkspaceId, groupId: location.groupId,
          ...(location.spaceId === null ? {} : { spaceId: location.spaceId }), ...(location.zoneId === null ? {} : { zoneId: location.zoneId }) },
          expectedAgentSessionId: target.agentSessionId,
          ...(node ? { expectedAgentHostId: regions.find(region => region.regionId === location.regionId)!.execution!.hostId } : {}) }
      } else {
        const selector = target.kind === 'region' ? { regionId: target.regionId } : target.kind === 'tab' ? { tabId: target.tabId }
          : target.kind === 'space' ? { spaceId: target.spaceId } : { zoneId: target.zoneId }
        request = { ...base, target: { kind: 'space', ...selector } }
      }
      if (controller.signal.aborted) return null
      const originalFocus = target.kind === 'mote' && target.address ? this.hostLinks?.focusMote : execute
      if (!originalFocus) throw new Error('The original Mote address authority is unavailable. Keep the exact link and restore its original connection.')
      const result = await originalFocus(request, controller.signal)
      if (result.operation === 'focus' && (result.navigation.expectedAgentSessionId !== request.expectedAgentSessionId || result.navigation.expectedAgentHostId !== request.expectedAgentHostId))
        throw new Error('The original navigation owner did not confirm the requested Agent identity condition.')
      if (!current()) return null
      if (result.operation !== 'focus') throw new Error('The original navigation owner returned another operation.')
      const visible = target.kind === 'host'
        ? result.overlays.settingsPage?.visible === true && result.overlays.settingsPage.sectionId === 'hosts' && result.overlays.settingsPage.hostId === node?.hostId
        : target.kind === 'mote-group' ? result.presentation.state === 'floating' && result.presentation.moteGroup?.groupId === target.groupId
        : target.kind === 'human-chat' ? result.presentation.state === 'main-visible' && result.navigation.selection.surface === 'human-context'
          && result.presentation.humanChat?.chatId === target.chatId && result.presentation.humanChat.messageId === target.messageId
        : target.kind === 'recall' ? result.presentation.recall?.libraryId === target.libraryId &&
          result.presentation.recall.noteId === target.noteId && result.presentation.recall.blockId === target.blockId
          && (result.presentation.state === 'main-visible' || result.presentation.state === 'window')
        : result.presentation.state === 'main-visible' || result.presentation.state === 'floating'
      if (result.navigation.state === 'rejected' || result.navigation.state === 'unconfirmed' || !visible) {
        const issue = result.issues.map(item => `${item.code}: ${item.message} ${item.recovery}${item.candidates ? ` Candidates: ${JSON.stringify(item.candidates)}` : ''}`).join('\n')
        return `Object link opening is unconfirmed. Navigation: ${result.navigation.state}; presentation: ${result.presentation.state}. ${issue} The original workface and healthy Agents are kept.`
      }
      return null
    }
    const complete = (issue: string | null): void => {
      if (!current()) return
      this.executions.delete(key)
      if (issue && !opening.occurrence) this.publish(issue)
      opening.finish(issue)
    }
    void navigate().then(complete, error => complete(`This object link could not be opened. ${error instanceof Error ? error.message : String(error)} Inspect its exact object and retry; the original workface is kept.`))
  }
}

/** Other arguments belong to Electron/the OS. Only this application's explicit URL is consumed. */
export function receiveSpatialLinkArguments(ingress: SpatialLinkIngress, argv: readonly string[]): void {
  for (const argument of argv) if (/^amux:/iu.test(argument)) ingress.receive(argument)
}
