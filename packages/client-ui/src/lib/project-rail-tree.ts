/** Shared client presentation only. Exact IDs and host/path facts stay with their original owners. */
export type RailProject = {
  id: string
  hostId: string
  repoPath: string
  /** A shared parent can be a navigation root without registering it as a project. */
  groupByPath?: boolean | 'siblings'
}
function basename(path: string): string { return path.split(/[\\/]/).filter(Boolean).at(-1) ?? path }

/** 一个 Project 在 rail 上的位置：属于哪一组、缩进几层。 */
export type ProjectRailNode<T extends RailProject = RailProject> = {
  project: T
  /** 视觉缩进层数，按 PROJECT_RAIL_MAX_DEPTH 封顶；不能据此判定实际父子关系。 */
  depth: number
  /** 同一算法确认的最深祖先；顶层为 null。 */
  parentId: string | null
  children: ProjectRailGroup<T>[]
}

export type ProjectRailGroup<T extends RailProject = RailProject> = {
  /** 共同父目录的绝对路径；单例组为 null（不渲染分组头）。 */
  groupPath: string | null
  /** 分组头显示的名字：父目录的最后一段。单例组为 null。 */
  label: string | null
  hostId: string
  nodes: ProjectRailNode<T>[]
}

export function projectRailNodes<T extends RailProject>(groups: readonly ProjectRailGroup<T>[]): ProjectRailNode<T>[] {
  const nodes: ProjectRailNode<T>[] = []
  function visit(branch: readonly ProjectRailGroup<T>[]) {
    for (const group of branch) for (const node of group.nodes) {
      nodes.push(node)
      visit(node.children)
    }
  }
  visit(groups)
  return nodes
}

export function filterProjectRail<T extends RailProject>(
  groups: readonly ProjectRailGroup<T>[],
  matches: (project: T, group: ProjectRailGroup<T>) => boolean
): ProjectRailGroup<T>[] {
  return groups.flatMap(group => {
    const nodes = group.nodes.flatMap(node => {
      const children = filterProjectRail(node.children, matches)
      return children.length || matches(node.project, group) ? [{ ...node, children }] : []
    })
    return nodes.length ? [{ ...group, nodes }] : []
  })
}

/** 缩进封顶。再深的目录也不继续吃标题宽度（密度合同《Project Rail Nesting Indent》）。 */
export const PROJECT_RAIL_MAX_DEPTH = 3

export function railParentPath(path: string): string {
  const root = path.replace(/[\\/]+$/, '')
  const cut = Math.max(root.lastIndexOf('/'), root.lastIndexOf('\\'))
  return cut > 0 ? root.slice(0, cut) : root
}

/** Optional presentation hints keyed by the same device/path as disclosure. */
export type RailDirectory = {
  label?: string
  topLevel?: boolean
  automatic?: boolean
  keep?: boolean
}

export function railDirectoryKey(hostId: string, path: string) {
  return JSON.stringify([hostId, path])
}

/**
 * 把 Project 排成 rail 上的分组树。**只改呈现**——分组与缩进全部从 `path`/`hostId` 派生，
 * 不新增第二份注册表，用户在磁盘上移动目录这棵树就跟着变（交互合同《Project 与 Workspace》）。
 *
 * 三条规则，每条都有它自己的失败模式：
 * - **跨 host 绝不同组**：路径字符串一样不代表是同一个地方，混排会让用户点错机器。
 * - **认最深的祖先**：一个 Project 嵌在多个 Project 里时挂到最深的那个，否则中间层凭空消失。
 * - **自动单例省略组头**：保留用户命名、设图标或固定的入口。
 *
 * worktree 不参与：它已经是所属 Project 的一个 Workspace，按路径再变成子节点，同一个东西
 * 就有了两套嵌套。这里遍历的是 Project（每个 Project 一个 repoPath），worktree 天然不在其中。
 */
export function projectRailTree<T extends RailProject>(projects: readonly T[], preferences?: ReadonlyMap<string, RailDirectory>): ProjectRailGroup<T>[] {
  const hosts = new Map<string, Map<string, string | null>>()
  const directories = projects.map(project => {
    if (project.groupByPath === false) return { project }
    let index = hosts.get(project.hostId)
    if (!index) {
      index = new Map()
      hosts.set(project.hostId, index)
    }
    const path = project.repoPath.replace(/[\\/]+$/, '')
    // A path lookup places children only. Never merge distinct project IDs.
    if (project.groupByPath === 'siblings') {
      // Stop the ancestor walk at this directory. A registered parent wins in either order.
      const root = railParentPath(path)
      if (!index.has(root)) index.set(root, null)
    } else if (index.get(path) == null) index.set(path, project.id)
    return { project, path, index }
  })
  const children = new Map<string | null, T[]>()
  const roots = new Map<T, string>()
  const priority = new Map<T, number>()
  for (const { project, path, index } of directories) {
    let parent: string | null = null
    if (index && path !== undefined) {
      // Prefer a registered ancestor over a synthetic group at the same path.
      // Stop only at the nearest chosen root, never at a partial directory name.
      const hint = (value: string) => preferences?.get(railDirectoryKey(project.hostId, value))
      const self = hint(path || project.repoPath)
      if (self?.topLevel || self?.automatic) {
        priority.set(project, self.topLevel ? 2 : 1)
      } else {
        for (let i = path.length - 1; i >= 0; i--) {
          if (path[i] !== '/' && path[i] !== '\\') continue
          const prefix = path.slice(0, i)
          const id = index.get(prefix)
          if (id != null) { parent = id; break }
          const entry = hint(prefix)
          if (entry?.topLevel || entry?.automatic) {
            roots.set(project, prefix)
            priority.set(project, entry.topLevel ? 2 : 1)
            break
          }
          if ((entry?.label || entry?.keep || id === null) && !roots.has(project)) roots.set(project, prefix)
          if (id === null) break
        }
      }
    }
    const siblings = children.get(parent)
    if (siblings) siblings.push(project)
    else children.set(parent, [project])
  }

  function organize(parent: T | null, depth: number): ProjectRailGroup<T>[] {
    const parentId = parent?.id ?? null
    const groups = new Map<string | T, { path: string | null; hostId: string; nodes: ProjectRailNode<T>[] }>()
    for (const project of children.get(parentId) ?? []) {
      const path = project.groupByPath === false || priority.has(project) && !roots.has(project)
        ? null : roots.get(project) ?? railParentPath(project.repoPath)
      const key = path === null ? project : railDirectoryKey(project.hostId, path)
      const node = { project, depth, parentId, children: organize(project, Math.min(depth + 1, PROJECT_RAIL_MAX_DEPTH)) }
      const existing = groups.get(key)
      if (existing) existing.nodes.push(node)
      else groups.set(key, { path, hostId: project.hostId, nodes: [node] })
    }
    const ordered = [...groups.values()]
    if (!parent && priority.size) {
      const rank = (group: typeof ordered[number]) => priority.get(group.nodes[0]!.project) ?? 0
      ordered.sort((a, b) => rank(b) - rank(a))
    }
    return ordered.map(group => {
      const entry = group.path === null ? undefined : preferences?.get(railDirectoryKey(group.hostId, group.path))
      const showGroup = (group.nodes.length > 1 || entry?.keep || entry?.label || entry?.topLevel) && group.path !== parent?.repoPath.replace(/[\\/]+$/, '')
      const groupPath = showGroup ? group.path : null
      return { hostId: group.hostId, nodes: group.nodes, groupPath, label: groupPath === null ? null : entry?.label || basename(groupPath) }
    })
  }
  return organize(null, 0)
}

/** Short suffix for clients that need to disambiguate equal group labels. */
export function railGroupAddress(path: string, segments = 3): string {
  const parts = path.split(/[\\/]/).filter(Boolean)
  if (parts.length <= segments) return path
  // 用原路径里的分隔符重组，Windows 路径不会被改写成正斜杠。
  const separator = path.includes('\\') && !path.includes('/') ? '\\' : '/'
  return `…${separator}${parts.slice(-segments).join(separator)}`
}

/** 分组的折叠状态键。跨 host 同名目录不是一个分组，所以 hostId 必须进 key。 */
export function projectGroupKey(group: Pick<ProjectRailGroup, 'hostId' | 'groupPath'>): string | null {
  return group.groupPath === null ? null : railDirectoryKey(group.hostId, group.groupPath)
}

