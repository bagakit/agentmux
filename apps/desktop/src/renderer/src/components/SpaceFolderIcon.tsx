import { createContext, useCallback, useContext, useMemo, useState, type ReactNode } from 'react'
import { SemanticIcon } from '@agentmux/client-ui/icons'
import type { OriginalFolderIndexEntry, SpaceMountMethods } from '../../../shared/space-mount'
import { originalPathHost } from '../hooks/usePathDisplay'
import { useAppStore } from '../store'
import { isHomeDirectory } from '../lib/copy-path-display'
import { createSpaceFolderImages, type FolderImageSnapshot } from '../lib/space-folder-images'
import { folderSpaceIconTarget, isSpaceIconId, type SpaceIconOverrides } from '../lib/space-object-appearance'
import { clusterHostKey } from './settings/cluster-resource-observation'
import type { useSpaceMesh } from './MeshSpaceNavigation'
import { ProjectIconView } from './ProjectIcon'
import { SpaceObjectIcon } from './SpaceObjectIcon'

type Folder = { name: string; hostId: string; repoPath: string }
type Mesh = ReturnType<typeof useSpaceMesh>

function useImageDirectory({ devices, active, revision, stale, reading }: Mesh, filtering: boolean) {
  const [images] = useState(createSpaceFolderImages)
  const hosts = useAppStore(state => state.config?.hosts)
  const localHome = useAppStore(state => state.localHome)
  const styles = useAppStore(state => state.spacePathStyles)
  const routes = useMemo(() => {
    const routes = new Map<string, { key: string; runtimeId?: string | undefined; mesh?: boolean }>()
    for (const host of hosts ?? []) {
      if (host.kind === 'ssh') routes.set(host.id, { key: clusterHostKey(host), runtimeId: host.runtimeId })
    }
    if (!stale) for (const device of devices ?? []) for (const path of device.paths) {
      if (path.route && !path.unconfirmed) routes.set(path.id, { key: path.id, runtimeId: device.runtimeId, mesh: true })
    }
    return routes
  }, [hosts, devices, stale])
  return useMemo(() => ({ localHome, styles, routes, images, active: active && !filtering, reading, revision }),
    [localHome, styles, routes, images, active, filtering, reading, revision])
}

const Directory = createContext<ReturnType<typeof useImageDirectory> | null>(null)

export function SpaceFolderImages({ mesh, filtering, children }: { mesh: Mesh; filtering: boolean; children: ReactNode }) {
  return <Directory.Provider value={useImageDirectory(mesh, filtering)}>{children}</Directory.Provider>
}

/** A Source's local Host is relative to its own Runtime. The carrier is only
 * the route for this read, never the key for an unrelated device's home. */
export function useSpaceFolderIcon(folder: Folder | undefined, icons: SpaceIconOverrides, workspaceId: string | undefined,
  source: OriginalFolderIndexEntry | undefined, lastActivityAt: number | null | undefined, visible: boolean | undefined, builtIn = false) {
  const directory = useContext(Directory)
  const [read, setRead] = useState<FolderImageSnapshot & { key: string }>()
  const target = folder && folderSpaceIconTarget(folder)
  const manual = target ? icons[target.key] ?? null : null
  const carrier = source?.target.hostId ?? folder?.hostId
  const local = carrier === 'local' && folder?.hostId === 'local'
  const route = carrier ? directory?.routes.get(carrier) : undefined
  const reference = source?.target.reference
  const pathOwner = source && reference && carrier !== 'local' ? originalPathHost(reference.runtimeId, source.resource.hostId) : route?.key
  const style = pathOwner ? directory?.styles.get(pathOwner) : undefined
  const home = local ? directory?.localHome : style?.home
  const atHome = !!(folder && home && isHomeDirectory(folder.repoPath, home))
  const runtimeId = route?.runtimeId ?? style?.runtimeId
  const eligible = !manual && !atHome && folder && carrier && (!!source || !local)
  const request: SpaceMountMethods['folderAppearance']['input'] | undefined = !eligible ? undefined
    : source && reference && source.resource.hostId === 'local'
      ? { hostId: carrier, reference: { runtimeId: reference.runtimeId, spaceId: reference.spaceId },
        resourceHostId: source.resource.hostId, repoPath: folder.repoPath }
      : !source && workspaceId && runtimeId ? { hostId: carrier, workspaceId, repoPath: folder.repoPath, expectedRuntimeId: runtimeId } : undefined
  const key = request && JSON.stringify([route?.key ?? carrier, request])
  const { images, revision } = directory ?? {}
  const active = !!directory?.active && !!(route || local) && !(route?.mesh && directory.reading)
    && !(reference && route?.runtimeId && route.runtimeId !== reference.runtimeId)
  const observe = useCallback((node: HTMLSpanElement | null) => {
    if (node && active && images && key && request && revision !== undefined) {
      return images.observe(node, key, request, revision, snapshot => setRead({ key, ...snapshot }))
    }
  }, [images, active, key, revision])

  if (!target) return {}
  const { name } = target
  const homeDetail = atHome ? local ? 'Local home directory' : 'Remote home directory' : undefined
  if (!manual && builtIn) return { detail: 'Built-in AgentMux folder', icon: <BuiltInFolderIcon /> }
  if (manual || (!eligible && !atHome)) return {
    detail: homeDetail,
    icon: <SpaceObjectIcon kind="folder" name={name} manualIcon={manual}
      workspaceId={workspaceId ?? null} folderIdentityKey={target.key}
      lastActivityAt={manual ? undefined : lastActivityAt} visible={manual ? undefined : visible} />
  }
  if (atHome) return { detail: homeDetail, icon: <span className="project-rail-row__icon" title={homeDetail} data-space-icon-source="automatic">
    <SemanticIcon name={local ? 'object.home-directory-local' : 'object.home-directory-remote'} size={14} aria-hidden="true" />
  </span> }

  const current = read && read.key === key ? read : undefined
  const appearance = current ? current.appearance : key ? images?.peek(key) : undefined
  const detail = current?.issue ?? (!appearance && (!request || !route && !local) ? 'Project icon not confirmed' : undefined)
  const failed = () => {
    if (!appearance || !key) return
    images?.invalidate(key, appearance)
    setRead({ key, issue: 'Project icon could not be displayed. Refresh devices to retry.' })
  }
  return { detail, icon: <span ref={observe} style={{ display: 'inline-flex' }} title={detail}
    data-project-image={current?.issue ? 'unavailable' : !appearance ? 'unknown' : appearance.icon || appearance.glyph ? 'ready' : 'absent'}>
    {isSpaceIconId(appearance?.glyph)
      ? <SpaceObjectIcon kind="folder" name={name} manualIcon={appearance.glyph} />
      : <ProjectIconView name={name} appearance={appearance ?? null} folderIdentityKey={target.key}
          lastActivityAt={appearance ? lastActivityAt : undefined} visible={visible} imageFailed={failed}
          pending={!!key && active && !current?.issue && !appearance} />}
  </span> }
}

export function BuiltInFolderIcon() {
  return <span className="project-rail-row__icon" data-space-icon-source="automatic" aria-label="Built-in AgentMux folder">
    <SemanticIcon name="object.amux-folder" size={14} aria-hidden="true" />
  </span>
}
