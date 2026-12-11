import type { RunToolGroup, RunUsage, RunUsageTotals } from '@agentmux/core/control'
import type { ProcessRow } from './process-usage.js'

const MAX_ITEMS = 8
// Accumulate page-level changes, but only flag a full MiB of sustained growth.
const MIN_GROWTH_KIB = 1024
const executableNames = new Set([
  'node', 'nodejs', 'npm', 'pnpm', 'yarn', 'deno', 'bun', 'python', 'python3', 'uv', 'java',
  'esbuild', 'vite', 'rollup', 'webpack', 'tsc', 'rustc', 'cargo', 'go', 'gcc', 'clang', 'ninja',
  'make', 'cmake', 'git', 'sh', 'bash', 'zsh'
])
const months = 'Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec'.split(' ')
const days = 'Sun Mon Tue Wed Thu Fri Sat'.split(' ')

export type ProcessTool = { startedAt: number; name: string; launcher: number | null }

/** C locale, UTC. Keep only a public label and a sample-local integer for exact launcher title comparisons. */
export function readProcessTool(fields: string, titles: Map<string, number>): ProcessTool | undefined {
  const parts = /^(\w{3}) +(\w{3}) +(\d{1,2}) +([01]\d|2[0-3]):([0-5]\d):([0-5]\d) +(\d{4}) +(.+)$/u.exec(fields)
  if (!parts) return
  const [, weekday, month, day, hour, minute, second, year, comm] = parts
  const monthIndex = months.indexOf(month!)
  const startedAt = Date.UTC(Number(year), monthIndex, Number(day), Number(hour), Number(minute), Number(second))
  const date = new Date(startedAt)
  if (monthIndex < 0 || startedAt < 0 || date.getUTCDate() !== Number(day) || days[date.getUTCDay()] !== weekday) return
  const npm = /^npm exec (?:@[A-Za-z0-9][\w.-]{0,63}\/)?([A-Za-z0-9][\w.-]{0,63})(?:@[A-Za-z0-9][\w.+-]{0,127})?(?: |$)/u.exec(comm!)
  if (npm && !/\p{Cc}/u.test(comm!)) {
    // A package can expose several unrelated servers. Require the same complete comm,
    // including subcommand and arguments. The title table dies with parseProcessTable.
    const launcher = titles.get(comm!) ?? titles.size
    titles.set(comm!, launcher)
    // A substring retained for the next sample must not pin the original ps output.
    return { startedAt, name: [...npm[1]!].join(''), launcher }
  }
  // Node may rewrite comm to "node (worker)" or "node …". Only the first token is a label.
  if (comm!.startsWith('node ')) return { startedAt, name: 'node', launcher: null }
  const base = comm!.slice(comm!.lastIndexOf('/') + 1)
  const name = executableNames.has(base) && !/\s/u.test(comm!) ? base : 'other'
  return { startedAt, name, launcher: null }
}

type Trend = { processes: number; samples: number; initial: number; latest: number }
type Member = {
  runId: string; hostId: string; rootPid: number; rootStart: number; startedAt: number
  name: string; trend: Trend | null
}
type Group = { value: RunToolGroup; trend: Trend; previous: Trend | null; matches: number }
type DetachedTools = NonNullable<RunUsageTotals['detachedTools']>

function newGroup(name: string): Group {
  return {
    value: { name, instances: 0, processCount: 0, rssKib: 0, cpuPercent: 0, oldestAgeSeconds: 0, repeatParentPid: null, growth: null },
    trend: { processes: 0, samples: 1, initial: 0, latest: 0 }, previous: null, matches: 0
  }
}

function finalize({ value, trend, previous, matches }: Group): RunToolGroup {
  trend.processes = value.processCount
  trend.latest = trend.initial = value.rssKib
  // All members match in both directions, regardless of ps row order.
  if (previous && matches === previous.processes && matches === trend.processes && trend.latest > previous.latest) {
    trend.initial = previous.initial
    trend.samples = previous.samples + 1
    const rssKib = trend.latest - trend.initial
    if (trend.samples >= 3 && rssKib >= MIN_GROWTH_KIB) value.growth = { rssKib, samples: trend.samples }
  }
  return value
}

const byRss = (a: RunToolGroup, b: RunToolGroup) => b.rssKib - a.rssKib || a.name.localeCompare(b.name)
const flagged = (group: RunToolGroup) => Number(group.repeatParentPid !== null || group.growth !== null)

function selectGroups(all: RunToolGroup[]): RunUsage['tools'] {
  all.sort(byRss)
  if (all.length <= MAX_ITEMS) return { groups: all, omittedGroups: 0 }
  // Keep the largest consumer, then prefer signals to unflagged groups. Present in RSS order.
  const rest = all.slice(1).sort((a, b) => flagged(b) - flagged(a))
  return { groups: [all[0]!, ...rest.slice(0, MAX_ITEMS - 1)].sort(byRss), omittedGroups: all.length - MAX_ITEMS }
}

/**
 * One pass alongside rollUpSubtrees' existing claims. Only members survive to the next sample:
 * at most one small record per living PID in the bounded ps table, no chain of older samples.
 */
export class RunToolSample {
  private readonly next = new Map<number, Member>()
  members?: ReadonlyMap<number, Member>
  detachedTools?: DetachedTools

  constructor(private readonly at: number, private readonly previous?: ReadonlyMap<number, Member>) {}

  run(runId: string, hostId: string, root: ProcessRow) {
    const groups = new Map<string, Group>()
    const packages = new Map<number, string>()
    const launches = new Set<string>()
    const rootStart = root.tool?.startedAt
    let observed = !!root.tool
    return {
      add: (row: ProcessRow) => {
        const { pid, ppid, tool } = row
        observed ||= !!tool
        const inherited = packages.get(ppid)
        const name = inherited ?? tool?.name ?? 'other'
        const group = groups.get(name) ?? newGroup(name)
        groups.set(name, group)
        const value = group.value
        if (!inherited) value.instances++
        if (inherited || tool?.launcher != null) packages.set(pid, name)
        if (!inherited && tool?.launcher != null && ppid > 1) {
          const key = `${ppid}:${tool.launcher}`
          if (launches.has(key)) value.repeatParentPid = Math.min(value.repeatParentPid ?? ppid, ppid)
          launches.add(key)
        }
        value.processCount++
        value.rssKib += row.rssKib
        value.cpuPercent += row.cpuPercent
        if (!tool || tool.startedAt > this.at) {
          value.oldestAgeSeconds = null
          return
        }
        if (value.oldestAgeSeconds !== null) {
          value.oldestAgeSeconds = Math.max(value.oldestAgeSeconds, Math.floor((this.at - tool.startedAt) / 1000))
        }
        if (rootStart === undefined || tool.startedAt < rootStart || ppid <= 1) return
        const startedAt = tool.startedAt
        const old = this.previous?.get(pid)
        if (old?.trend && old.runId === runId && old.hostId === hostId && old.rootPid === root.pid &&
          old.rootStart === rootStart && old.startedAt === startedAt && old.name === name) {
          group.previous = old.trend
          group.matches++
        }
        this.next.set(pid, { runId, hostId, rootPid: root.pid, rootStart, startedAt, name, trend: group.trend })
      },
      result: () => observed ? selectGroups(Array.from(groups.values(), finalize)) : undefined
    }
  }

  finish(byPid: ReadonlyMap<number, ProcessRow>, claimed: ReadonlySet<number>): void {
    this.members = this.next
    if (!this.previous) return
    const items: DetachedTools['items'] = []
    for (const [pid, old] of this.previous) {
      const row = byPid.get(pid)
      if (claimed.has(pid) || row?.ppid !== 1 || row.tool?.startedAt !== old.startedAt) continue
      this.next.set(pid, { ...old, trend: null })
      items.push({ pid, runId: old.runId, hostId: old.hostId, name: old.name, rssKib: row.rssKib })
    }
    items.sort((a, b) => b.rssKib - a.rssKib || a.pid - b.pid)
    this.detachedTools = { items: items.slice(0, MAX_ITEMS), omitted: Math.max(0, items.length - MAX_ITEMS) }
  }
}
