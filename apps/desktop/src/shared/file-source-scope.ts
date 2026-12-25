export const fileSourceScopePrefix = 'file-source-workspace:'

export function sourceWorkspaceParts(workspaceId: string): string[] | undefined {
  if (!workspaceId.startsWith(fileSourceScopePrefix)) return undefined
  try {
    const parts: unknown = JSON.parse(workspaceId.slice(fileSourceScopePrefix.length))
    return Array.isArray(parts) && parts.length === 9 && parts.every(part => typeof part === 'string') ? parts : undefined
  } catch { return undefined }
}

/** Core topology keeps the original display resource. The renderer keys its file buffer separately. */
export function fileSourceDisplayWorkspaceId(workspaceId: string): string {
  return sourceWorkspaceParts(workspaceId)?.[0] ?? workspaceId
}
