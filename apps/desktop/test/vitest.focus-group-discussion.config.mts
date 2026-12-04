import { defineConfig } from 'vitest/config'
import { appendFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { resolve, relative } from 'node:path'
import base from './vitest.focus-project-appearance.config.mts'
const root = resolve(import.meta.dirname, '../../..')
const mutations = {
  'switch-existing-agent': ['renderer/src/lib/mote-task-handoff.ts', 'session.control.agentSessionId !== reference.sessionId', 'false'],
  'native-answer': ['renderer/src/store.ts', 'if (options?.focusTask && !options.moteMain)', 'if (false)'],
  'scan-closed-picker': ['renderer/src/components/FocusTaskAgentField.tsx', 'open ? state.sessions : null', 'state.sessions'],
  'no-task': ['renderer/src/lib/focus-group-task.ts', "if (kind !== 'learn') return getAmuxProtocolTemplate('focus-task', kind)", "if (kind !== 'learn') return 'Read the original Focus selection.'"],
  'wrong-project': ['renderer/src/components/FocusGroupDiscussion.tsx', 'openFocusGroupAgentLauncher(project, prompt, current, focusTask, executorId)', 'openFocusGroupAgentLauncher(useAppStore.getState().config!.workspaces.find(p => p.id === useAppStore.getState().activeWorkspaceId)!, prompt, current, focusTask, executorId)'],
  'include-unselected': ['renderer/src/components/FocusGroupDiscussion.tsx', 'selection?.size ? lane.contextRefs.filter(reference => selection.has(focusContextIdentityKey(reference.hostId, reference.id))) : lane.contextRefs', 'lane.contextRefs'],
  'live-project': ['renderer/src/components/FocusGroupDiscussion.tsx', 'const { scopeKey, project: exactProject } = source', 'const { scopeKey } = source; const exactProject = lane.collection ? undefined : projects.find(project => project.id === lane.projectId && project.hostId === lane.hostId)'],
  'read-closed-directory': ['renderer/src/components/FocusGroupDiscussion.tsx', 'if (!active) source.active = false', 'if (!active) { source.active = false; contexts.flatMap(context => context.workspace ? [context.workspace] : []) }'],
  'fixed-project-select': ['renderer/src/components/FocusGroupDiscussion.tsx', 'className="focus-group-discussion__project">{exactProject ?', 'className="focus-group-discussion__project">{false ?'],
  'stale-launcher-reference': ['renderer/src/store.ts', 'if (clearFocusReference) delete notes[owner]', 'if (false) delete notes[owner]'],
  'latest-launcher-receipt': ['renderer/src/components/MoteTaskAction.tsx', 'open(capturedRecipient, original); return', 'open(capturedRecipient, Object.values(ownedResults ?? {}).at(-1)); return'],
  'hide-admitted-receipts': ['renderer/src/components/MoteTaskAction.tsx', 'Object.entries(ownedResults ?? {}).map', 'Object.entries(actions.length ? ownedResults ?? {} : {}).map'],
  'lose-refused-retry': ['renderer/src/components/MoteTaskAction.tsx', "{ state: 'not-queued', ...task, detail: preparation.detail }", "{ state: 'unconfirmed', ...task, detail: preparation.detail }"],
  'scan-unchanged-members': ['renderer/src/components/FocusGroupDiscussion.tsx', '[active, source, lane.contextRefs])', '[active, source, lane.contextRefs, hosts])']
} as const
const selected = process.env.AGENTMUX_FOCUS_GROUP_MUTANT as keyof typeof mutations | undefined
if (selected && !mutations[selected]) throw Error('Unknown Focus group source inverse')
const sha = (code: string) => createHash('sha256').update(code).digest('hex')
let applied = false
export default defineConfig({ ...base, cacheDir: '.tmp/focus-group-discussion-cache', plugins: [...base.plugins ?? [], {
  name: 'actual-focus-group-task-source', enforce: 'pre', transform(original, id) {
    const path = relative(root, id.split('?')[0]!), local = path.replace(/^apps\/desktop\/src\//, '')
    if (!path.startsWith('apps/desktop/src/')) return
    let code = original
    if (selected && local === mutations[selected][0]) {
      const [, before, after] = mutations[selected]
      if (code.split(before).length !== 2) throw Error('One exact actual group task source anchor required')
      code = code.replace(before, after); applied = true; process.stderr.write('MUTATION_APPLIED=' + selected + '\n')
    }
    if (process.env.AGENTMUX_FOCUS_GROUP_LOADED) appendFileSync(process.env.AGENTMUX_FOCUS_GROUP_LOADED,
      JSON.stringify({ path, original_sha256: sha(original), loaded_sha256: sha(code), mutant: code === original ? null : selected }) + '\n')
    return code === original ? undefined : { code, map: null }
  }, buildEnd() { if (selected && !applied) throw Error('The actual group source inverse was not consumed') }
}], test: { ...base.test, include: ['apps/desktop/test/focus-group-discussion.test.tsx'], maxWorkers: 1, fileParallelism: false, passWithNoTests: false } })
