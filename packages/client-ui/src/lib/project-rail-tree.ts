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

function parentPath(path: string): string {
  const root = path.replace(/[\\/]+$/, '')
  const cut = Math.max(root.lastIndexOf('/'), root.lastIndexOf('\\'))
  return cut > 0 ? root.slice(0, cut) : root
}

// Only a proper path prefix ending at a separator can be an ancestor.
// Equal directories are peers, even if their trailing separators differ.
function ancestorId(path: string, index: ReadonlyMap<string, string | null>): string | null {
  for (let i = path.length - 1; i >= 0; i--) {
    if (path[i] !== '/' && path[i] !== '\\') continue
    const id = index.get(path.slice(0, i))
    if (id !== undefined) return id
  }
  return null
}

/**
 * 把 Project 排成 rail 上的分组树。**只改呈现**——分组与缩进全部从 `path`/`hostId` 派生，
 * 不新增第二份注册表，用户在磁盘上移动目录这棵树就跟着变（交互合同《Project 与 Workspace》）。
 *
 * 三条规则，每条都有它自己的失败模式：
 * - **跨 host 绝不同组**：路径字符串一样不代表是同一个地方，混排会让用户点错机器。
 * - **认最深的祖先**：一个 Project 嵌在多个 Project 里时挂到最深的那个，否则中间层凭空消失。
 * - **单例不成组**：只领一个成员的分组头不携带信息，那个 Project 直接平铺在顶层。
 *
 * worktree 不参与：它已经是所属 Project 的一个 Workspace，按路径再变成子节点，同一个东西
 * 就有了两套嵌套。这里遍历的是 Project（每个 Project 一个 repoPath），worktree 天然不在其中。
 */
export function projectRailTree<T extends RailProject>(projects: readonly T[]): ProjectRailGroup<T>[] {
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
      const root = parentPath(path)
      if (!index.has(root)) index.set(root, null)
    } else if (index.get(path) == null) index.set(path, project.id)
    return { project, path, index }
  })
  const children = new Map<string | null, T[]>()
  for (const { project, path, index } of directories) {
    const parent = index ? ancestorId(path, index) : null
    const siblings = children.get(parent)
    if (siblings) siblings.push(project)
    else children.set(parent, [project])
  }

  function organize(parent: T | null, depth: number): ProjectRailGroup<T>[] {
    const parentId = parent?.id ?? null
    const groups = new Map<string | T, { path: string | null; hostId: string; nodes: ProjectRailNode<T>[] }>()
    for (const project of children.get(parentId) ?? []) {
      const path = project.groupByPath === false ? null : parentPath(project.repoPath)
      const key = path === null ? project : JSON.stringify([project.hostId, path])
      const node = { project, depth, parentId, children: organize(project, Math.min(depth + 1, PROJECT_RAIL_MAX_DEPTH)) }
      const existing = groups.get(key)
      if (existing) existing.nodes.push(node)
      else groups.set(key, { path, hostId: project.hostId, nodes: [node] })
    }
    return [...groups.values()].map(group => {
      const showGroup = group.nodes.length > 1 && group.path !== parent?.repoPath.replace(/[\\/]+$/, '')
      const groupPath = showGroup ? group.path : null
      return { hostId: group.hostId, nodes: group.nodes, groupPath, label: groupPath === null ? null : basename(groupPath) }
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
  return group.groupPath === null ? null : JSON.stringify([group.hostId, group.groupPath])
}

