import { defineConfig } from 'vitest/config'
import source from '../scripts/fixtures/agent-information-card/vitest.owning.config.mts'
import { appendFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { relative, resolve } from 'node:path'
const mutations = {
  'reuse-exited-takeover': ['lib/session-takeover.ts', 'previousRequestId = exited.operationId', 'previousRequestId = undefined'],
  'handoff-launcher-art': ['components/DerivedActionPage.tsx', "resolveBrandHero('derived', realm)", "resolveBrandHero('banner', realm)"],
  'ignore-saved-result': ['lib/session-takeover.ts', "const historyReceipt = source.kind === 'saved'", "const historyReceipt = false && source.kind === 'saved'"],
  'resume-default-missing': ['components/SessionTakeoverSurface.tsx', 'return exact.length === 1 ? exact[0]!.destination : undefined', 'return undefined'],
  'cartesian-destinations': ['components/SessionTakeoverSurface.tsx', 'agentNewTabDestinations(catalog, facts.layouts, execution, placement)', 'agentNewTabDestinations(catalog, facts.layouts, execution)'],
  'display-group-insertion-order': ['components/SessionTakeoverSurface.tsx', 'groupIds(layout.root).map', 'layout.groups.map(group => group.id).map'],
  'display-ignores-destination': ['components/SessionTakeoverSurface.tsx', 'selectDestination(choice?.destination, ordinary)', 'selectDestination(choice?.destination)'],
  'display-all-projects': ['components/SessionTakeoverSurface.tsx', 'options={showAllProjects ? placements : projectPlacements}', 'options={placements}'],
  'display-forgets-missing-group': ['components/SessionTakeoverSurface.tsx', 'ordinary ? selectedZone?.workspaceId : undefined', 'ordinary ? targetZone?.workspaceId : undefined'],
  'display-location-search-threshold': ['components/SessionTakeoverSurface.tsx', 'label="Takeover display location" appearance="identity" searchable', 'label="Takeover display location" appearance="identity"'],
  'display-location-disambiguation': ['components/SessionTakeoverSurface.tsx', '...(!workspace || (names.get(name) ?? 0) > 1 ? { description } : {})', '...(!workspace || (names.get(name) ?? 0) > 1 ? {} : {})'],
  'takeover-nature-preview-misclassified': ['lib/session-takeover.ts', 'return agentTakeoverNature(original, target)', "return original && target ? 'takeover' : null"],
  'takeover-nature-preview-fabricated': ['components/SessionTakeoverSurface.tsx', 'takeoverNatureLabel(nature)}</p>', "takeoverNatureLabel(nature ?? 'takeover')}</p>"],
  'takeover-nature-snapshot-only': ['components/SessionTakeoverSurface.tsx', 'const graph = useAppStore(currentCoreSpatialGraph)', 'const graph = currentCoreSpatialGraph()'],
  'takeover-clear-follows-default': ['components/SessionTakeoverSurface.tsx', 'setChosenResource(next ? { zoneId: next.zoneId, spaceId: next.spaceId } : null)', 'setChosenResource(next ? { zoneId: next.zoneId, spaceId: next.spaceId } : undefined)'],
  'source-run-dropped': ['lib/session-takeover.ts', 'const expectedRun = source.kind === \'session\' ? source.expectedRun : snapshot?.kind === \'agent\' ? snapshot.control.run : undefined', 'const expectedRun = undefined'],
  'request-not-checkpointed': ['lib/session-takeover.ts', 'await checkpointAgentOperations()\n    const result = await api.spatial.openAgent(request, frozen.coreRuntimeId)', 'const result = await api.spatial.openAgent(request, frozen.coreRuntimeId)'],
  'check-creates-agent': ['lib/session-takeover.ts', 'const result = await api.spatial.inspectOperation({ target: { operationId: requestId } }, source.coreRuntimeId)', 'await api.spatial.openAgent(source.coreRequest); const result = await api.spatial.inspectOperation({ target: { operationId: requestId } }, source.coreRuntimeId)'],
  'prepared-stage-stays-locked': ['components/SessionTakeoverSurface.tsx', 'setUnconfirmed(false)\n      if (launch)', 'setUnconfirmed(true)\n      if (launch)'],
  'prepared-core-reference-stale': ['lib/agent-operation-feedback.ts', 'return retained\n}', 'return operation\n}'],
  'club-binding-ignored': ['lib/session-takeover.ts', "if (!confirmed) throw new Error('The Mote content is retained;", "if (false) throw new Error('The Mote content is retained;"],
  'saved-club-avatar-ignored': ['components/SessionTakeoverSurface.tsx', 'manualIcon={icons[space.spaceId] ?? null}', 'manualIcon={null}'],
  'prepared-topic-reminted': ['store.ts', 'const topicId = preparation?.topicId ?? mintObjectId()', 'const topicId = mintObjectId()'],
  'closed-preparation-reopened': ['store.ts', "(!preparation || preparation.createPresentation === true)", 'true'],
  'promotion-default-dropped': ['components/SessionTakeoverSurface.tsx', 'const sourceClubExecutor = scratch?.hostId === source.hostId ? clubExecutors.find(executor => executor.id === source.executorId)?.id : undefined', 'const sourceClubExecutor = clubExecutors[0]?.id'],
  'promotion-remote-offered': ['components/SessionTakeoverSurface.tsx', 'promotion && Boolean(targetZone?.hostId && !isLocalTakeoverResource(targetZone))', 'false'],
  'promotion-details-block-target': ['space-addresses.ts', 'topic.readError && !originalMoteDirectory ?', 'topic.readError ?'],
  'promotion-cross-host-executor': ['components/SessionTakeoverSurface.tsx', 'scratch?.hostId === source.hostId ? clubExecutors.find(executor => executor.id === source.executorId)?.id : undefined', 'clubExecutors.find(executor => executor.id === source.executorId)?.id'],
  'promotion-main-changed': ['lib/session-takeover.ts', "if (baseline.defaults.conversation) throw new Error('This Mote already has a Main. Review the current Main before continuing this original preparation.')", 'if (baseline.defaults.conversation) delete request.moteMain; else'],
  'promotion-result-needs-old-source': ['lib/session-takeover.ts', 'if (!retainedReceipt && !historyReceipt)', 'if (!historyReceipt)'],
  'promotion-check-navigates': ['components/SessionTakeoverSurface.tsx', 'if (report) await accept(report, operations.find(operation => operation.operationId === report.requestId))', 'if (report) await accept(report, operations.find(operation => operation.operationId === report.requestId), false, true)'],
  'promotion-clearing-hidden': ['components/SessionTakeoverSurface.tsx', 'selectedResource && !workingSource.clubPreparation && !destinationDisabled ?', 'false ?'],
  'promotion-executor-identity-dropped': ['components/SessionTakeoverSurface.tsx', 'appearance="identity" menuBoundary={takeoverBoundary} placeholder="Choose an Executor"', 'placeholder="Choose an Executor"'],
  'promotion-exact-mote-scans-library': ['topic-knowledge.ts', 'const exactMoteId = moteView ? p.topicId as string | undefined : undefined', 'const exactMoteId = undefined as string | undefined'],
  'promotion-archive-leaks': ['mote-directory.ts', "&& topic.moteArchive?.state !== 'archived'", ''],
  'promotion-archive-admitted': ['promotion-policy.ts', "archive.state === 'archived' && !await admitted()", 'false'],
  'promotion-art-dropped': ['components/SessionTakeoverSurface.tsx', '{promotion ? !promotionReview && <img className="session-takeover__promotion-art" src={promotionArt} alt="" /> : undefined}', '{null}'],
  'promotion-target-called-club': ['components/SessionTakeoverSurface.tsx', "'Continue in a Mote.'", "'Continue in a Club.'"],
  'promotion-celebration-without-receipt': ['components/SessionTakeoverSurface.tsx', "report.agent.initialPrompt === 'confirmed'", "report.agent.initialPrompt !== 'confirmed'"],
  'promotion-thread-outcome-hidden': ['components/SessionTakeoverSurface.tsx', 'Choose an Executor to start the Thread’s new Agent.', 'Choose an Executor.'],
  'promotion-card-stays-visible': ['lib/agent-operation.ts', 'operation.takeoverSource.clubPreparation?.operationId === operation.operationId', 'false'],
  'promotion-eager-main-dispatch': ['mote/main-setup.ts', 'if (!record.takeover) await beforeWrite()', 'await beforeWrite()'],
  'promotion-repeat-unknown-main': ['components/SessionTakeoverSurface.tsx', "(!mainIssue || mainIssue.code === 'MOTE_PROMOTION_MAIN_CAN_ADVANCE')", 'true'],
  'promotion-cancel-leaves-main-write': ['spatial-state.ts', 'takeoverCancellationRecord(current.graph, record.requestId)) throw new AgentMuxError(', 'false) throw new AgentMuxError('],
  'promotion-main-dropped': ['public-rpc-service.ts', 'await this.settleTakeoverMain(produced, true, operationContext, request.moteMain)', 'produced'],
  'promotion-file-task-dropped': ['agent-takeover-context.ts', "mote ? takeover + '\\n\\n' + renderAmuxProtocol('mote-promotion', mote.task ?? 'initialize', { space: mote.spaceId, zone: mote.zoneId }) : takeover", 'takeover'],
  'promotion-thread-task-dropped': ['public-rpc-service.ts', "nature === 'promotion' && destination && located.address.zoneId", 'false'],
  'promotion-unconfirmed-task': ['public-rpc-service.ts', "nature === 'promotion' && destination && located.address.zoneId", "destination?.kind === 'mote' && located.address.zoneId"]
} as const
const mutation = process.env.TAKEOVER_FLOW_MUTANT as keyof typeof mutations | undefined
if (mutation && !mutations[mutation]) throw Error('Choose an exact Takeover flow mutation')
export default defineConfig({ ...source, resolve: { ...source.resolve, alias: [
  { find: /^@agentmux\/host\/mote-model$/u, replacement: resolve(source.root!, 'apps/host/src/mote-model.ts') },
  { find: /^@agentmux\/host\/mote-resources$/u, replacement: resolve(source.root!, 'apps/host/src/mote-resources.ts') },
  ...(Array.isArray(source.resolve?.alias) ? source.resolve.alias : []),
] }, plugins: [...source.plugins ?? [], {
  name: 'takeover-flow-loaded-owner', enforce: 'pre', transform(original, id) {
    const path = relative(source.root!, id.split('?')[0]!)
    if (!path.startsWith('apps/desktop/src/') && !path.startsWith('packages/core/src/') && !path.startsWith('apps/host/src/')) return
    let loaded = original
    const change = mutation && mutations[mutation]
    if (change && path.endsWith('/' + change[0])) {
      if (original.split(change[1]).length !== 2) throw Error('The Takeover flow mutation requires one original production anchor: ' + mutation)
      loaded = original.replace(change[1], change[2])
    }
    if (process.env.TAKEOVER_FLOW_LOADED) {
      const hash = (value: string) => createHash('sha256').update(value).digest('hex')
      appendFileSync(process.env.TAKEOVER_FLOW_LOADED, JSON.stringify({ path, originalSHA256: hash(original), loadedSHA256: hash(loaded),
        ...(loaded === original ? {} : { mutation }) }) + '\n')
    }
    return loaded === original ? undefined : { code: loaded, map: null }
  }
}], test: { ...source.test,
  include: ['apps/desktop/test/takeover-flow.test.tsx'], passWithNoTests: false } })
