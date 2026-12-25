import type { Task } from './SurveyDeriveWorkspace'

export const normalizeTaskText = (value: string) => value.normalize('NFKC').trim().replace(/\s+/gu, ' ').toLowerCase()
export const taskDisplayName = (task: Task) => task.title || task.record?.label || task.submission?.label || 'Continue draft'

function marker(task: Task) {
  const operation = task.record?.operationId ?? task.submission?.delivery?.operationId
  if (!operation) return (task.draft ? 'Draft ' : 'Local ') + task.id.replace(/^draft-/, '')
  return Array.from(operation.trim().normalize('NFKC')).slice(-4).join('')
}

function group(tasks: readonly Task[], by: (task: Task) => string) {
  const groups = new Map<string, Task[]>()
  for (const task of tasks) {
    const key = normalizeTaskText(by(task))
    const peers = groups.get(key)
    if (peers) peers.push(task)
    else groups.set(key, [task])
  }
  return groups.values()
}

// Compute on the entire Profile before filtering or pinning. The marker is a
// reading aid only. Even identical operation IDs can belong to different targets.
export function taskIdentities(tasks: readonly Task[]) {
  const labels = new Map<string, string>()
  for (const namesakes of group(tasks, taskDisplayName)) {
    if (namesakes.length === 1) continue
    for (const peers of group(namesakes, marker)) {
      if (peers.length > 1) peers.sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
      peers.forEach((task, index) => {
        labels.set(task.id, marker(task) + (peers.length > 1 ? ' · ' + (index + 1) : ''))
      })
    }
  }
  return labels
}

export function TaskIdentity({ label }: { label?: string | undefined }) {
  return label ? <span className="survey-task-identity" title="Search this short label to find the same task">{label}</span> : null
}
