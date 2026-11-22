import assert from 'node:assert/strict'
import { isAbsolute, relative } from 'node:path'

/** A design section includes its subheadings and ends before its next peer or parent heading. */
export function launcherDesignSection(markdown, heading) {
  const depth = heading.match(/^#+ /)?.[0].trim().length
  assert.ok(depth, 'Launcher design binding requires an ATX heading')
  const lines = markdown.split('\n')
  let start = -1
  let fence
  for (const [index, line] of lines.entries()) {
    if (fence) {
      if (line.trim().startsWith(fence) && [...line.trim()].every(char => char === fence[0])) fence = undefined
      continue
    }
    const opening = /^ {0,3}(`{3,}|~{3,})/.exec(line)
    if (opening) {
      fence = opening[1]
      continue
    }
    if (start < 0) {
      if (line.trimEnd() === heading) start = index
    } else {
      const next = /^ {0,3}(#{1,6})(?:\s|$)/.exec(line)
      if (next && next[1].length <= depth) return lines.slice(start, index).join('\n').trimEnd()
    }
  }
  assert.ok(start >= 0, 'Missing Launcher design section ' + heading)
  return lines.slice(start).join('\n').trimEnd()
}

/** Hash the ordered source replacements that Vite receives independent of checkout location. */
export function launcherAliasBindings(aliases, repository) {
  return aliases.map(({ find, replacement }) => [
    find instanceof RegExp ? [find.source, find.flags] : find,
    isAbsolute(replacement) ? relative(repository, replacement) : replacement
  ])
}
