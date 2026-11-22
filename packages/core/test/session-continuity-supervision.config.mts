import { createHash } from 'node:crypto'
import { appendFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import base from './hook-postcommit-observation.vitest.config.mts'

const attempt = fileURLToPath(new URL('../src/agent-session-recovery/continuity-attempt.ts', import.meta.url))
const supervisor = fileURLToPath(new URL('../src/agent-session-recovery/supervisor.ts', import.meta.url))
const mutation = process.env.CONTINUITY_REJECTED_START_MUTATION
const activityMutation = process.env.RECOVERY_ACTIVITY_DROP_START_FILE

export default { ...base,
  resolve: { alias: [{ find: '@agentmux/identity/runtime-source', replacement: fileURLToPath(new URL('../../identity/dist/runtime-source.js', import.meta.url)) }, ...base.resolve!.alias as any[]] },
  plugins: mutation ? [{ name: 'discard-native-start-refusal', enforce: 'pre' as const, transform(code: string, id: string) {
    if (id.split('?')[0] !== attempt) return
    const before = "if (notApplied) {\n      delete receipt.nextActionAt"
    if (code.split(before).length !== 2) throw new Error('Expected one native refusal decision in the loaded Core owner')
    const changed = code.replace(before, "if (false) {\n      delete receipt.nextActionAt")
    const sha256 = (source: string) => createHash('sha256').update(source).digest('hex')
    appendFileSync(mutation, JSON.stringify({ originalSHA256: sha256(code), loadedSHA256: sha256(changed) }) + '\n')
    return { code: changed, map: null }
  } }] : activityMutation ? [{ name: 'drop-start-observations', enforce: 'pre' as const, transform(code: string, id: string) {
    if (id.split('?')[0] !== supervisor) return
    const before = "event => this.deps.activity?.('start', event)"
    if (code.split(before).length !== 2) throw new Error('Expected exactly one Start queue observer in the loaded supervisor')
    const changed = code.replace(before, '() => {}')
    const sha256 = (source: string) => createHash('sha256').update(source).digest('hex')
    appendFileSync(activityMutation, JSON.stringify({ originalSHA256: sha256(code), loadedSHA256: sha256(changed) }) + '\n')
    return { code: changed, map: null }
  } }] : [],
  test: { ...base.test, include: ['packages/core/test/session-continuity-supervision.test.ts', 'packages/core/test/agent-start-failure-recovery.test.ts'], passWithNoTests: false, testTimeout: 20_000, hookTimeout: 20_000 } }
