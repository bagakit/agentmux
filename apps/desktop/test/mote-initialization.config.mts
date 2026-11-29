import { resolve } from 'node:path'
import { appendFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { defineConfig } from 'vitest/config'
import owning from '../scripts/fixtures/mote-navigation-footer/vitest.owning.config.mts'
const root = resolve(import.meta.dirname, '../../..')
const mutations: Record<string, { file: string; before: string; after: string }> = {
  'oversize-narrow-tools': { file: 'SpaceWorkbenchShell.tsx', before: ' || sidebars.chromeInFrame === true', after: '' },
  'reuse-unconfirmed-profile': { file: 'PmoTeamsTopicFloatingPanel.tsx', before: "material && (topic.quickMode?.status === 'unconfirmed' ||", after: 'material && (false ||' },
  'skip-empty-profile-handoff': { file: 'MoteProfilePopover.tsx', before: '!owner.reference && onOpenInSpace ?', after: 'false ?' },
  'generic-thread-title': { file: 'MoteInternalThreads.tsx', before: ': tabTitle || context?.name || member.agentSessionId', after: ': context?.name || member.agentSessionId' },
  'hide-requested-materials': { file: 'SpaceTopicsTree.tsx', before: 'sidebars?.revealTools?.()', after: 'void sidebars' },
  'show-thread-tools': { file: 'SpaceWorkbenchShell.tsx', before: ' && sidebars.spaceToolsAvailable !== false', after: '' },
  'leak-tool-toggle': { file: 'TopRowChrome.tsx', before: ' || sidebars?.spaceToolsAvailable === false) return null', after: ') return null' },
  'read-hidden-agents': { file: 'SpaceWorkbenchShell.tsx', before: 'visible={active && visible}', after: 'visible={active}' },
  'reset-agents-on-profile': { file: 'space-content-presentation.tsx', before: '    current.current = owner', after: "    useAppStore.setState({ workspaceTool: 'files-branches' }); current.current = owner" },
  'hide-profile-context': { file: 'MoteDetailsPanel.tsx', before: '{soulOpen ? <div className="mote-details__original-context">', after: '{soulOpen && scope.topic.summary ? <div className="mote-details__original-context">' },
  'repeat-confirmed-goal': { file: 'GoalContinuationControl.tsx', before: '(reading.pending || reading.confirmed)', after: 'reading.pending' },
  'hide-review-intent': { file: 'MoteCooperation.tsx', before: '待你授权 · ${request.title}', after: '${request.title}' },
  'show-brand-instead-of-name': { file: 'MoteConversationIdentity.tsx', before: 'const name = scope.topic.title', after: 'const name = target?.name ?? scope.topic.title' },
  'show-other-main-title': { file: 'MoteCooperation.tsx', before: 'const mainTitle = confirmedMain ? facts.tabs[confirmedMain.tabId]?.name : null', after: 'const mainTitle = mainMember ? title(mainMember) : null' },
  'open-main-instead-of-member': { file: 'MoteDiscussions.tsx', before: "space.select('threads', reference)", after: "space.select('discussion')" },
  'hide-profile-preferences': { file: 'MoteDetailsPanel.tsx', before: 'selected.length ? <dl className="mote-behavior-summary__choices"', after: 'false ? <dl className="mote-behavior-summary__choices"' },
  'subscribe-profile-to-all-sessions': { file: 'MoteDetailsPanel.tsx', before: 'const bindings = useAppStore(state => state.spaceZoneBindings)', after: 'useAppStore(state => state.sessions); const bindings = useAppStore(state => state.spaceZoneBindings)' },
  'hide-prepared-discussion': { file: 'MoteWorkface.tsx', before: 'sharedFrame.showOriginalWorkface()', after: 'void sharedFrame' },
  'miss-current-conversation': { file: 'MoteCooperation.tsx', before: 'const selected = current?.key === member.key', after: 'const selected = false' },
  'lose-settings-focus': { file: 'MoteDetailsPanel.tsx', before: 'settingsInvoker.current = button', after: 'settingsInvoker.current = null' },
  'continue-after-care': { file: 'MoteQuickMode.tsx', before: 'const firstConversation = !heartbeatFirst &&', after: 'const firstConversation = !careOnly &&' },
  'retry-conflicting-heartbeat-immediately': { file: 'mote-heartbeat-reading.ts', before: 'if (sourceChanged && !full)', after: 'if (sourceChanged)' },
  'skip-interval-focus': { file: 'MoteQuickMode.tsx', before: 'intervalInput.current?.focus({ preventScroll: true })', after: 'void intervalInput' },
  'wrong-file-on-retry': { file: 'MoteQuickMode.tsx', before: 'onClick={() => void openFile(fileIssue.file)}', after: 'onClick={() => void openFile(MOTE_QUICK_MODE_PATH)}' },
  'wrong-settings-file': { file: 'MoteSettingsSections.tsx', before: 'onClick={() => onOpen(path)}', after: 'onClick={() => onOpen(MOTE_QUICK_MODE_PATH)}' },
  'ignore-priority-edit': { file: 'MoteSettingsSections.tsx', before: 'moteExecutorPriority(props.defaults)', after: 'moteExecutorPriority({ executorId: "fixture" })' },
  'ignore-care-switch': { file: 'MoteQuickMode.tsx', before: 'enabled: event.target.checked', after: 'enabled: presence.enabled' },
  'profile-navigation': { file: 'MoteDetailsPanel.tsx', before: 'setProfileOpen(true)', after: "void onOpenPath(scope.rootPath + '/topic.md')" },
  'clear-newer-draft': { file: 'MoteProfileDialog.tsx', before: 'latest.current === submitted && !moved', after: '!moved' },
  'skip-first-continuation': { file: 'MoteQuickMode.tsx', before: 'if (firstConversation) continueToConversation?.()', after: 'void firstConversation' }
}
const selected = process.env.MOTE_INITIALIZATION_UI_MUTATION
if (selected && !mutations[selected]) throw new Error('Unknown UI mutation')
export default defineConfig({ ...owning, root, plugins: [{ name: 'mote-initialization-actual-source-mutation', enforce: 'pre',
  transform(source, id) {
    const file = id.split('?')[0]!, mutation = selected ? mutations[selected] : undefined
    if (!file.startsWith(root + '/apps/desktop/src/renderer/src/')) return
    let loaded = source
    if (mutation && file.endsWith('/' + mutation.file)) {
      if (source.split(mutation.before).length !== 2) throw new Error('Mutation needs one exact production anchor')
      loaded = source.replace(mutation.before, mutation.after)
    }
    if (process.env.MOTE_INITIALIZATION_UI_LOADED && Object.values(mutations).some(value => file.endsWith('/' + value.file))) {
      const hash = (value: string) => createHash('sha256').update(value).digest('hex')
      appendFileSync(process.env.MOTE_INITIALIZATION_UI_LOADED, JSON.stringify({ file, sourceSHA256: hash(source), loadedSHA256: hash(loaded), mutation: loaded === source ? null : selected }) + '\n')
    }
    return loaded === source ? null : { code: loaded, map: null }
  }
}], resolve: { ...owning.resolve, alias: [
  { find: /^@agentmux\/terminal-semantics\/headless$/, replacement: resolve(import.meta.dirname, '../../../packages/terminal-semantics/dist/headless.js') },
  { find: /^@agentmux\/identity\/runtime-source$/, replacement: resolve(import.meta.dirname, '../../../packages/identity/dist/runtime-source.js') },
  ...owning.resolve!.alias as import('vite').Alias[]
] }, test: { ...owning.test, include: [
  'apps/desktop/test/mote-initialization.test.tsx',
  'apps/desktop/test/mote-quick-mode.test.tsx',
  'apps/desktop/test/mote-profile-entry.test.tsx',
  'apps/desktop/test/mote-profile-home.test.tsx',
  'apps/desktop/test/mote-page-ownership.test.tsx',
  'apps/desktop/test/mote-space-home.test.tsx',
  'apps/desktop/test/mote-conversation-switcher.test.tsx'
], testTimeout: 15000 } })
