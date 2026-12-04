import { appendFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { relative, resolve } from 'node:path'
import assert from 'node:assert/strict'
import { defineConfig } from 'vitest/config'
import base from '../../../vitest.config'

const root = resolve(import.meta.dirname, '../../..')

const configurationInverses = {
  'republish-stage': ['components/SessionActivityPresentation.tsx', 'reference={stageReference}', 'reference={{ ...reference, regionId }}'],
  'stale-stage-selection': ['components/SessionActivityPresentation.tsx', 'onSelectRegion={selectStage}', 'onSelectRegion={useCallback(selectRegion, [])}'],
  'broadcast-active-file': ['lib/use-observed-app-store.ts', "composer: ['config',", "composer: ['lastActiveFileByWorkspace', 'config',"],
  'republish-cleared-warning': ['store.ts', 'warnings?.length === retained.length ? warnings : retained', 'retained'],
  'broadcast-endpoint': ['lib/use-observed-app-store.ts', "sessionPane: ['config',", "sessionPane: ['runtimeEndpointWarnings', 'config',"],
  'broadcast-receipts': ['lib/use-observed-app-store.ts', 'if (changedReaders) {',
    'if (changedReaders) { for (const inbox of listenersByReceipt.values()) for (const group of inbox.values()) for (const reader of group) changedReaders.add(reader)'],
  'broadcast-shared-key': ['lib/use-observed-app-store.ts', 'inbox.get(key) ?? []', 'Array.from(inbox.values()).flatMap(group => [...group])'],
  'rescan-inboxes': ['lib/use-observed-app-store.ts', 'const edit = directReceiptEdit(beforeReads, afterReads)', 'const edit = undefined'],
  'ignore-local-native-warning': ['components/SessionPane.tsx', "const observeRepair = unobservedIdentity && executionHostId === 'local'", 'const observeRepair = false'],
  'restore-unused-host-warning': ['components/SessionPane.tsx', 'const localNativeWarning = useObservedAppStore',
    "useAppStore(state => (state.runtimeEndpointWarnings ?? []).some(warning => warning.hostId === executionHostId && warning.availability !== 'connected'))\n  const localNativeWarning = useObservedAppStore"],
  'direct-local-receipts': ['lib/use-service-notices.ts', "const receipts = useObservedAppStore('noticeReceipts', true, localScope,", 'const receipts = useAppStore('],
  'direct-shared-receipts': ['lib/use-service-notices.ts', "const shared = useObservedAppStore('noticeReceipts', true, sharedScope,", 'const shared = useAppStore('],
  'direct-reveal': ['components/SessionPane.tsx', "const incomingReveal = useObservedAppStore('sessionPane', observationVisible, consumerScope,", 'const incomingReveal = useAppStore('],
  'direct-derived': ['components/SessionPane.tsx', "const derivedRequest = useObservedAppStore('sessionPane', observationVisible, consumerScope,", 'const derivedRequest = useAppStore('],
  'lose-previous-reveal': ['lib/use-observed-app-store.ts', '[previous.conversationRevealIntent, current.conversationRevealIntent]', '[current.conversationRevealIntent]'],
  'lose-previous-region': ['lib/use-observed-app-store.ts', '[previous.regionDerivedActionRequest, current.regionDerivedActionRequest]', '[current.regionDerivedActionRequest]'],
  'trust-request-session': ['lib/use-observed-app-store.ts', 'panesByRegion.get(request.regionId)', 'scopesBySession.get(request.sessionId)'],
  'repeat-semantic-status': ['lib/session-presentation.ts', " || key === 'semanticStatus'", ''],
  'ignore-working-epoch': ['lib/session-presentation.ts', 'before.stateEnteredAt !== after.stateEnteredAt ||', ''],
  'broadcast-all-sessions': ['lib/use-observed-app-store.ts', 'for (const scope of changed) for',
    'for (const scope of changed.size ? listenersByScope.keys() : changed) for'],
  'broadcast-config': ['lib/use-observed-app-store.ts', "key === 'config' ? configuration?.[kind] : current[key] !== previous[key]", 'current[key] !== previous[key]'],
  'raw-settings': ['components/AgentSessionComposer.tsx', 'sessionPresentationSettings(state)?.completion ?? null', 'state.config'],
  'raw-topic-snapshot': ['components/AgentSessionComposer.tsx', 'const { runtimeWorkspace, resource } = useObservedAppStore',
    "useObservedAppStore('composer', visible, consumerScope, state => state.scratchTopicSnapshots)\n  const { runtimeWorkspace, resource } = useObservedAppStore"],
  'ignore-host': ['lib/use-observed-app-store.ts', 'prior?.hosts !== next?.hosts', 'false'],
  'ignore-topic': ['components/AgentSessionComposer.tsx', ' || directory !== scratch?.topics', ''],
  'raw-mode-workspaces': ['lib/session-presentation.ts', 'const facts = [sessionPresentationSettings(state)?.workspaces,', 'const facts = [state.config?.workspaces,'],
  'read-empty-directory': ['lib/scratch-topic-snapshots.ts', 'return snapshot?.topics ? snapshot : undefined', 'return snapshot'],
  'notify-empty-directory': ['lib/use-observed-app-store.ts', 'if (previous === current) return false', 'return previous !== current'],
  'raw-workspaces': ['lib/conversation-sender-details.ts', 'const membership = sessionPresentationSettings(state)?.workspaces', 'const membership = state.config?.workspaces'],
  'repeat-directories': ['components/AgentSessionComposer.tsx', 'const paths = publishedScratchTopicPaths(topics)', 'const paths = topics'],
  'repeat-status': ['components/AgentSessionComposer.tsx', '[session?.kind, session?.hostId, session?.workspacePath, Boolean(source)', '[session, session?.kind, session?.hostId, session?.workspacePath, Boolean(source)']
} as const
const configurationInverse = process.env.AGENTMUX_RETAINED_CONFIGURATION_INVERSE as keyof typeof configurationInverses | undefined
if (configurationInverse) assert.ok(Object.hasOwn(configurationInverses, configurationInverse))

export default defineConfig({ ...base, root, cacheDir: '.tmp/retained-consumer-notifications-vitest', plugins: [{
  name: 'retained-consumer-source-qualification', enforce: 'pre', transform(original, id) {
    const path = relative(root, id.split('?')[0]!), hash = (value: string) => createHash('sha256').update(value).digest('hex')
    let code = original
    if (configurationInverse) {
      const [file, anchor, inverse] = configurationInverses[configurationInverse]
      if (path === 'apps/desktop/src/renderer/src/' + file) {
        assert.equal(code.split(anchor).length - 1, 1)
        code = code.replace(anchor, inverse)
        process.stderr.write(`MUTATION_APPLIED=${configurationInverse}\n`)
      }
    }
    if (path === 'apps/desktop/src/renderer/src/lib/use-service-notices.ts') {
      // Count selector calls even if there are no notices and no array entries to read.
      for (const [kind, object, field] of [['local', 'state', 'noticeReadReceipts[scope]'], ['shared', 'notices', 'map(item => item.readKey']] as const) {
        const anchor = `state => ${object}.${field}`
        assert.equal(code.split(anchor).length - 1, 1)
        code = code.replace(anchor, `state => ((globalThis as any).__agentmuxReceiptSelection?.('${kind}', scope), ${object}).${field}`)
      }
    }
    const zoneInverse = process.env.AGENTMUX_ZONE_CONTEXT_INVERSE
    if (zoneInverse) assert.ok(['restore-full-catalog', 'forget-retained-zones', 'rescan-tab-addresses', 'retain-removed-address', 'rescan-projected-addresses'].includes(zoneInverse))
    if (path === 'apps/desktop/src/renderer/src/lib/workspace-zone-context.ts' && zoneInverse === 'restore-full-catalog') {
      const anchor = 'const sources = workbenchNavigationSources(state, scratchTopicsForConfig(state.config, state.scratchTopicSnapshots))'
      assert.equal(code.split(anchor).length - 1, 1)
      code = "import { workbenchSelectionCatalog } from './desktop-focus-navigation'\n" + code.replace(anchor, 'workbenchSelectionCatalog(state)\n  ' + anchor)
      process.stderr.write(`MUTATION_APPLIED=${zoneInverse}\n`)
    }
    if (path === 'apps/desktop/src/renderer/src/lib/workbench-navigation-catalog.ts' && zoneInverse === 'forget-retained-zones') {
      const anchor = 'state.config, topics, retained]'
      assert.equal(code.split(anchor).length - 1, 1)
      code = code.replace(anchor, 'state.config, topics]')
      process.stderr.write(`MUTATION_APPLIED=${zoneInverse}\n`)
    }
    if (path === 'apps/desktop/src/renderer/src/lib/session-state.ts' && zoneInverse === 'rescan-tab-addresses' ||
        path === 'apps/desktop/src/renderer/src/lib/workbench-navigation-catalog.ts' && zoneInverse === 'rescan-projected-addresses') {
      const anchor = zoneInverse === 'rescan-tab-addresses'
        ? 'retainNavigationSourcesAfterRemoval(state.tabs, tabs, removedTabIds)'
        : 'shareNavigationTabAddresses(tabs, value.tabs)'
      assert.equal(code.split(anchor).length - 1, 1)
      code = code.replace(anchor, '')
      process.stderr.write(`MUTATION_APPLIED=${zoneInverse}\n`)
    }
    if (path === 'apps/desktop/src/renderer/src/lib/workbench-tabs.ts' && zoneInverse === 'retain-removed-address') {
      const anchor = 'removedTabIds.every(id => before[id] && !spatialSourceAddress(before[id]))'
      assert.equal(code.split(anchor).length - 1, 1)
      code = code.replace(anchor, 'true')
      process.stderr.write(`MUTATION_APPLIED=${zoneInverse}\n`)
    }
    if (path === 'apps/desktop/src/renderer/src/lib/session-presentation.ts') {
      const traversal = 'if (byId.has(id)) duplicates.add(id)'
      assert.equal(code.split(traversal).length - 1, 1)
      code = code.replace(traversal, traversal + '\n      ;(globalThis as any).__agentmuxSessionIndexVisit?.()')
      if (process.env.AGENTMUX_SESSION_INDEX_INVERSE === 'rebuild-after-replacement') {
        const transfer = 'sessionIndexes.set(updated, new SessionPresentationIndex(updated, positions))'
        assert.equal(code.split(transfer).length - 1, 1)
        code = code.replace(transfer, 'void positions')
      }
    }
    if (path === 'apps/desktop/src/renderer/src/lib/session-presentation.ts' && process.env.AGENTMUX_PANE_STATUS_TIME_INVERSE) {
      assert.equal(process.env.AGENTMUX_PANE_STATUS_TIME_INVERSE, 'restore-timed-status')
      const anchor = 'if (previous.status !== next.status) {'
      assert.equal(code.split(anchor).length - 1, 1)
      code = code.replace(anchor, anchor + '\n    return false')
    }
    const paneInverse = process.env.AGENTMUX_PANE_NOTIFICATION_INVERSE
    if (path === 'apps/desktop/src/renderer/src/lib/use-observed-app-store.ts') {
      const visit = 'for (const scope of readers) changed.add(scope)'
      assert.equal(code.split(visit).length - 1, 1)
      code = code.replace(visit, `for (const scope of readers) {
        ;(globalThis as any).__agentmuxRetainedScopeVisit?.(kind)
        changed.add(scope)
      }`)
      const receipt = 'for (const reader of changedReaders ?? []) reader()'
      assert.equal(code.split(receipt).length - 1, 1)
      code = code.replace(receipt, `for (const reader of changedReaders ?? []) {
        ;(globalThis as any).__agentmuxRetainedListener?.('notify', 'noticeReceipts')
        reader()
      }`)
      const dispatch = 'for (const listener of listenersByScope.get(scope)?.listeners ?? []) listener()'
      assert.equal(code.split(dispatch).length - 1, 1)
      code = code.replace(dispatch, `for (const listener of listenersByScope.get(scope)?.listeners ?? []) {
        ;(globalThis as any).__agentmuxRetainedListener?.('notify', listenersByScope.get(scope).kind, scope)
        listener()
      }`)
      const register = 'listeners.add(listener)'
      assert.equal(code.split(register).length - 1, 1)
      code = code.replace(register, register + "\n  ;(globalThis as any).__agentmuxRetainedListener?.('subscribe', kind, scope, listenersByScope)")
      const check = 'const previousSession = (before ??= sessionPresentationById(previous.sessions)).get(id)'
      assert.equal(code.split(check).length - 1, 1)
      code = code.replace(check, ';(globalThis as any).__agentmuxSessionNotificationCheck?.(id)\n      ' + check)
      if (paneInverse === 'scan-all-sessions') {
        const admission = 'const owner = sessionPresentationReplacementOwner(previous.sessions, current.sessions)'
        assert.equal(code.split(admission).length - 1, 1)
        code = code.replace(admission, 'const owner = undefined')
      } else if (paneInverse) {
        assert.equal(paneInverse, 'admit-composer-drafts')
        const anchor = 'sessionPane: paneSessionFacts'
        assert.equal(code.split(anchor).length - 1, 1)
        code = code.replace(anchor, 'sessionPane: sessionFacts')
      }
    }
    const speakerInverse = process.env.AGENTMUX_PANE_SPEAKER_INVERSE
    if (speakerInverse) assert.ok(['restore-imperative-metadata', 'forget-project-membership'].includes(speakerInverse))
    let speakerMutated = false
    if (path === 'apps/desktop/src/renderer/src/components/SessionPane.tsx' && speakerInverse === 'restore-imperative-metadata') {
      const anchor = 'metadata.get(id) ?? currentConversationSpeakerMetadata(id, {'
      assert.equal(code.split(anchor).length - 1, 1)
      code = code.replace(anchor, 'currentConversationSpeakerMetadata(id, {')
      speakerMutated = true
    }
    if (path === 'apps/desktop/src/renderer/src/lib/conversation-sender-details.ts') {
      if (speakerInverse === 'forget-project-membership') {
        const membership = 'value = [membership, ...speakerIds.flatMap(id => {'
        assert.equal(code.split(membership).length - 1, 1)
        code = code.replace(membership, 'value = [undefined, ...speakerIds.flatMap(id => {')
        speakerMutated = true
      }
      const anchor = 'export function createConversationSpeakerMetadataReader(snapshot: SpeakerSnapshot) {'
      assert.equal(code.split(anchor).length - 1, 1)
      code = code.replace(anchor, anchor + '\n  ;(globalThis as any).__agentmuxConversationSpeakerMetadataRead?.()')
    }
    if (path === 'apps/desktop/src/renderer/src/components/SessionPane.tsx' && process.env.AGENTMUX_PANE_SNAPSHOT_INVERSE) {
      assert.equal(process.env.AGENTMUX_PANE_SNAPSHOT_INVERSE, 'restore-unused-snapshot')
      const anchor = '  const firstPromptSelector = useMemo(() => createFirstPromptSelector(sessionId), [sessionId])'
      assert.equal(code.split(anchor).length - 1, 1)
      code = code.replace(anchor, "  const timelineSnapshot = useObservedAppStore('sessionPane', observationVisible, consumerScope, (state) => state.timelines[sessionId])\n" + anchor)
    }
    if (process.env.AGENTMUX_PANE_SNAPSHOT_LOADED && (path.startsWith('apps/desktop/src/') || path.endsWith('/retained-consumer-notifications.test.tsx')))
      appendFileSync(process.env.AGENTMUX_PANE_SNAPSHOT_LOADED, JSON.stringify({ path, originalSHA256: hash(original), effectiveSHA256: hash(code), ...(speakerMutated ? { speakerInverse } : {}) }) + '\n')
    if (code !== original) return { code, map: null }
  }
}, ...base.plugins ?? []], test: { ...base.test, testTimeout: 15000, include: ['apps/desktop/test/retained-consumer-notifications.test.tsx'] } })
