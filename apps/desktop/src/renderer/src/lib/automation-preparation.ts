const preparing = new Map<string, () => void>()

export function claimAutomationPreparation(key: string): (() => void) | undefined {
  if (preparing.has(key)) return
  const release = () => {
    if (preparing.get(key) === release) preparing.delete(key)
  }
  preparing.set(key, release)
  return release
}
