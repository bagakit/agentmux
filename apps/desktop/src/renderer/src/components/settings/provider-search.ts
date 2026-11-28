import type { AgentCatalogEntry } from '@agentmux/core'

export function matchesProvider(entry: Pick<AgentCatalogEntry, 'id' | 'label' | 'executable'>, needle: string): boolean {
  return [entry.label, entry.id, entry.executable].some(value => value.toLowerCase().includes(needle))
}
