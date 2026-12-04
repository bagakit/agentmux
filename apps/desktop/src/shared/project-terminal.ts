import type { SpaceMountRecord } from './space-mount.js'

/** An explicit Shell is scoped to the project, independent of Agent placement. */
export type ProjectTerminalIntent = SpaceMountRecord & {
  workspacePath: string
  operationId: string
  tabId: string
  regionId: string
}

export type ProjectTerminalMember = {
  hostId: string
  target: Omit<ProjectTerminalIntent, 'hostId' | 'operationId' | 'workspacePath'> & {
    kind: 'terminal'
    runId: string
  }
}
