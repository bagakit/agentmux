import type { FocusLaunchLocation } from './focus-launch-origin'
import type { LauncherDraft } from './launcher-state'

const locationPrefix = 'focus-project:'
const pendingPrefix = 'focus-pending:'
const recoveredPrefix = 'launcher-recovered:'

export function recoveredLauncherInputId(owner: string, ...field: string[]) {
  return recoveredPrefix + JSON.stringify([owner, ...field, crypto.randomUUID()])
}

export function pendingFocusInputId(spaceIds: readonly string[]) {
  return pendingPrefix + JSON.stringify([...spaceIds].sort())
}

function focusDraftKey({ hostId, workspaceId, path, zoneId, displayWorkspaceId, groupId }: FocusLaunchLocation, ...resource: string[]) {
  return locationPrefix + JSON.stringify([hostId, workspaceId, path, zoneId, displayWorkspaceId, groupId, ...resource])
}

// An address may outlive the Topic and its owner. Only the exact key can resume a launch.
export function focusLauncherId(target: FocusLaunchLocation) {
  if (target.topicId) return focusDraftKey(target, 'topic', target.topicId)
  const directory = target.directoryTopic
  return directory ? focusDraftKey(target, 'directory', directory.spaceId, directory.topicId) : focusDraftKey(target)
}

export function earlierTopicInputId(target: FocusLaunchLocation) {
  return target.topicId || target.directoryTopic ? focusDraftKey(target) : undefined
}

// A local reader can recover text even when the whole Project is gone.
// Never decode a historical address into an execution or navigation target.
function isFocusPrompt(key: string, draft: LauncherDraft | undefined): draft is LauncherDraft & { prompt: string } {
  return (key.startsWith(locationPrefix) || key.startsWith(pendingPrefix) || key.startsWith(recoveredPrefix)) && !!draft?.prompt
}

type Drafts = Record<string, LauncherDraft>
const counts = new WeakMap<Drafts, number>()

export function hasFocusPrompts(drafts: Drafts) {
  let count = counts.get(drafts)
  if (count === undefined) {
    count = 0
    for (const key in drafts) if (isFocusPrompt(key, drafts[key])) count++
    counts.set(drafts, count)
  }
  return count > 0
}

// The shortcut must not visit unrelated drafts on each keystroke.
export function editLauncherDraft(drafts: Drafts, key: string, draft: LauncherDraft) {
  const next = { ...drafts, [key]: draft }
  const count = counts.get(drafts)
  if (count !== undefined) counts.set(next, count + Number(isFocusPrompt(key, draft)) - Number(isFocusPrompt(key, drafts[key])))
  return next
}

export function focusPrompts(drafts: Drafts) {
  return Object.entries(drafts).flatMap(([key, draft]) =>
    isFocusPrompt(key, draft) ? [{ kind: 'project' as const, key, text: draft.prompt }] : [])
}
