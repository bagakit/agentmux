import { createHash } from 'node:crypto'
export const takeoverMutations = {
  'promotion-display-space': { path: 'packages/core/src/public-rpc-service.ts', before: 'spaceId: destination.reference.spaceId, zoneId: located.address.zoneId', after: 'spaceId: located.address.spaceId, zoneId: located.address.zoneId', test: 'category display selector' },
  'promotion-forces-home-zone': { path: 'packages/core/src/public-rpc-service.ts', before: 'spaceId: destination.reference.spaceId, zoneId: located.address.zoneId', after: "spaceId: destination.reference.spaceId, zoneId: JSON.stringify([destination.reference.spaceId, 'home'])", test: 'category display selector' },
  'trust-lookalike-creation-error': { path: 'apps/host/src/spatial-agent-control.ts', before: "if (!(error instanceof AgentMuxError) || error.code !== 'AGENT_CREATION_UNKNOWN') throw error", after: "if (error.code !== 'AGENT_CREATION_UNKNOWN') throw error", test: 'a lookalike creation error' },
  'skip-handoff-close': { path: 'packages/core/src/public-rpc-service.ts', before: 'await this.closeTakeoverSource(transferred, advance, context)', after: 'transferred', test: 'the CLI closes only the opted-in' },
  'hide-source-stop-after-recipient-retired': { path: 'packages/core/src/public-rpc-service.ts', before: 'if (!canStopSource && !retiredRecipient && !recipientExited) return report', after: 'if (!canStopSource && !recipientExited) return report', test: 'recipient retirement keeps source Stop evidence independent' },
  'trust-delivery-before-handoff': { path: 'packages/core/src/public-rpc-service.ts', before: 'const advance = ready ? request : undefined', after: 'const advance = request', test: 'when a recipient becomes ready' },
  'advance-source-stop-after-first-run-exit': { path: 'packages/core/src/public-rpc-service.ts', before: 'if (!request || !canStopSource) return report', after: 'if (!recipientExited && (!request || !canStopSource)) return report', test: 'holds outstanding Stop' },
  'advance-automation-after-first-run-exit': { path: 'packages/core/src/public-rpc-service.ts', before: 'canTransfer ? { assertCurrent: admit } : undefined', after: 'canTransfer || takeoverRecipientExited(agent.takeoverRecipient) ? { assertCurrent: admit } : undefined', test: 'holds outstanding Automation' },
  'hide-first-run-evidence': { path: 'apps/host/src/spatial-agent-control.ts', before: 'report.agent.takeoverRecipient = takeoverRecipient', after: 'void takeoverRecipient', test: 'rechecks a previously opened Takeover after first Run exit' },
  'local-c-never-continues': { path: 'apps/host/src/spatial-agent-control.ts', before: 'await createOriginalLocalTakeover(previous, request)', after: 'void previous', test: 'explicit continuation advances a C-only' },
  'local-c-context-not-frozen': { path: 'apps/host/src/spatial-agent-control.ts', before: 'if (takeover) await prepareContext()', after: 'if (false) await prepareContext()', test: 'real Club freezes its original Profile' },
  'local-c-source-note-unchecked': { path: 'packages/core/src/client.ts', before: 'input.sourceAgentMuxNote !== original.takeoverSourceAgentMuxNote', after: 'false', test: 'trusted original C rejects every changed context' },
  'local-c-optional-unchecked': { path: 'packages/core/src/client.ts', before: '!isDeepStrictEqual(input.optionalContext, original.takeoverOptionalContext)', after: 'false', test: 'trusted original C rejects every changed context' },
  'local-c-caller-unchecked': { path: 'packages/core/src/client.ts', before: 'return await this.createConfiguredHostAgentWithDelivery({ ...input, takeover: original.takeover }, caller)', after: 'return await this.createConfiguredHostAgentWithDelivery({ ...input, takeover: original.takeover })', test: 'trusted spatial composition preserves real caller' },
  'healthy-c-reenters-creator': { path: 'apps/host/src/spatial-agent-control.ts', before: "if (observed.agent || observed.outcome === 'retired' || previous.execution.hostId", after: "if (observed.outcome === 'retired' || previous.execution.hostId", test: 'already confirmed original Agent remains a read' },
  'display-hides-club': { path: 'packages/core/src/agent-takeover.ts', before: "const spaces = new Set(address.zoneId ? graph.bindings.filter(value => value.zoneId === address.zoneId).map(value => value.spaceId) : address.spaceId ? [address.spaceId] : [])", after: "const spaces = new Set(address.spaceId ? [address.spaceId] : [])", test: 'category display selector' },
  'skip-final-policy': { path: 'apps/host/src/spatial-agent-control.ts', before: 'if (currentTarget || takeoverRequiresPromotion(admission.graph, admission.record.address, source)) await assertPromotionEnabled(options.configurationPath)', after: 'if (false) await assertPromotionEnabled(options.configurationPath)', test: 'final admission rechecks exact policy' },
  'unqualified-source': { path: 'packages/core/src/agent-takeover.ts', before: "const zones = new Set(graph.bindings.filter(value => value.spaceId === reference.spaceId).map(value => value.zoneId))", after: "return takeoverOrganization(graph.spaces.find(value => value.spaceId === reference.spaceId), reference.runtimeId); const zones = new Set(graph.bindings.filter(value => value.spaceId === reference.spaceId).map(value => value.zoneId))", test: 'unrelated real Project' },
  'public-raw-fact': { path: 'packages/core/src/client.ts', before: "async createHostAgentWithDelivery(input: AgentMuxHostAgentCreateInput) {\n    if ('takeover' in input || 'derivation' in input)", after: "async createHostAgentWithDelivery(input: AgentMuxHostAgentCreateInput) {\n    if ('derivation' in input)", test: 'public execution and direct/Hosted' },
  'incoming-uses-old-sid': { path: 'packages/core/src/spatial-state.ts', before: "[['incoming', value.execution.runtimeId ?? '', value.agentSessionId]]", after: "[['incoming', value.execution.runtimeId ?? '', value.takeover.source.agentSessionId ?? '']]", test: 'actual CLI opens' },
  'unbound-takeover-recipient': { path: 'packages/core/src/public-rpc-service.ts', before: "input.direction !== 'incoming' || input.subject.agentSessionId !== caller.agentSessionId ||", after: "input.direction !== 'incoming' ||", test: 'the authenticated recipient reads its exact incoming Takeover' },
  'cross-core-is-local': { path: 'packages/core/src/public-rpc-service.ts', before: 'const sameCore = (request.content.agentTarget?.runtimeId ?? current.runtimeId) === identity.runtimeId', after: 'const sameCore = true', test: 'separate execution Core' },
  'source-runtime-ignored': { path: 'packages/core/src/public-rpc-service.ts', before: 'if (origin.expectedRuntimeId !== undefined && origin.expectedRuntimeId !== identity.runtimeId)', after: 'if (false)', test: 'exact source Runtime pin' },
  'restore-drops-provenance': { path: 'packages/core/src/agent-session-codec.ts', before: '...(creation.takeover === undefined ? {} : { takeover: parseAgentTakeoverProvenance(creation.takeover) }),', after: '', test: 'independent reader processes' }
}
export function takeoverSource(relativePath, original, mutant) {
  const selected = mutant && takeoverMutations[mutant]
  if (mutant && !selected) throw new Error('Unknown Takeover production mutation.')
  let loaded = original
  if (selected?.path === relativePath) {
    const count = original.split(selected.before).length - 1
    if (count !== 1) throw new Error('Takeover mutation did not match its exact original owner: ' + mutant)
    loaded = original.replace(selected.before, selected.after)
  }
  const sha = value => createHash('sha256').update(value).digest('hex')
  return { loaded, receipt: { path: relativePath, mutation: mutant ?? null, originalSHA256: sha(original), loadedSHA256: sha(loaded), changed: loaded !== original } }
}
