import { resolve } from 'node:path'
import { defineConfig } from 'vitest/config'

const root = resolve(import.meta.dirname, '../../..')
const owner = resolve(root, 'apps/desktop/src/renderer/src/lib/focus-card-link-path.ts')
const mutation = process.env.AGENTMUX_FOCUS_CREATION_ROUTING_MUTATION
if (mutation && !['scan-every-obstacle', 'ignore-occupied-lanes', 'short-arrow-approach'].includes(mutation)) throw new Error('Unknown Focus routing mutation')

export default defineConfig({
  root,
  plugins: [{
    name: 'focus-creation-routing-mutation',
    enforce: 'pre',
    transform(code, id) {
      if (!mutation || id.split('?')[0] !== owner) return
      const replacements = {
        'ignore-occupied-lanes': ['channels?.overlap(points,', 'channels?.overlap([],'],
        'scan-every-obstacle': ['this.index.query(indexedBox(bounds, false))', 'this.index.extent ? this.index.query(this.index.extent) : []'],
        'short-arrow-approach': ['join: arrowed ? outward(port, FOCUS_RELATION_ARROW_LENGTH) : port.tip', 'join: arrowed ? outward(port, 1) : port.tip'],
      }
      const [before, after] = replacements[mutation as keyof typeof replacements]
      if (code.split(before).length !== 2) throw new Error('Expected one exact Focus routing mutation site')
      return { code: code.replace(before, after), map: null }
    }
  }],
  test: { include: ['apps/desktop/test/focus-card-link-path.test.ts'], passWithNoTests: false }
})
