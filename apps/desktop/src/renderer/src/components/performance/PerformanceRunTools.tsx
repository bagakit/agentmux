import { useMemo, useState } from 'react'
import { formatDuration } from '@agentmux/client-ui/conversation-time'
import { semanticIconComponent } from '@agentmux/client-ui/icons'
import type { RunToolGroup, RunUsage, RunUsageTotals } from '@agentmux/core/control'
import { performanceCPU as cpu, performanceMemory as memory } from './performance-format'

const ThemeNavigationDownIcon = semanticIconComponent('navigation.down')
const PREVIEW_LIMIT = 5

function ToolItem({ group, run }: { group: RunToolGroup; run?: RunUsage }) {
  const { repeatParentPid, growth, oldestAgeSeconds, instances, processCount } = group
  const signals = [
    repeatParentPid !== null && `Matching launch titles under PID ${repeatParentPid}`,
    growth && `RSS +${memory(growth.rssKib)} over ${growth.samples} samples`
  ].filter(Boolean).join(' · ')
  return <div className="performance-tool-item">
    <div className="performance-contributor__row"><strong>{group.name}</strong><span>{cpu(group.cpuPercent)}</span><span>{memory(group.rssKib)}</span></div>
    {run ? <div>{run.hostId} / {run.runId}</div> : null}
    <div>{instances} {instances === 1 ? 'instance' : 'instances'} · {processCount} {processCount === 1 ? 'process' : 'processes'} · Oldest {oldestAgeSeconds === null ? 'unknown' : formatDuration(oldestAgeSeconds * 1000)}</div>
    {signals ? <div className="performance-tool-signal">{signals}</div> : null}
  </div>
}

function ToolHeader({ current }: { current: boolean }) {
  return <div className="performance-table-head"><span>Tools · {current ? 'latest sample' : 'past reading'}</span><span>CPU · ps</span><span>RSS</span></div>
}

export function ToolReview({ active, runs, detached, current }: {
  active: boolean; runs: RunUsage[]; detached: RunUsageTotals['detachedTools']; current: boolean
}) {
  const [open, setOpen] = useState(false)
  const [all, setAll] = useState(false)
  // Include signals beyond the five ranked rows without resolving more Agent cards.
  const review = useMemo(() => {
    if (!active) return null
    const affected: { run: RunUsage; group: RunToolGroup }[] = []
    let count = 0, repeats = 0, growing = 0, omitted = 0
    for (const run of runs) {
      const tools = run.tools
      if (!tools) continue
      omitted += tools.omittedGroups
      for (const group of tools.groups) {
        if (group.repeatParentPid === null && !group.growth) continue
        if (group.repeatParentPid !== null) repeats++
        if (group.growth) growing++
        count++
        if (all || affected.length < PREVIEW_LIMIT) affected.push({ run, group })
      }
    }
    return { affected, count, repeats, growing, omitted }
  }, [active, runs, all])
  if (!review) return null
  const { affected, count, repeats, growing, omitted } = review
  const outside = detached ? detached.items.length + detached.omitted : 0
  const summary = [repeats && `Title matches ${repeats}`, growing && `RSS growth ${growing}`, outside && `Detached ${outside}`].filter(Boolean).join(' · ')
  return <>
    {summary ? <details className="performance-disclosure performance-tool-review" data-current={current}
      open={open} onToggle={event => {
        setOpen(event.currentTarget.open)
        if (!event.currentTarget.open) setAll(false)
      }}>
      <summary><strong>{current ? 'Review tools' : 'Past tool readings'}</strong><span>{summary}</span><ThemeNavigationDownIcon size={12} /></summary>
      {open ? <>
        <p className="performance-note">These samples cannot confirm who uses a tool or whether it leaks memory.</p>
        {count ? <ToolHeader current={current} /> : null}
        {affected.map(({ run, group }) => <ToolItem key={JSON.stringify([run.hostId, run.runId, group.name])} run={run} group={group} />)}
        {count > PREVIEW_LIMIT ? <button type="button" className="performance-show-all" onClick={() => setAll(!all)}>
          {all ? 'Show first five groups' : `View all ${count} groups`}<ThemeNavigationDownIcon size={12} />
        </button> : null}
        {outside ? <p className="performance-note">Detached from the original Run tree and excluded from Run totals</p> : null}
        {detached?.items.map(item => <div className="performance-tool-item" key={item.pid}>
          <strong>{item.name}</strong> · {item.hostId} / {item.runId}
          <div>PID {item.pid} · {memory(item.rssKib)} RSS</div>
        </div>)}
        {detached?.omitted ? <p className="performance-note">Detached processes omitted · {detached.omitted}</p> : null}
      </> : null}
    </details> : null}
    {omitted ? <p className="performance-note">{omitted} tool {omitted === 1 ? 'group' : 'groups'} omitted across Runs. Other signals may be missing.</p> : null}
  </>
}

export function RunTools({ tools, current }: { tools: RunUsage['tools']; current: boolean }) {
  if (!tools) return <p className="performance-note">Tool breakdown unavailable</p>
  if (!tools.groups.length && !tools.omittedGroups) return <p className="performance-note">No tool groups reported</p>
  return <section className="performance-run-tools" aria-label="Tool processes" data-current={current}>
    <ToolHeader current={current} />
    {tools.groups.map(group => <ToolItem key={group.name} group={group} />)}
    <p className="performance-note">Included in descendants. {tools.omittedGroups ?
      `${tools.omittedGroups} more ${tools.omittedGroups === 1 ? 'group' : 'groups'} omitted. Other signals may be missing.` : null}</p>
  </section>
}
