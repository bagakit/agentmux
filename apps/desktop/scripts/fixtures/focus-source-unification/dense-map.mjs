// Provide original Session snapshots, retained history and folder paths. The
// product owns membership, node size, hierarchy, layout and all interactions.
export function prepareDenseMap({ sessions, workspaces, workspace, now }) {
  const sources = [], names = {}, missing = new Set()
  const projects = [
    ['platform', '平台工程'], ['platform/storage', '持久化'], ['platform/identity', '身份校验'],
    ['client', '客户端'], ['client/desktop', '桌面端'], ['client/mobile', '移动端'],
    ['analytics', '质量分析'], ['analytics/metrics', '指标监控'],
  ]
  const labels = ['发布回归', '校对访问权限', '检查数据迁移', '复查灰度指标', '补齐差异报告', '核对告警', '追踪构建任务', '确认历史回执']
  const template = sessions.find(session => session.id === 'reading')
  const { providerId, executorId } = template
  for (const [path, name] of projects) {
    const folder = { ...workspace, id: 'project-' + path.replace('/', '-'), path: workspace.path + '/' + path, name }
    workspaces.push(folder)
    const sid = index => folder.id + '-' + index
    // The first eight observations have live workfaces. The rest have only
    // confirmed creation history, with unknown or retired lifecycle.
    for (let i = 0; i < 30; i++) {
      const id = sid(i), observedAt = now - i * 60_000, retired = i >= 16
      if (i < labels.length) {
        const status = { state: i < 5 ? 'working' : 'done', source: 'native-hook', observedAt }
        sessions.push({ ...template, id, label: labels[i] + ' · ' + name, workspacePath: folder.path, status,
          semanticStatus: { ...status, stateEnteredAt: observedAt },
          control: { ...template.control, agentSessionId: id, run: { runId: 'original-run-' + id } } })
      } else names[id] = labels[i % labels.length] + ' · ' + name + ' ' + Math.floor(i / labels.length)
      const parent = i ? sid(Math.floor((i - 1) / 4)) : 'coverage'
      sources.push({ hostId: 'local', agentSessionId: id, state: retired ? 'retired' : 'active',
        ...(retired ? { retiredAt: now - i * 3_600_000 } : {}),
        history: { workspacePath: folder.path, providerId, executorId, createdAt: now - (72 - i) * 3_600_000,
          creation: { createOperationId: 'create-' + id, initialPrompt: 'not-requested',
            createdBy: { agentSessionId: parent, owner: { kind: 'local' }, run: { runId: 'original-run-' + parent } } } } })
    }
    // Simulate one missing execution binding per project in the initial
    // spatial observation. Other confirmed workfaces stay available.
    missing.add(sid(7))
  }
  // Count actual Worker output independently of xyflow viewport clipping.
  const layouts = [], centers = new Map()
  window.Worker = class extends Worker {
    constructor(...args) {
      super(...args)
      let job
      this.addEventListener('message', ({data}) => {
        if (data?.type === 'boxes') {
          const agents = data.boxes.filter(box => box.kind === 'agent')
          centers.clear()
          for (const box of agents) centers.set(JSON.parse(box.id)[1], { x: box.x + box.width / 2, y: box.y + box.height / 2 })
          const areas = data.boxes.filter(box => box.kind === 'area')
          const nested = areas.filter(box => areas.some(parent => parent.id !== box.id &&
            parent.x < box.x && parent.y < box.y && parent.x + parent.width > box.x + box.width &&
            parent.y + parent.height > box.y + box.height))
          job = { agents: agents.length, subjects: centers.size, nested: nested.length,
            areas: areas.length, creations: 0, complete: false }
          layouts.push(job)
        } else if (job && data?.type === 'paths') {
          job.creations += Object.keys(data.paths).filter(key => JSON.parse(key)[0] === 'creation').length
        } else if (job && data?.type === 'complete') job.complete = true
      })
    }
  }
  window.denseMapProof = {
    layouts, historyReads: 0, center: id => centers.get(JSON.stringify(['local', id])),
    inside: ({x, y, zoom}, width, height) => [...centers.values()].every(point => {
      const left = x + zoom * point.x, top = y + zoom * point.y
      return left >= 0 && left <= width && top >= 0 && top <= height
    }),
  }
  return { sources, names, spatialInput: state => ({ ...state, sessions: state.sessions.filter(item => !missing.has(item.id)) }) }
}
