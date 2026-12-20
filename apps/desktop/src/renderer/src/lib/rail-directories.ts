import { scratchTopicStorageRoots } from '@agentmux/host/mote-model'
import { railDirectoryKey, railParentPath, type RailDirectory } from '@agentmux/client-ui/project-rail-tree'
import type { AppConfig } from '../../../shared/contracts'
import { isSpaceObjectIdentityKey, type SpaceIconOverrides } from './space-object-appearance'

type Settings = NonNullable<AppConfig['appearance']['projectDirectories']>
export type DirectoryAddress = { hostId: string; repoPath: string }

/** Only ancestors of an observed project can be promoted. No filesystem discovery. */
export function directoryChoices({ hostId, repoPath }: DirectoryAddress) {
  const result: string[] = []
  let path = repoPath.replace(/[\\/]+$/, '')
  if (!path || /^[a-z]:$/i.test(path)) path = repoPath
  while (isSpaceObjectIdentityKey(railDirectoryKey(hostId, path))) {
    result.push(path)
    const parent = railParentPath(path)
    if (!parent || parent === path || /^\\\\[^\\]+$/.test(parent)) break
    path = parent
  }
  return result
}

export function directorySearchContext(context: string, address: DirectoryAddress, settings: Settings | undefined) {
  if (!settings) return context
  return [context, ...directoryChoices(address).map(path => settings[railDirectoryKey(address.hostId, path)]?.label)].join(' ')
}

export function railDirectoryPreferences(scratch: { hostId: string; path: string } | undefined, settings: Settings | undefined, icons: SpaceIconOverrides) {
  const hints = new Map<string, RailDirectory>()
  for (const [key, value] of Object.entries(settings ?? {})) {
    if (value.label || value.topLevel) hints.set(key, { ...(value.label ? { label: value.label } : {}), topLevel: !!value.topLevel })
  }
  for (const key of Object.keys(icons)) hints.set(key, { ...hints.get(key), keep: true })
  if (scratch) for (const path of Object.values(scratchTopicStorageRoots(scratch.path))) {
    const key = railDirectoryKey(scratch.hostId, path)
    hints.set(key, { ...hints.get(key), automatic: true })
  }
  return hints
}

export function editRailDirectory(before: AppConfig, key: string, label: string, topLevel: boolean) {
  const projectDirectories = { ...before.appearance.projectDirectories }
  const name = label.trim()
  if (name || topLevel) projectDirectories[key] = { ...(name ? { label: name } : {}), ...(topLevel ? { topLevel } : {}) }
  else delete projectDirectories[key]
  return { ...before, appearance: { ...before.appearance, projectDirectories } }
}
