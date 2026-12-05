import assert from 'node:assert/strict'

// Chromium emits one EventTiming begin record per trusted DOM event, including
// interactions shorter than the PerformanceObserver duration threshold.
export function keyTimings(traceEvents, samples) {
  const keys = traceEvents.filter(event => event.name === 'EventTiming' && event.ph === 'b' && event.args.data?.type === 'keydown')
    .map(event => event.args.data).sort((a, b) => a.timeStamp - b.timeStamp)
  const tolerance = 0.25 // event and time origin can each be coarsened by 100 µs
  let index = 0
  for (const sample of samples) {
    // DOMHighResTimeStamp exposed to the page is coarser than Chromium's trace.
    while (keys[index] && keys[index].timeStamp < sample.timeStamp - tolerance) index++
    while (keys[index + 1] && Math.abs(keys[index + 1].timeStamp - sample.timeStamp) < Math.abs(keys[index].timeStamp - sample.timeStamp)) index++
    const key = keys[index++]
    assert.ok(key && Math.abs(key.timeStamp - sample.timeStamp) < tolerance, `Missing keydown at ${sample.timeStamp}, nearest ${key?.timeStamp}, sample ${samples.indexOf(sample) + 1}/${samples.length}, captured ${keys.length}`)
    assert.ok(Number.isFinite(key.duration) && key.duration > 0 && key.timeStamp + key.duration >= key.processingEnd - 0.01,
      'Missing end of the browser event')
    sample.presentation = key.duration
  }
}

export function stats(samples) {
  const sorted = samples.filter(v => v != null).sort((a, b) => a - b)
  const percentile = q => sorted.length ? Number(sorted[Math.ceil(q * sorted.length) - 1].toFixed(3)) : null
  return { n: sorted.length, p50: percentile(.50), p95: percentile(.95) }
}
