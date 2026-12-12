/** Follow the nearest rendered row across groups. CSS owns the column count. */
export function choiceIndex(items: readonly HTMLElement[], current: number, forward: boolean, vertical: boolean) {
  if (current < 0) return forward ? 0 : items.length - 1
  const adjacent = (current + (forward ? 1 : -1) + items.length) % items.length
  if (!vertical) return adjacent
  const rects = items.map(item => item.getBoundingClientRect())
  const origin = rects[current]!
  if (!origin.height) return adjacent
  const column = origin.left + origin.width / 2
  let best = current, dy = Infinity, dx = Infinity
  for (const [index, rect] of rects.entries()) {
    const row = forward ? rect.top - origin.top : origin.top - rect.top
    if (row <= 1 || row > dy + 1) continue
    const distance = Math.abs(rect.left + rect.width / 2 - column)
    if (row < dy - 1 || distance < dx) {
      best = index
      dy = row
      dx = distance
    }
  }
  return best
}

/** Move among currently available choices. Search inputs retain native editing keys. */
export function focusChoice(
  { key, target }: Pick<KeyboardEvent, 'key' | 'target'>,
  readChoices: () => readonly HTMLElement[],
  textInput: HTMLInputElement | null,
  grid = false
) {
  const vertical = key === 'ArrowDown' || key === 'ArrowUp'
  const horizontal = grid && target !== textInput && (key === 'ArrowLeft' || key === 'ArrowRight')
  if (!vertical && !horizontal && (target === textInput || (key !== 'Home' && key !== 'End'))) return false
  const choices = readChoices()
  if (!choices.length) return false
  const index = choices.indexOf(target as HTMLElement)
  if (horizontal && index < 0) return false
  const next = vertical || horizontal ? choiceIndex(choices, index, key === 'ArrowDown' || key === 'ArrowRight', grid && vertical)
    : key === 'Home' && index !== -1 ? 0
    : key === 'End' && index !== -1 ? choices.length - 1 : -1
  if (next === -1) return false
  const choice = choices[next]!
  choice.focus({ preventScroll: true })
  choice.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  return true
}
