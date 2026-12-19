import { defineConfig } from 'vitest/config'
import { appendFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { resolve, relative } from 'node:path'
import base from './vitest.focus-project-appearance.config.mts'
const root = resolve(import.meta.dirname, '../../..')
const mutations = {
  'wrong-reply-input': ['renderer/src/lib/focus-replies.ts', 'submissionId: input.operationId', "submissionId: 'unrelated'"],
  'forward-original-question': ['renderer/src/components/MaterialDerivePage.tsx', 'include ? question : undefined', 'question'],
  'swap-reply-citations': ['renderer/src/components/CitedText.tsx', 'summary.inputs[Number(part.slice(1, -1)) - 1]', 'summary.inputs[0]'],
  'omit-reply-material': ['renderer/src/lib/material-derive.ts', 'JSON.stringify({ question, replies })', 'JSON.stringify({ question })'],
  'skip-selection-range': ['renderer/src/components/FocusContextCards.tsx', 'extend && anchor.current &&', 'false && anchor.current &&'],
  'copy-display-id': ['renderer/src/lib/focus-selection.ts', 'formatSessionAddress(agent.sid)', 'formatSessionAddress(agent.contextId)'],
  'keep-checked': ['renderer/src/components/FocusSelectionTools.tsx', 'event.preventDefault()\n      clear()', 'event.preventDefault()'],
  'skip-second-query': ['renderer/src/lib/focus-selection.ts', 'if (queued) results.set(agent,', 'if (queued) break; if (queued) results.set(agent,'],
  'skip-review': ['renderer/src/components/AgentTaskAction.tsx', 'if (review) { review.open(action.id); return }', 'if (false) { review.open(action.id); return }'],
  'forget-shared-project': ['renderer/src/components/FocusGroupDiscussion.tsx', 'members.length === keys.size ? sharedTaskProject(projects, members)', 'false ? sharedTaskProject(projects, members)'],
  'lose-reviewed-instruction': ['renderer/src/components/AgentTaskAction.tsx', 'handoff(reviewed, button, editValue)', 'handoff(reviewed, button)'],
  'guess-first-project': ['renderer/src/lib/focus-group-task.ts', 'selected && selected !== project) return undefined', 'selected && selected !== project) return selected'],
  'duplicate-single-custom': ['renderer/src/components/FocusGroupDiscussion.tsx', 'sourceCount, packet, Boolean(single)', 'sourceCount, packet, false'],
  'drop-single-custom': ['renderer/src/components/FocusAgentDerive.tsx', 'onDerived={derive.onDerived} ', ''],
  'drop-group-custom': ['renderer/src/components/FocusGroupDiscussion.tsx', 'sourceCount, packet, Boolean(single)', 'sourceCount, packet, sourceCount === 1'],
  'choose-first-source': ['renderer/src/components/FocusGroupDiscussion.tsx', 'reference.selection.references.length === 1', 'reference.selection.references.length >= 1'],
  'forget-source-region': ['renderer/src/components/FocusAgentDerive.tsx', 'setReference(focusAgentMenuLocation(useAppStore.getState(), session).reference)', 'setReference(undefined)'],
  'reuse-source-run': ['renderer/src/components/FocusAgentDerive.tsx', '!sameAgentControl(current.control, context.control)', 'false'],
  'lose-source-review': ['renderer/src/components/FocusAgentDerive.tsx', 'active ? derive.review : null', 'active && container ? derive.review : null'],
  'keep-origin-open': ['renderer/src/components/FocusAgentDerive.tsx', 'invoked.current = true; origin.dismiss()', 'invoked.current = true'],
  'ignore-fork-source': ['renderer/src/components/FocusAgentDerive.tsx', '!currentForkSourceMatches(action, current)', 'false'],
  'switch-existing-agent': ['renderer/src/lib/session-presentation.ts', 'session.control.agentSessionId === target.sessionId', 'true'],
  'native-answer': ['renderer/src/store.ts', 'if (options?.taskDelivery)', 'if (false)'],
  'no-task': ['renderer/src/lib/agent-task-presets.ts', "if (kind !== 'learn') return getAmuxProtocolTemplate('focus-task', kind)", "if (kind !== 'learn') return 'Read the original Focus selection.'"],
  'wrong-project': ['renderer/src/components/FocusGroupDiscussion.tsx', 'openFocusGroupAgentLauncher(project, prompt, current, focusTask, executorId, allowedExecutorIds)', 'openFocusGroupAgentLauncher(useAppStore.getState().config!.workspaces.find(p => p.id === useAppStore.getState().activeWorkspaceId)!, prompt, current, focusTask, executorId, allowedExecutorIds)'],
  'include-unselected': ['renderer/src/components/FocusGroupDiscussion.tsx', 'selection?.size ? lane.contextRefs.filter(reference => selection.has(focusContextIdentityKey(reference.hostId, reference.id))) : lane.contextRefs', 'lane.contextRefs'],
  'live-project': ['renderer/src/components/FocusGroupDiscussion.tsx', 'const { scopeKey, project: exactProject } = source', 'const { scopeKey } = source; const exactProject = lane.collection ? undefined : projects.find(project => project.id === lane.projectId && project.hostId === lane.hostId)'],
  'read-closed-directory': ['renderer/src/components/FocusGroupDiscussion.tsx', 'if (!active) source.active = false', 'if (!active) { source.active = false; if ("contexts" in input) input.contexts.flatMap(context => context.workspace ? [context.workspace] : []) }'],
  'fixed-project-select': ['renderer/src/components/FocusGroupDiscussion.tsx', 'className="focus-group-discussion__project">{exactProject ?', 'className="focus-group-discussion__project">{false ?'],
  'stale-launcher-reference': ['renderer/src/store.ts', 'if (clearFocusReference) delete notes[owner]', 'if (false) delete notes[owner]'],
  'latest-launcher-receipt': ['renderer/src/components/AgentTaskAction.tsx', 'open(capturedRecipient, original); return', 'open(capturedRecipient, Object.values(ownedResults ?? {}).at(-1)); return'],
  'hide-admitted-receipts': ['renderer/src/components/AgentTaskAction.tsx', 'Object.entries(ownedResults ?? {}).map', 'Object.entries(!sourceChanged ? ownedResults ?? {} : {}).map'],
  'lose-refused-retry': ['renderer/src/components/AgentTaskAction.tsx', "{ state: 'not-queued', ...task, detail: preparation.detail }", "{ state: 'unconfirmed', ...task, detail: preparation.detail }"],
  'scan-unchanged-members': ['renderer/src/components/FocusGroupDiscussion.tsx', '[available, source, laneMembers])', '[available, source, laneMembers, hosts])']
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
