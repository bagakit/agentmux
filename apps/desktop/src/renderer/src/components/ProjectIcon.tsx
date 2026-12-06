import { useEffect, useState, type CSSProperties } from 'react'
import { semanticIconComponent } from '@agentmux/client-ui/icons'
import { api } from '../lib/api'
import { useAppStore } from '../store'
import { presentError } from '@agentmux/client-ui/error-presentation'
import { projectMonogram } from '@agentmux/client-ui/project-monogram'
import { folderIconRecency } from '../lib/space-folder-icon-recency'
import { speakerColorHue } from '../lib/conversation-avatar-color'

const ThemeObjectBranchIcon = semanticIconComponent('object.branch')
const ThemeObjectFolderIcon = semanticIconComponent('object.folder')


type Appearance = { kind: 'repository' | 'directory'; icon: string | null }

type IconProps = {
  name: string; folderIdentityKey?: string | undefined; lastActivityAt?: number | null | undefined; visible?: boolean | undefined
  /** The same accepted real image can decorate the containing project, with no second probe. */
  backdrop?: boolean
}

export function ProjectIcon({ workspaceId, ...props }: IconProps & { workspaceId: string | null }) {
  // `null` means "not probed yet" — kept distinct from a probed `{icon: null}` (confirmed-absent).
  // The distinction has a visible consequence: on first paint we render the slot but NO glyph, so a
  // project that DOES have an icon never flashes a folder before its real icon arrives (principle 11:
  // unknown is not the same as known-absent, and must not be rendered as the absent state).
  const [loaded, setLoaded] = useState<{ workspaceId: string; appearance: Appearance } | null>(null)
  const appearance = loaded?.workspaceId === workspaceId ? loaded.appearance : null
  useEffect(() => {
    setLoaded(null)
    if (workspaceId === null) return
    let active = true
    void api.workspaces.appearance(workspaceId).then((value) => { if (active) setLoaded({ workspaceId, appearance: value }) }).catch(cause => {
      if (active) useAppStore.getState().reportError(new Error('This local project image could not be read. The original files and workface are retained; save a manual icon in Change icon, then Restore automatic to retry local image recognition. ' + presentError(cause)))
    })
    return () => { active = false }
  }, [workspaceId])
  const imageFailed = () => setLoaded(current => current?.workspaceId === workspaceId ? { ...current, appearance: { ...current.appearance, icon: null } } : current)
  return <ProjectIconView {...props} appearance={appearance} pending={appearance === null && workspaceId !== null} imageFailed={imageFailed} />
}

export function ProjectIconView({ name, folderIdentityKey, lastActivityAt, visible = true, backdrop = false, appearance, imageFailed, pending }: IconProps & {
  appearance: Appearance | null; imageFailed(): void; pending?: boolean
}) {
  const [, setNow] = useState(Date.now)
  // A directory without a configured image reader has a name, but no local
  // workspace to probe. Keep this distinct from an in-flight image read.
  const monogram = !pending && !appearance?.icon ? projectMonogram(name) : ''
  // Only the Space Folder caller provides its durable Host + Project root identity.
  const coloredMonogram = Boolean(monogram && folderIdentityKey && lastActivityAt !== undefined)
  useEffect(() => {
    if (!(appearance?.icon || coloredMonogram) || lastActivityAt === undefined || lastActivityAt === null || !visible) return
    let timer: ReturnType<typeof setTimeout> | undefined
    const schedule = () => {
      if (timer !== undefined) clearTimeout(timer)
      timer = undefined
      if (document.visibilityState !== 'visible') return
      const now = Date.now()
      const { nextBoundaryAt } = folderIconRecency(lastActivityAt, now)
      if (nextBoundaryAt !== null) timer = setTimeout(() => { setNow(Date.now()); schedule() }, nextBoundaryAt - now)
    }
    const updateVisibility = () => {
      if (document.visibilityState === 'visible') setNow(Date.now())
      schedule()
    }
    schedule()
    document.addEventListener('visibilitychange', updateVisibility)
    return () => {
      if (timer !== undefined) clearTimeout(timer)
      document.removeEventListener('visibilitychange', updateVisibility)
    }
  }, [appearance?.icon, coloredMonogram, lastActivityAt, visible])
  const recency = lastActivityAt === undefined ? undefined : folderIconRecency(lastActivityAt, Date.now())
  const activityLabel = recency?.tone === 'full' ? 'Agent activity within 1 hour'
    : recency?.tone === 'subdued' ? 'Agent activity 1–12 hours ago'
      : recency?.tone === 'quiet' ? 'Agent activity over 12 hours ago'
        : 'Agent activity time unknown'
  // 确认没有图标时画一枚确定性的字母牌，而不是让所有项目共用同一枚灰字形——Rail 上十个项目就是
  // 十枚一模一样的图标，这一列区分不了任何东西，只占宽度（同 host 那条「本机不占位」的规矩）。
  //
  // 只在**探测完成且确认无图标**时才画（`appearance` 非 null 且 `icon` 为 null）：未探测态继续什么都
  // 不画，否则有图标的项目会先闪一枚字母牌再换成真图标——那正是上面那条 class-3 约束要避免的事。
  // 名字给不出可显示的字素时（空名、纯空白）monogram 为空串，如实退回图形字形，不编一个假首字母。
  return <><span
    className="project-rail-row__icon"
    data-space-icon-source="automatic"
    title={appearance ? `${appearance.kind === 'repository' ? 'Git project' : 'Project folder'}${(appearance.icon || coloredMonogram) && recency ? ` · ${activityLabel}` : ''}` : undefined}
    data-folder-icon-recency={coloredMonogram ? recency?.tone : undefined}
    style={coloredMonogram ? { '--folder-icon-hue': speakerColorHue(folderIdentityKey!) } as CSSProperties : undefined}
    {...(monogram ? { 'data-monogram': '' } : {})}
  >
    {pending ? null
      : appearance?.icon ? <img src={appearance.icon} alt="Project icon" data-folder-icon-recency={recency?.tone} onError={imageFailed} />
      : monogram ? <span aria-hidden="true">{monogram}</span>
      : appearance?.kind === 'repository' ? <ThemeObjectBranchIcon size={15} /> : <ThemeObjectFolderIcon size={15} />}
  </span>{backdrop && appearance?.icon ? <img className="project-appearance-backdrop" data-project-watermark src={appearance.icon} alt="" aria-hidden="true" onError={imageFailed} /> : null}</>
}
