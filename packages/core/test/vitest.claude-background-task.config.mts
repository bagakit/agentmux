import { resolve } from 'node:path'
import { defineConfig } from 'vitest/config'

const root = resolve(import.meta.dirname, '../../..')
const source = 'packages/providers/src/claude/background-task-history.ts'
const mutations = {
  'untrusted-origin': ["origin?.kind !== 'task-notification' || origin.producer !== 'session-task' || origin.subkind !== undefined ||", "origin?.kind !== 'task-notification' || origin.subkind !== undefined ||"],
  'ignore-native-tool': ["block.id === toolCallId && block.name === tool &&", "block.id === toolCallId &&"],
  'reopen-ended-task': ['earlierStopConfirmed || earlierNoticeCalls.has(launch.toolCallId) ||', 'false ||'],
  'skip-result-projection': ['if (!taskId) return', 'if (true) return']
}
const mutation = process.env.AGENTMUX_CLAUDE_BACKGROUND_MUTATION as keyof typeof mutations | undefined
if (mutation && !Object.hasOwn(mutations, mutation)) throw new Error('Unknown Claude background outcome mutation')

export default defineConfig({
  root,
  resolve: { alias: { '@agentmux/providers/claude/native-history': resolve(root, 'packages/providers/src/claude/native-history.ts') } },
  plugins: [{ name: 'claude-background-outcome-counterexamples', enforce: 'pre', transform(code, id) {
    if (!mutation || !id.endsWith('/' + source)) return
    const [before, after] = mutations[mutation]!
    if (code.split(before!).length !== 2) throw new Error('Expected to mutate one production branch')
    process.stderr.write(`CLAUDE_BACKGROUND_MUTANT_HIT ${mutation}\n`)
    return { code: code.replace(before!, after!), map: null }
  } }],
  test: {
    include: ['packages/core/test/claude-background-task-lifecycle.test.ts'],
    setupFiles: [resolve(root, 'vitest.setup.ts')], passWithNoTests: false, maxWorkers: 1,
    fileParallelism: false, testTimeout: 20_000
  }
})
