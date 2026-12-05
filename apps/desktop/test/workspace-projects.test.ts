import { win32 as _hygiene_win32 } from "node:path"
import { fixturePath as _hygiene_fixturePath } from "../scripts/lib/fixture-values.mjs"
import { describe, expect, it } from 'vitest'
import { NOTES_WORKSPACE_ID } from '@agentmux/host/notes-library'
import { SCRATCH_WORKSPACE_ID, type WorkspaceRecord } from '../src/shared/contracts'
import {
  PROJECT_RAIL_MAX_DEPTH,
  defaultWorktreePath,
  projectGroupKey,
  projectRailNavigation,
  projectRailTree,
  type WorkspaceProject,
  projectWorkspaces,
  railGroupAddress,
  workspaceProjectId
} from '../src/renderer/src/lib/workspace-projects'

describe('workspace projects', () => {
  it('pins Scratch outside the repository project projection regardless of config order', () => {
    const scratch: WorkspaceRecord = {
      id: SCRATCH_WORKSPACE_ID,
      name: 'Scratch',
      hostId: 'local',
      path: _hygiene_fixturePath("data/scratch"),
      kind: 'folder'
    }
    const project: WorkspaceRecord = {
      id: 'project',
      name: 'AgentMux',
      hostId: 'local',
      path: _hygiene_fixturePath("repo/agentmux"),
      kind: 'folder'
    }

    const navigation = projectRailNavigation([project, scratch])

    expect(navigation.scratch).toBe(scratch)
    expect(navigation.projects).toHaveLength(1)
    expect(navigation.projects[0]?.workspaces).toEqual([project])
  })

  it('groups a project folder and its worktrees by host and repository path', () => {
    const workspaces: WorkspaceRecord[] = [
      { id: 'root', name: 'AgentMux', hostId: 'local', path: _hygiene_fixturePath("repo/agentmux"), kind: 'folder' },
      {
        id: 'feature',
        name: 'feature-a',
        hostId: 'local',
        path: _hygiene_fixturePath("repo/agentmux/.worktrees/feature-a"),
        kind: 'worktree',
        repoPath: _hygiene_fixturePath("repo/agentmux"),
        branch: 'feature/a'
      },
      {
        id: 'remote',
        name: 'feature-a',
        hostId: 'studio',
        path: _hygiene_fixturePath("repo/agentmux/.worktrees/feature-a"),
        kind: 'worktree',
        repoPath: _hygiene_fixturePath("repo/agentmux"),
        branch: 'feature/a'
      }
    ]

    const projects = projectWorkspaces(workspaces)

    expect(projects).toHaveLength(2)
    expect(projects[0]).toMatchObject({
      name: 'AgentMux',
      hostId: 'local',
      repoPath: _hygiene_fixturePath("repo/agentmux"),
      preferredWorkspaceId: 'root'
    })
    expect(projects[0]?.workspaces.map((workspace) => workspace.id)).toEqual(['root', 'feature'])
    expect(workspaceProjectId(workspaces[0]!)).toBe(workspaceProjectId(workspaces[1]!))
    expect(workspaceProjectId(workspaces[2]!)).not.toBe(workspaceProjectId(workspaces[0]!))
  })

  it('derives host-neutral worktree paths inside the project without leaking branch separators', () => {
    expect(defaultWorktreePath(_hygiene_fixturePath("repo/agentmux"), 'feature/new-tab')).toBe(
      _hygiene_fixturePath("repo/agentmux/.worktrees/feature-new-tab")
    )
    expect(defaultWorktreePath(_hygiene_win32.join("C:", _hygiene_win32.sep, "repo\\agentmux"), 'fix/ui')).toBe(
      _hygiene_win32.join("C:", _hygiene_win32.sep, "repo\\agentmux\\.worktrees\\fix-ui")
    )
  })

  it('nests the worktree inside the project rather than beside it as a sibling directory', () => {
    const path = defaultWorktreePath(_hygiene_fixturePath("repo/agentmux"), 'feature/a')
    // The separator before `.worktrees` is the whole fix: it keeps the worktree under the project
    // (covered by its .gitignore, its file tree, its moves) instead of at `fixtureRoot/repo/agentmux.worktrees/...`.
    expect(path).toBe(_hygiene_fixturePath("repo/agentmux/.worktrees/feature-a"))
    expect(path.startsWith(_hygiene_fixturePath("repo/agentmux/"))).toBe(true)
    expect(path).not.toBe(_hygiene_fixturePath("repo/agentmux.worktrees/feature-a"))
  })
})

describe('project rail tree', () => {
  function folder(name: string, path: string, hostId = 'local'): WorkspaceRecord {
    return { id: name, name, hostId, path, kind: 'folder' }
  }

  /** 把树压成一份可读的快照：每行 `<缩进><名字>`，分组头写成 `[label]`。 */
  function outline(records: WorkspaceRecord[]): string[] {
    const lines: string[] = []
    function visit(groups: ReturnType<typeof projectRailTree<WorkspaceProject>>, depth: number) {
      for (const group of groups) {
        if (group.label) lines.push(`${'  '.repeat(depth)}[${group.label}]`)
        for (const node of group.nodes) {
          lines.push(`${'  '.repeat(node.depth)}${node.project.name}`)
          visit(node.children, node.depth + 1)
        }
      }
    }
    visit(projectRailTree(projectWorkspaces(records)), 0)
    return lines
  }

  it('keeps an unregistered common parent visible under a registered home', () => {
    expect(outline([
      folder('home', _hygiene_fixturePath('home')),
      folder('open-lark', _hygiene_fixturePath('home/code/nwverse/open-lark')),
      folder('other', _hygiene_fixturePath('home/solo/other')),
      folder('persona', _hygiene_fixturePath('home/code/nwverse/persona'))
    ])).toEqual(['home', '  [nwverse]', '  open-lark', '  persona', '  other'])
  })

  it('groups siblings under their common parent directory but leaves a lone project flat', () => {
    // 用户：「假设两个 projects 在同一个目录下，就在界面中显示它们的分组」。
    // 单例不成组是这条的另一半：实测用户真实的 10 个 Project 派生出 6 个共同父目录，其中
    // 4 个只领一个成员——不设这条，一半的项目会各自顶着一个只领一人的标题，那是纯噪音。
    expect(outline([
      folder('agentmux', _hygiene_fixturePath("proj/bagakit/agentmux")),
      folder('avatars', _hygiene_fixturePath("proj/bagakit/avatars")),
      folder('besql', _hygiene_fixturePath("proj/solo/besql"))
    ])).toEqual(['[bagakit]', 'agentmux', 'avatars', 'besql'])
  })

  it('indents a project that truly lives inside another, attaching it to the deepest ancestor', () => {
    // 用户：「如果某个 project 是在另一个 project 目录结构的子结构里面……向前缩进，形成一个树结构」。
    // 挂到最深的祖先：把 leaf 挂到 outer 而不是 mid，中间那层就凭空消失了。
    expect(outline([
      folder('outer', _hygiene_fixturePath("w/outer")),
      folder('mid', _hygiene_fixturePath("w/outer/mid")),
      folder('leaf', _hygiene_fixturePath("w/outer/mid/leaf")),
      folder('sibling', _hygiene_fixturePath("w/sibling"))
    ])).toEqual(['[w]', 'outer', '  mid', '    leaf', 'sibling'])
  })

  it('treats a name-prefix neighbour as a sibling, not as a nested child', () => {
    // `…/agentmux-preview` 以 `…/agentmux` 开头但不在它**里面**。裸 startsWith 会把它错判成
    // 子节点——这类错判只在名字恰好是前缀时发生，抽查很难撞上，所以单独钉一条。
    expect(outline([
      folder('agentmux', _hygiene_fixturePath("proj/agentmux")),
      folder('agentmux-preview', _hygiene_fixturePath("proj/agentmux-preview"))
    ])).toEqual(['[proj]', 'agentmux', 'agentmux-preview'])
  })

  it('never groups the same path across hosts', () => {
    // 路径字符串一样不代表是同一个地方；跨 host 混排会让用户点错机器。两个单例组，不是一组两员。
    const groups = projectRailTree(projectWorkspaces([
      folder('local-a', _hygiene_fixturePath("proj/a"), 'local'),
      folder('remote-a', _hygiene_fixturePath("proj/a"), 'studio')
    ]))
    expect(groups.map((group) => group.hostId).sort()).toEqual(['local', 'studio'])
    expect(groups.every((group) => group.nodes.length === 1)).toBe(true)
    expect(groups.every((group) => group.label === null)).toBe(true)
  })

  it('keeps worktrees out of the tree even though they live inside the repository directory', () => {
    // `defaultWorktreePath` 把 worktree 放在 `<repo>/.worktrees/<branch>`，它天然是子目录。
    // 但它已经是所属 Project 的一个 Workspace——再按路径把它变成子节点，同一个东西就有了
    // 两套嵌套，用户无从判断该点哪个（交互合同：归属只有一种表达）。
    const repo = folder('agentmux', _hygiene_fixturePath("proj/agentmux"))
    const worktree: WorkspaceRecord = {
      id: 'wt',
      name: 'feature',
      hostId: 'local',
      path: defaultWorktreePath(_hygiene_fixturePath("proj/agentmux"), 'feature'),
      kind: 'worktree',
      repoPath: _hygiene_fixturePath("proj/agentmux"),
      branch: 'feature'
    }
    const groups = projectRailTree(projectWorkspaces([repo, worktree]))
    const nodes = groups.flatMap((group) => group.nodes)
    // 一个节点，深度 0——worktree 没有变成第二个节点，也没有把 repo 推成父节点。
    expect(nodes.map((node) => [node.project.name, node.depth])).toEqual([['agentmux', 0]])
    expect(nodes[0]?.project.workspaces.map((workspace) => workspace.id)).toEqual(['agentmux', 'wt'])
  })

  it('caps the indent so a deep directory cannot squeeze the title away', () => {
    const deep = outline([
      folder('l0', _hygiene_fixturePath("w/l0")),
      folder('l1', _hygiene_fixturePath("w/l0/l1")),
      folder('l2', _hygiene_fixturePath("w/l0/l1/l2")),
      folder('l3', _hygiene_fixturePath("w/l0/l1/l2/l3")),
      folder('l4', _hygiene_fixturePath("w/l0/l1/l2/l3/l4"))
    ])
    expect(PROJECT_RAIL_MAX_DEPTH).toBe(3)
    // 第 5 层与第 4 层同缩进：封顶之后不再继续吃标题宽度，但顺序仍然表达了归属。
    // 没有分组头：这一组虽有 5 个节点，但只有 l0 真的位于 `fixtureRoot/w`——其余四个是它的子孙，
    // 归属已由缩进表达。成组与否数的是**顶层**成员，不是节点总数。
    expect(deep).toEqual(['l0', '  l1', '    l2', '      l3', '      l4'])
  })
})

describe('折叠分组头显示的地址', () => {
  it('保留尾部几段——分辨力全在末尾', () => {
    // 同一台机器上所有路径的开头几段大概都一样（`homeFixture/<name>/…`），能区分身份的是尾部。
    // 这条断言能分辨"从尾部保留"与"从开头保留"：后者会给出 `homeFixture/…`。
    expect(railGroupAddress(_hygiene_fixturePath("Users/someone/work/tree/kit"))).toBe(("…" + _hygiene_fixturePath("work/tree/kit")))
  })

  it('短到装得下就原样给出——不给无谓的省略号', () => {
    // 边界两侧各钉一次。只钉"会缩短"的话，一个无条件加 `…/` 前缀的实现照样绿。
    expect(railGroupAddress(_hygiene_fixturePath("proj/kit"))).toBe(_hygiene_fixturePath("proj/kit"))
    expect(railGroupAddress(_hygiene_fixturePath("a/b/c"))).toBe(_hygiene_fixturePath("a/b/c"))
    expect(railGroupAddress(_hygiene_fixturePath("a/b/c/d"))).toBe('…/b/c/d')
  })

  it('段数可调，且调的是保留几段而不是砍几段', () => {
    expect(railGroupAddress(_hygiene_fixturePath("a/b/c/d/e"), 2)).toBe('…/d/e')
    expect(railGroupAddress(_hygiene_fixturePath("a/b/c/d/e"), 4)).toBe('…/b/c/d/e')
  })

  it('Windows 路径不会被改写成正斜杠', () => {
    // 重组时必须沿用原路径的分隔符，否则显示出来的地址在那台机器上根本不是一个合法路径。
    expect(railGroupAddress(_hygiene_win32.join("C:", _hygiene_win32.sep, "Users\\someone\\proj\\kit"))).toBe('…\\someone\\proj\\kit')
  })
})

describe('分组的折叠状态键', () => {
  it('跨 host 的同名父目录得到不同的键', () => {
    // 只用路径做键时，两台机器上同名的 `fixtureRoot/proj/kit` 会被当成同一个分组——折叠本机那个，远端
    // 那个跟着一起消失。这条断言能分辨"键里有 hostId"与"键里只有路径"。
    const local = projectGroupKey({ hostId: 'local', groupPath: _hygiene_fixturePath("proj/kit") })
    const remote = projectGroupKey({ hostId: 'remote', groupPath: _hygiene_fixturePath("proj/kit") })
    expect(local).not.toBe(remote)
    expect(local).not.toBeNull()
  })

  it('同一个 host 同一个目录得到同一个键——折叠状态因此认得回来', () => {
    expect(projectGroupKey({ hostId: 'local', groupPath: _hygiene_fixturePath("proj/kit") })).toBe(
      projectGroupKey({ hostId: 'local', groupPath: _hygiene_fixturePath("proj/kit") })
    )
  })

  it('单例分组没有键——它根本没有分组头可以折叠', () => {
    // `groupPath: null` 是 projectRailTree 表达"这一组不成组"的方式。给它一个键就等于允许
    // 用户折叠一个没有分组头的项目，然后再也找不到它。
    expect(projectGroupKey({ hostId: 'local', groupPath: null })).toBeNull()
  })
})


it('keeps the managed Notes resource available without presenting it as a Project in any project consumer', () => {
  const notes: WorkspaceRecord = {id:NOTES_WORKSPACE_ID,hostId:'local',name:'Recall',path:_hygiene_fixturePath("notes"),kind:'folder'}
  const project: WorkspaceRecord = {id:'project',hostId:'local',name:'Existing project',path:_hygiene_fixturePath("project"),kind:'folder'}
  const workspaces = [notes,project]
  expect(projectWorkspaces(workspaces).flatMap(project => project.workspaces)).toEqual([project])
  expect(projectRailNavigation(workspaces).projects.flatMap(project => project.workspaces)).toEqual([project])
  expect(workspaces[0]).toBe(notes)
})

describe('project tree ownership and work per directory', () => {
  it.each([32, 512])('reads each directory a bounded number of times for %i peers', count => {
    let reads = 0
    const root = _hygiene_fixturePath('owner')
    const projects = Array.from({ length: count }, (_, index) => ({
      id: String(index), hostId: 'studio',
      get repoPath() { reads++; return root + '/repo-' + index }
    }))
    const groups = projectRailTree([...projects, { id: 'root', hostId: 'studio', repoPath: root }])
    const parent = groups[0]!.nodes[0]!
    expect(parent.project.id).toBe('root')
    expect(parent.children.flatMap(group => group.nodes.map(node => node.project.id))).toEqual(projects.map(project => project.id))
    expect(reads).toBeLessThanOrEqual(6 * count)
  })

  it('keeps equivalent roots visible and assigns only strict descendants to the first exact parent on their Host', () => {
    const folder = (id: string, repoPath: string, hostId = 'owner') => ({ id, repoPath, hostId })
    const groups = projectRailTree([folder('child', '/code/app'), folder('a', '/code/'), folder('b', '/code/'),
      folder('other', '/code/app', 'other'), folder('root', '/'), folder('prefix', '/codec')])
    const nodes = groups.flatMap(group => group.nodes)
    expect(nodes.map(node => node.project.id)).toEqual(['other', 'root'])
    const inside = nodes[1]!.children.flatMap(group => group.nodes)
    expect(inside.map(node => node.project.id)).toEqual(['a', 'b', 'prefix'])
    expect(inside[0]!.children[0]!.nodes[0]!.project.id).toBe('child')
    expect(inside[1]!.children).toHaveLength(0)
  })
})
