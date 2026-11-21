import type { ToolkitMetricsSnapshot } from '../../../../shared/toolkit'
import { PERFORMANCE_STATUS_METRICS, type PerformancePreferences } from '../../../../shared/toolkit-preferences'
import type { ToolkitStatusMetric } from '../toolkit/ToolkitStatusMetrics'
import { performanceBytes, performanceReadingTime } from './performance-format'

export function performanceStatusMetrics(preferences: PerformancePreferences, snapshot?: ToolkitMetricsSnapshot | null, previous = false): ToolkitStatusMetric[] {
  const observation = snapshot?.observation
  const source = observation?.diagnostics
  const host = source?.data?.host
  const memory = host?.memory.data
  const cpu = host?.cpu.data
  const storage = source?.data?.storage
  const network = host?.network.data?.interfaces.find(item => item.name === preferences.networkInterface)
  const memoryUsed = memory && memory.totalBytes > 0 && memory.freeBytes <= memory.totalBytes
    ? 100 * (memory.totalBytes - memory.freeBytes) / memory.totalBytes : null
  const networkIssue = preferences.networkInterface
    ? network?.unavailable ?? host?.network.unavailable ?? (!network ? 'Selected interface unavailable' : undefined)
    : 'Choose an interface in Toolkit Library'
  const rate = (value: number | null | undefined) => value == null ? null : `${performanceBytes(value)}/s`
  const readings = {
    cpu: { value: cpu?.percent == null ? null : `${Math.round(cpu.percent)}%`, at: host?.cpu.observedAt, issue: host?.cpu.unavailable ?? cpu?.unavailable },
    memory: { value: memoryUsed == null ? null : `${Math.round(memoryUsed)}%`, at: host?.memory.observedAt, issue: host?.memory.unavailable },
    disk: { value: storage ? performanceBytes(storage.availableBytes) : null, at: storage ? source?.lastSuccessAt : null, issue: source?.data?.storageUnavailable },
    download: { value: rate(network?.receiveBytesPerSecond), at: host?.network.observedAt, issue: networkIssue },
    upload: { value: rate(network?.sendBytesPerSecond), at: host?.network.observedAt, issue: networkIssue }
  }
  return PERFORMANCE_STATUS_METRICS.filter(({ id }) => preferences.statusMetrics?.[id]).map(metric => {
    const { value, at, issue } = readings[metric.id]
    const networkLabel = (metric.id === 'upload' || metric.id === 'download') && preferences.networkInterface
    const detail = [networkLabel || '', issue ?? (value == null ? source?.reason : null), at == null ? null : performanceReadingTime(at, snapshot?.observedAt)].filter(Boolean).join(' · ')
    return { ...metric, value, detail, stale: value != null && (previous || source?.state === 'stale' || snapshot?.state !== 'observing') }
  })
}
