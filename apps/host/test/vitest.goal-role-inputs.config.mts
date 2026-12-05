import { relative, resolve } from 'node:path'
import { createHash } from 'node:crypto'
import { defineConfig } from 'vitest/config'
import host from './vitest.goal-cross-host.config.mts'
import desktop from '../../desktop/test/vitest.goal-finite-start.config.mts'

const root = resolve(import.meta.dirname, '../../..')
const mounted = process.cwd() === resolve(root, 'apps/desktop')
const owner = mounted ? desktop : host
const raw = process.env.AGENTMUX_TEST_ROLE_CHANGE
const change: { file: string; before: string; after: string; observed: string } | undefined = raw && JSON.parse(raw)

export default defineConfig({
  ...owner,
  plugins: [...owner.plugins ?? [], {
    name: 'goal-role-input-change', enforce: 'pre',
    transform(code, id) {
      if (!change || relative(root, id.split('?')[0]!) !== change.file) return
      if (code.split(change.before).length !== 2) throw new Error('Expected one Goal role mutation target in ' + change.file)
      const changed = code.replace(change.before, change.after)
      const digest = createHash('sha256').update(changed).digest('hex')
      return "import { writeFileSync as recordRoleMutation } from 'node:fs'; recordRoleMutation(" +
        JSON.stringify(change.observed) + ', ' + JSON.stringify(digest) + ');\n' + changed
    }
  }],
  test: { ...owner.test, testTimeout: 120_000, hookTimeout: 90_000, include: mounted ? ['test/goal-discussion-recipient.test.tsx'] : [
    'packages/core/test/goal-role-guidance.test.ts',
    'apps/host/test/goal-role-input.test.ts',
    'apps/host/test/goal-workflow-budget.test.ts',
    'apps/host/test/goal-first-discussion.test.ts',
    'apps/desktop/test/goal-plan-continuation-product.test.ts'
  ], passWithNoTests: false }
})
