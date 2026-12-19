import type { HostResourceSnapshot } from '@agentmux/core/control'
import type { ToolkitMetricsSnapshot } from '../../../../shared/toolkit'
import { PERFORMANCE_STATUS_METRICS, type PerformancePreferences } from '../../../../shared/toolkit-preferences'
import type { ToolkitStatusMetric } from '../toolkit/ToolkitStatusMetrics'
import { performanceBytes, performanceMemory, performanceReadingTime } from './performance-format'

export function hostMemoryUsedPercent(memory: HostResourceSnapshot['memory']['data'] | undefined) {
  return memory && memory.totalBytes > 0 && memory.freeBytes <= memory.totalBytes
    ? 100 * (memory.totalBytes - memory.freeBytes) / memory.totalBytes : null
}

export function performanceStatusMetrics(preferences: PerformancePreferences, snapshot?: ToolkitMetricsSnapshot | null, previous = false): ToolkitStatusMetric[] {
  const observation = snapshot?.observation
  const source = observation?.diagnostics
  const app = observation?.app.data
  const runs = observation?.runTotals
  const host = source?.data?.host
  const memoryUsed = hostMemoryUsedPercent(host?.memory.data)
  const cpu = host?.cpu.data
  const storage = source?.data?.storage
  const network = host?.network.data?.interfaces.find(item => item.name === preferences.networkInterface)
  const networkIssue = preferences.networkInterface
    ? network?.unavailable ?? host?.network.unavailable ?? (!network ? 'Selected interface unavailable' : undefined)
    : 'Choose an interface in Toolkit → Performance'
  const rate = (value: number | null | undefined) => value == null ? null : `${performanceBytes(value)}/s`
  const rss = (value: number | null | undefined) => value == null ? null : performanceMemory(value)
  const readings = {
    cpu: { value: cpu?.percent == null ? null : `${Math.round(cpu.percent)}%`, at: host?.cpu.observedAt, detail: host?.cpu.unavailable ?? cpu?.unavailable },
    memory: { value: memoryUsed == null ? null : `${Math.round(memoryUsed)}%`, at: host?.memory.observedAt, detail: host?.memory.unavailable },
    appMemory: { owner: observation?.app, value: rss(app?.rssKib), at: observation?.app.lastSuccessAt,
      detail: app?.processCount == null ? null : `${app.processCount} app processes` },
    runMemory: { owner: observation?.process, value: rss(runs?.rssKib), at: observation?.process.lastSuccessAt,
      detail: runs && `${runs.coverage.observedRoots} / ${runs.coverage.trackedRuns} roots observed · Includes child processes` },
    disk: { value: storage ? performanceBytes(storage.availableBytes) : null, at: storage ? source?.lastSuccessAt : null, detail: source?.data?.storageUnavailable },
    download: { value: rate(network?.receiveBytesPerSecond), at: host?.network.observedAt, detail: networkIssue },
    upload: { value: rate(network?.sendBytesPerSecond), at: host?.network.observedAt, detail: networkIssue }
  }
  return PERFORMANCE_STATUS_METRICS.filter(({ id }) => preferences.statusMetrics?.[id]).map(metric => {
    const reading = readings[metric.id]
    const owner = 'owner' in reading ? reading.owner : source
    const { value, at } = reading
    const networkLabel = (metric.id === 'upload' || metric.id === 'download') && preferences.networkInterface
    const detail = [networkLabel || '', reading.detail ?? (value == null ? owner?.reason : null), at == null ? null : performanceReadingTime(at, snapshot?.observedAt)].filter(Boolean).join(' · ')
    return { ...metric, value, detail, stale: value != null && (previous || owner?.state === 'stale' || snapshot?.state !== 'observing') }
  })
}
