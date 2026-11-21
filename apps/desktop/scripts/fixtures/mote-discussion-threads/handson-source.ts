import type { MotePreferencesTarget } from '@agentmux/core/mote-preferences'
import type { MoteHandsonThread } from '@agentmux/core/mote-dialogue'
import { api } from '../../../src/renderer/src/lib/api'
import { handsonProjectChoices } from '../../../src/renderer/src/lib/mote-handson'
import { useAppStore } from '../../../src/renderer/src/store'

export function connectHandsonFixture(target: MotePreferencesTarget) {
  const project = handsonProjectChoices(useAppStore.getState()).find(choice => choice.value.displayWorkspaceId === 'private-project')?.value
  if (!project) throw Error('Expected the original Project and Group')
  const agent = { hostId: 'local', agentSessionId: 'project-worker' }
  let thread: MoteHandsonThread | undefined
  let rejected = false
  const address = { ...project, workspaceId: project.displayWorkspaceId, groupId: 'original-project-group', tabId: 'original-project-tab', regionId: 'original-worker-region' }
  api.moteDialogue.handson.list = async input => ({ threads: input.target.spaceId === target.spaceId && thread &&
    (!input.operationId || input.operationId === thread.operationId) ? [input.operationId && thread.state === 'unconfirmed'
      ? { ...thread, state: 'link-pending', issue: 'The original Agent and task are confirmed.' } : thread] : [], next: null })
  api.moteDialogue.handson.origins = async input => ({ threads: thread && input.agent.hostId === agent.hostId &&
    input.agent.agentSessionId === agent.agentSessionId ? [thread] : [], next: null })
  api.moteDialogue.handson.open = async input => {
    if (input.kind === 'continue' && thread && input.operationId === thread.operationId && input.target.spaceId === target.spaceId) {
      thread = { ...thread, state: 'ready', issue: null }
      return thread
    }
    if (input.kind !== 'create' || input.target.spaceId !== target.spaceId || input.project.groupId !== project.groupId || !input.executorId ||
      !input.prompt.includes('升级前后的发布回执')) throw Error('The original Handson request did not match the capture inputs')
    if (!rejected) {
      rejected = true
      return { ...input, sequence: 1, state: 'rejected', agent: null, address: null, issue: 'The selected location was not admitted.' }
    }
    thread = { sequence: 1, title: input.title, target: input.target, operationId: input.operationId, state: 'unconfirmed', project, agent,
      issue: '项目 Agent 已确认。原 Thread 的关联回执暂未确认，可以继续同一次操作。', address }
    return thread
  }
  useAppStore.setState({ refreshSpatialState: async () => {} })
  Object.assign(window, { moteHandsonCapture: { ready: true, original: () => thread ? { operationId: thread.operationId, spaceId: target.spaceId } : null } })
}
