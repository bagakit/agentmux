import { spawnSync } from 'node:child_process'

// Run serially to avoid overlapping builds and resource measurements.
const failures = []
for (const name of ['native', 'security', 'fuzz', 'reliability', 'shared', 'resources']) {
  const task = 'test:' + name
  const result = spawnSync('pnpm', [task], { stdio: 'inherit' })
  if (result.error) throw result.error
  if (result.signal || result.status === 130 || result.status === 143)
    throw new Error(`${task} interrupted by ${result.signal ?? result.status}`)
  if (result.status !== 0) failures.push(task)
}
if (failures.length) {
  console.error('Failed checks:', failures.join(', '))
  process.exitCode = 1
}
