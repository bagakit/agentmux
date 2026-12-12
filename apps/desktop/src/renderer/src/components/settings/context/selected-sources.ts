// A batch is a collection of independent requests. Bound in-flight IPC without
// imposing a limit on the selection or changing the order shown to the user.
export async function forSelected<T>(entries: T[], run: (entry: T) => Promise<void>) {
  const queue = entries.values()
  await Promise.all(Array.from({ length: Math.min(4, entries.length) }, async () => {
    for (const entry of queue) await run(entry)
  }))
}
