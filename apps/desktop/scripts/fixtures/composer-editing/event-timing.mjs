import assert from 'node:assert/strict'

export function keyTimings(traceEvents, samples) {
  const keys = traceEvents.filter(event => event.name === 'EventTiming' && event.ph === 'b' && event.args.data?.type === 'keydown')
    .map(event => event.args.data).sort((a, b) => a.timeStamp - b.timeStamp)
  const tolerance = 0.25
  const unused = new Set(keys.map((_, index) => index))
  for (const sample of samples) {
    let matchedIndex
    let matchedDistance = Infinity
    for (const index of unused) {
      const distance = Math.abs(keys[index].timeStamp - sample.timeStamp)
      if (distance < matchedDistance) {
        matchedIndex = index
        matchedDistance = distance
      }
    }
    const key = matchedIndex === undefined ? undefined : keys[matchedIndex]
    assert.ok(key && Math.abs(key.timeStamp - sample.timeStamp) < tolerance,
      `Missing keydown at ${sample.timeStamp}, nearest ${key?.timeStamp}, sample ${samples.indexOf(sample) + 1}/${samples.length}, captured ${keys.length}`)
    unused.delete(matchedIndex)
    assert.ok(Number.isFinite(key.duration) && key.duration > 0 && key.timeStamp + key.duration >= key.processingEnd - 0.01)
    sample.presentation = key.duration
  }
}

export function stats(samples) {
  const sorted = samples.filter(value => value != null).sort((a, b) => a - b)
  const percentile = q => sorted.length ? Number(sorted[Math.ceil(q * sorted.length) - 1].toFixed(3)) : null
  return { n: sorted.length, p50: percentile(.50), p95: percentile(.95) }
}
