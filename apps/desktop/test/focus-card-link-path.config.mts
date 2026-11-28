import { resolve } from 'node:path'
import { defineConfig } from 'vitest/config'

const root = resolve(import.meta.dirname, '../../..')
const owner = resolve(root, 'apps/desktop/src/renderer/src/lib/focus-card-link-path.ts')
const mutation = process.env.AGENTMUX_FOCUS_CREATION_ROUTING_MUTATION
if (mutation && !['scan-every-obstacle', 'ignore-occupied-lanes'].includes(mutation)) throw new Error('Unknown Focus routing mutation')

export default defineConfig({
  root,
  plugins: [{
    name: 'focus-creation-routing-mutation',
    enforce: 'pre',
    transform(code, id) {
      if (!mutation || id.split('?')[0] !== owner) return
      const [before, after] = mutation === 'ignore-occupied-lanes'
        ? ['channels?.overlap(points,', 'channels?.overlap([],']
        : ['this.index.query(indexedBox(bounds, false))', 'this.index.extent ? this.index.query(this.index.extent) : []']
      if (code.split(before).length !== 2) throw new Error('Expected one exact Focus routing mutation site')
      return { code: code.replace(before, after), map: null }
    }
  }],
  test: { include: ['apps/desktop/test/focus-card-link-path.test.ts'], passWithNoTests: false }
})
