/** Desktop-local selection. Never accepts a filesystem path, a new binding or an executable request. */
export type ProjectBackupSummary = { digest: string; savedAt: number; bytes: number }
export type ProjectBackupItem = {
  id: string
  kind: 'file' | 'draft' | 'launcher' | 'agent' | 'terminal' | 'view'
  title: string
  workspaceId: string
  workspacePath: string
  tabId?: string
  regionId?: string
  sessionId?: string
  path?: string
  content?: string
  revision?: string
}
export type ProjectBackupPreview = {
  digest: string
  source: { id: string; label: string; runtimeId: string }
  items: ProjectBackupItem[]
  tabCount: number
  projectCount: number
  queuedCount: number
}
export type ProjectBackupQuery = { hostId: string; runtimeId: string; digest?: string }
export type ProjectBackupResult = ProjectBackupSummary[] | ProjectBackupPreview
