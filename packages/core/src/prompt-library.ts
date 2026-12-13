import { AGENTMUX_RPC_MAX_MESSAGE_BYTES } from './rpc-frame-budget.js'

/** A link in an authored Prompt is an ID. A chat draft freezes the resolved text at selection. */
type Prompt = { id: string; label: string; keyword: string; body: string; providerId?: string }
export function promptReference(id: string): string {
  return '{{amux:prompt:' + encodeURIComponent(id) + '}}'
}

export function* promptReferences(body: string) {
  for (const match of body.matchAll(/\{\{amux:prompt:([^{}\s]+)\}\}/gu)) {
    let id: string
    try { id = decodeURIComponent(match[1]!) } catch { continue }
    yield { id, from: match.index, to: match.index + match[0].length }
  }
}

// A nested body alone cannot exceed the 64 MiB public RPC frame. Measure before
// materialization, even for a tiny graph that doubles the previous body at every step.
const encoder = new TextEncoder()

/** Process each edge once, leaves first. Repeated uses are distinct edges. Neither
 * a deep chain nor a cycle can overflow the stack. No expanded text is persisted. */
export function promptLibrary<T extends Prompt>(prompts: readonly T[]) {
  const byId = new Map(prompts.map(prompt => [prompt.id, prompt]))
  const problems = new Map<string, string>()
  const parents = new Map<string, string[]>()
  const pending = new Map<string, number>()
  const bytes = new Map<string, number>()
  const ready: string[] = []
  const resolved = new Map<string, T>()
  for (const prompt of prompts) {
    const { id, body } = prompt
    if (byId.get(id) !== prompt) {
      problems.set(id, 'Duplicate prompt ID. Restore the original prompt.')
      continue
    }
    let count = 0
    for (const ref of promptReferences(body)) {
      const child = byId.get(ref.id)
      if (!child) {
        problems.set(id, 'Missing prompt “' + ref.id + '”. Restore it or remove its reference.')
        continue
      }
      if (child.providerId && child.providerId !== prompt.providerId) {
        problems.set(id, '“' + child.label + '” is only available to ' + child.providerId + '. Match its scope or remove the reference.')
      }
      const uses = parents.get(child.id) ?? []
      uses.push(id)
      parents.set(child.id, uses)
      count++
    }
    if (count) pending.set(id, count)
    else ready.push(id)
  }
  for (const id of ready) {
    const prompt = byId.get(id)!
    if (!problems.has(id)) {
      const source = prompt.body
      let body = '', offset = 0, size = 0
      for (const ref of promptReferences(source)) {
        const child = resolved.get(ref.id)
        if (!child) {
          problems.set(id, 'Fix the reference in “' + byId.get(ref.id)!.label + '” first.')
          break
        }
        const literal = source.slice(offset, ref.from)
        size += encoder.encode(literal).length + bytes.get(ref.id)!
        offset = ref.to
        if (size > AGENTMUX_RPC_MAX_MESSAGE_BYTES) break
        body += literal + child.body
      }
      const tail = source.slice(offset)
      if (offset || parents.has(id)) size += encoder.encode(tail).length
      if (offset && size > AGENTMUX_RPC_MAX_MESSAGE_BYTES) {
        problems.set(id, `Expanded prompt exceeds ${AGENTMUX_RPC_MAX_MESSAGE_BYTES / 1024 / 1024} MiB. Remove repeated references or shorten the prompts.`)
      }
      if (!problems.has(id)) {
        bytes.set(id, size)
        resolved.set(id, offset ? { ...prompt, body: body + tail } : prompt)
      }
    }
    for (const parent of parents.get(id) ?? []) {
      const remaining = pending.get(parent)! - 1
      if (remaining) pending.set(parent, remaining)
      else { pending.delete(parent); ready.push(parent) }
    }
  }
  for (const id of pending.keys()) problems.set(id, 'Circular prompt reference. Remove a link in the cycle.')
  return { resolved, problems, parents }
}
