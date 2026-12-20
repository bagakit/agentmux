import { resolve, sep } from 'node:path'
import type { Plugin } from 'postcss'

// Electron 43 supports if(media()) and revert-rule. Toggling a rule set in
// the shared sheet re-registers global properties. A conditional declaration
// instead invalidates only elements using it, in its original cascade slot.
export function viewportMedia(desktop: string): Plugin {
  const roots = ['src/renderer', '../../packages/client-ui/src', '../../packages/client-ui/dist']
    .map(directory => resolve(desktop, directory) + sep)
  return {
    postcssPlugin: 'desktop-viewport-media',
    AtRule: {
      media(rule, { list }) {
        const file = rule.source?.input.file
        if (!file || !roots.some(root => file.startsWith(root))) return
        if (!/\b(?:width|height)\b/u.test(rule.params) || !rule.nodes?.length) return
        const queries = list.comma(rule.params)
        // media() accepts a single condition, not a comma-separated media list.
        // Leave media types, nested rules and non-style at-rules intact.
        if (!queries.every(query => query.startsWith('('))) return
        if (!rule.nodes.every(node => node.type === 'comment' || (node.type === 'rule' &&
          node.nodes.every(child => child.type === 'decl' || child.type === 'comment')))) return
        const condition = queries.map(query => `media(${query})`).join(' or ')
        rule.walkDecls(decl => { decl.value = `if(${condition}: ${decl.value}; else: revert-rule)` })
        rule.replaceWith(...rule.nodes.slice())
      }
    }
  }
}
