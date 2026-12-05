import { focusReferenceReadCommand } from '@agentmux/core/focus-task-guidance'
import { parseFocusTaskReference, type AgentMuxFocusTaskReference } from '@agentmux/core/focus-control'

/** Original human task intent and its fixed platform-guidance selector, never a wire envelope. */
export type AgentTaskPacket = string | { prompt: string; focusTask: AgentMuxFocusTaskReference }
export type PreparedAgentTask = { prompt: string; focusTask?: AgentMuxFocusTaskReference }

/** Freeze references when the user prepares a task; retries never read current membership. */
export function prepareAgentTask(value: AgentTaskPacket): PreparedAgentTask {
  if (typeof value === 'string') return { prompt: value }
  return { prompt: value.prompt, focusTask: parseFocusTaskReference(value.focusTask) }
}

/** The material adapter owns the producer's wire and draft fields. They carry no delivery authority. */
export function taskMaterial(task: { focusTask?: AgentMuxFocusTaskReference | undefined }) {
  return task.focusTask ? { focusTask: task.focusTask } : undefined
}
export function taskPacket(task: PreparedAgentTask): AgentTaskPacket {
  return task.focusTask ? { prompt: task.prompt, focusTask: task.focusTask } : task.prompt
}
export function taskMaterialCommand(task: PreparedAgentTask) {
  return task.focusTask ? focusReferenceReadCommand(task.focusTask) : null
}
