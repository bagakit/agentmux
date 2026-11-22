/** Move among currently available choices. Search inputs retain native editing keys. */
export function focusChoice(
  { key, target }: Pick<KeyboardEvent, 'key' | 'target'>,
  readChoices: () => readonly HTMLElement[],
  textInput: HTMLInputElement | null
) {
  const vertical = key === 'ArrowDown' || key === 'ArrowUp'
  if (!vertical && (target === textInput || (key !== 'Home' && key !== 'End'))) return false
  const choices = readChoices()
  if (!choices.length) return false
  const index = choices.indexOf(target as HTMLElement)
  const next = key === 'ArrowDown' ? (index + 1) % choices.length
    : key === 'ArrowUp' ? (index <= 0 ? choices.length : index) - 1
    : key === 'Home' && index !== -1 ? 0
    : key === 'End' && index !== -1 ? choices.length - 1 : -1
  if (next === -1) return false
  const choice = choices[next]!
  choice.focus({ preventScroll: true })
  choice.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  return true
}
