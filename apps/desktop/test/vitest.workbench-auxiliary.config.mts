import { defineConfig } from 'vitest/config'
import base from './vitest.mote-context.config.mts'
import { relative, resolve } from 'node:path'
import { appendFileSync } from 'node:fs'
import { createHash } from 'node:crypto'

const root = resolve(import.meta.dirname, '../../..'), mutation = process.env.AGENTMUX_AUXILIARY_MUTATION
const floatingStartup = 'void initializeMoteFloatingPreferences().catch(() => { /* The floating owner retains the view and reports the read issue. */ })'
const mutations = {
  'disconnect-native': ['apps/desktop/src/renderer/src/lib/workbench-user-storage.ts', 'const receipt = await root.setItem(WORKBENCH_USER_STATE_KEY, encoded)', 'return'],
  'omit-action-ack': ['apps/desktop/src/renderer/src/lib/launcher-state.ts', "await desktopUserFragments.checkpoint('launcher')", 'await Promise.resolve()'],
  'omit-avatar-ack': ['apps/desktop/src/renderer/src/lib/mote-avatar-save-draft.ts', "await desktopUserFragments.checkpoint('moteAvatarSaveDrafts')", 'await Promise.resolve()'],
  'omit-patrol-ack': ['apps/desktop/src/renderer/src/lib/global-goal-patrol-state.ts', "await desktopUserFragments.checkpoint('globalGoalPatrolOperation')", 'await Promise.resolve()'],
  'wait-for-patrol': ['apps/desktop/src/renderer/src/store.ts', floatingStartup,
    "await import('./lib/desktop-user-state').then(owner => owner.desktopUserFragments.load('globalGoalPatrolOperation', () => {}))"],
  'wait-for-avatar': ['apps/desktop/src/renderer/src/store.ts', floatingStartup,
    "await import('./lib/desktop-user-state').then(owner => owner.desktopUserFragments.load('moteAvatarSaveDrafts', () => {}))"],
  'wait-for-avatar-handoff': ['apps/desktop/src/renderer/src/store.ts', 'const configRead = await api.config.get()\n      const persistedSessionIds',
    'const configRead = (await handoffSpaceIcons(await api.config.get())).config\n      const persistedSessionIds'],
  'publish-stale-avatar-handoff': ['apps/desktop/src/renderer/src/store.ts', 'if (!observing || get().config !== config) return\n        if (outcome.config',
    'if (!observing) return\n        if (outcome.config'],
  'wait-for-bookmarks': ['apps/desktop/src/renderer/src/store.ts', floatingStartup,
    'await agentBookmarks.retry()'],
  'wait-for-launcher': ['apps/desktop/src/renderer/src/store.ts', 'void initializeLauncherState().catch', 'await initializeLauncherState().catch'],
  'wait-for-mote-floating': ['apps/desktop/src/renderer/src/store.ts', floatingStartup, floatingStartup.replace('void ', 'await ')],
  'open-unread-mote': ['apps/desktop/src/renderer/src/lib/pmo-teams-topic-floating.ts', 'if (!moteFloatingPreferencesReady() && !options?.targetTopicId', 'if (false && !moteFloatingPreferencesReady() && !options?.targetTopicId'],
  'restore-obsolete-mote-open': ['apps/desktop/src/renderer/src/lib/pmo-teams-topic-floating.ts', "if (persist && savedOpen && (Object.hasOwn(next, 'open')", "if (false && persist && savedOpen && (Object.hasOwn(next, 'open')"],
  'replace-mote-view-on-restore': ['apps/desktop/src/renderer/src/lib/pmo-teams-topic-floating.ts', 'of unreadPreferences.splice(0))', 'of unreadPreferences.splice(0, 0))'],
  'focus-restored-mote-over-input': ['apps/desktop/src/renderer/src/lib/pmo-teams-topic-floating.ts', 'if (requestedFocus !== undefined && active !== requestedFocus) return', 'if (false) return'],
  'launch-with-unread-input': ['apps/desktop/src/renderer/src/components/NewTabSurface.tsx', 'busy: !launchInputReady || busyKind', 'busy: busyKind'],
  'wait-for-independent-executor': ['apps/desktop/src/renderer/src/components/NewTabSurface.tsx', 'const launchInputReady = originalInputReady || Boolean(', 'const launchInputReady = originalInputReady || false && Boolean('],
  'submit-to-unread-mote': ['apps/desktop/src/renderer/src/components/AgentTaskAction.tsx', "recipient.kind === 'new-agent' || inputReady", 'true'],
  'prewarm-with-unread-section': ['apps/desktop/src/renderer/src/components/NewTabSurface.tsx', 'const autoWarmTerminal = originalInputReady &&', 'const autoWarmTerminal ='],
  'replace-unread-bookmark': ['apps/desktop/src/renderer/src/lib/agent-bookmarks.ts', '(edit.remove ? undefined : byKey.get(key)) ?? edit.pin',
    'edit.pin ?? (edit.remove ? undefined : byKey.get(key))'],
  'replace-bookmark-source': ['apps/desktop/src/renderer/src/lib/agent-bookmarks.ts', 'edit.snapshot && edit.snapshot.sourceRuntimeId === base.sourceRuntimeId ? edit.snapshot.value : undefined',
    'edit.snapshot?.value'],
  'omit-note-read': ['apps/desktop/src/renderer/src/store.ts', 'try { await initializeLauncherState() }', 'try { await Promise.resolve() }'],
  'omit-schedule-read': ['apps/desktop/src/renderer/src/lib/schedule-controller.ts', 'try { await initializeLauncherState() }', 'try { await Promise.resolve() }'],
  'omit-progress-read': ['apps/desktop/src/renderer/src/components/ContinuousProgressControl.tsx', 'try { await initializeLauncherState() }', 'try { await Promise.resolve() }'],
  'unknown-is-absent': ['apps/desktop/src/renderer/src/lib/workbench-user-storage.ts', "if (!ready.has(name)) throw new Error('Original ' + name + ' data is not yet readable. Current input and original bytes are retained.')", "if (!ready.has(name)) return null as DesktopFragmentValues[N]"],
  'drop-fragments': ['apps/desktop/src/renderer/src/lib/workbench-user-storage.ts', "? { ...current, ...captured, ...(Object.hasOwn(current, 'desktopFragments') ? { desktopFragments: current.desktopFragments } : {}) }", '? captured'],
  'ignore-native-ack': ['apps/desktop/src/renderer/src/lib/workbench-user-storage.ts', "throw new Error('Native Desktop write acknowledgement did not confirm the submitted document. Current input and original bytes are retained.')",
    "return { path: 'unconfirmed', contentDigest: digest, sizeBytes: bytes.byteLength, confirmedAt: Date.now(), diskDurability: 'confirmed' }"]
} as const
if (mutation && !Object.hasOwn(mutations, mutation)) throw new Error('Unknown auxiliary source mutation')
export default defineConfig({ ...base, cacheDir: resolve(root, '.tmp/workbench-auxiliary-' + (mutation ?? 'candidate')),
  plugins: [...base.plugins ?? [], { name: 'native-auxiliary-consumers', enforce: 'pre', transform(source, id) {
    const file = relative(root, id.split('?')[0]!)
    let code = source
    if (file.startsWith('apps/desktop/src/renderer/') && !file.endsWith('/api.ts')) code = code.replaceAll('__AGENTMUX_WEB_PREVIEW__', 'false')
    if (mutation) {
      const [owner, before, after] = mutations[mutation as keyof typeof mutations]
      if (file === owner) {
        const count = code.split(before).length - 1
        if (count < 1) throw new Error('Missing actual auxiliary mutation anchor: ' + mutation)
        code = code.replaceAll(before, after)
        if (process.env.AGENTMUX_AUXILIARY_LOADED) {
          const sha = (value: string) => createHash('sha256').update(value).digest('hex')
          appendFileSync(process.env.AGENTMUX_AUXILIARY_LOADED, JSON.stringify({ file, mutation, count,
            originalSHA256: sha(source), loadedSHA256: sha(code) }) + '\n')
        }
      }
    }
    return code === source ? undefined : { code, map: null }
  } }], test: { ...base.test, include: ['apps/desktop/test/workbench-auxiliary.test.tsx'], passWithNoTests: false, testTimeout: 15000 } })
