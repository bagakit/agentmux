import { execFileSync } from 'node:child_process'

export const git = (args, input) => execFileSync('git', args, { input, encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 })
export const nul = value => value.split('\0').filter(Boolean)

export function readIndex() {
  const skipped = new Map()
  const files = new Map(nul(git(['ls-files', '--stage', '-t', '-z'])).map(entry => {
    const tab = entry.indexOf('\t')
    const [tag, mode, hash, stage] = entry.slice(0, tab).split(' ')
    const path = entry.slice(tab + 1)
    if (stage !== '0') throw new Error('Resolve the Git conflict before validating ' + path)
    // Only regular skip-worktree entries may legitimately exist solely in this worktree's index.
    if (tag === 'S' && mode.startsWith('100')) skipped.set(path, hash)
    return [path, mode + ' ' + hash]
  }))
  return { files, skipped }
}
