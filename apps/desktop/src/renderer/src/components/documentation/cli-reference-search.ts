import type { AgentMuxCliHelpEntry as Entry } from '@agentmux/core/cli-help'

export const commandWords = (path: string) => path.replaceAll('.', ' ')

// Index the display fields once per catalog. Ranking never decides which options a command accepts.
export function indexCliReference(entries: readonly Entry[]) {
  const byPath = new Map(entries.map(entry => [entry.path, entry]))
  const modules = entries.filter(entry => !entry.path.includes('.')).sort((a, b) => a.path.localeCompare(b.path))
  const rows = entries.map(entry => {
    const name = commandWords(entry.path)
    const syntax = [entry.usage, ...(entry.options ?? [])].join(' ').toLowerCase()
    const text = [name, entry.module, entry.summary.toLowerCase(), syntax].join(' ')
    const options: string[] = syntax.match(/--[a-z0-9-]+/gu) ?? []
    return { entry, name, text, options }
  })

  function search(query: string) {
    const terms = commandWords(query.toLowerCase()).split(/\s+/u)
      .filter(term => term && !['amux', '--help', '-h', '--full'].includes(term))
    if (!terms.length) return modules
    const options = terms.filter(term => term.startsWith('--'))
    const phrase = terms.filter(term => !term.startsWith('--')).join(' ')
    const hits = []
    for (const row of rows) {
      if (!terms.every(term => row.text.includes(term))) continue
      const exact = options.every(option => row.options.includes(option))
      const rank = row.name === phrase ? 0 : row.name.startsWith(phrase + ' ') ? 1
        : row.name.startsWith(phrase) ? 2 : row.name.includes(phrase) ? 3 : 4
      hits.push({ entry: row.entry, exact, rank })
    }
    return hits.sort((a, b) => Number(b.exact) - Number(a.exact) || a.rank - b.rank).map(hit => hit.entry)
  }
  return { byPath, search }
}
