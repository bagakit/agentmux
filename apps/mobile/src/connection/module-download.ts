// Vite adds stylesheet links synchronously and remembers the URL even on a
// failed download. Own only the links inserted by this import. Reuse their
// position, nonce and integrity, and await the CSS before retrying the module.
const observed = new WeakSet<HTMLLinkElement>()
function download<T>(load: () => Promise<T>, failed: Set<HTMLLinkElement>) {
  const head = typeof document !== 'undefined' && document.head
  const tail = head && head.lastElementChild
  const result = load()
  if (head) {
    for (let node = tail ? tail.nextElementSibling : head.firstElementChild; node; node = node.nextElementSibling) {
      const link = node
      if (link instanceof HTMLLinkElement && link.rel === 'stylesheet' && !observed.has(link) &&
        new URL(link.href).origin === location.origin) {
        observed.add(link)
        // Record the failure before the bundler rejects its preload promise.
        link.addEventListener('error', () => failed.add(link), { capture: true, once: true })
      }
    }
  }
  return result
}

function reloadStyle(link: HTMLLinkElement, failed: Set<HTMLLinkElement>) {
  return new Promise<void>(resolve => {
    const retry = link.cloneNode(false) as HTMLLinkElement
    failed.delete(link)
    retry.onload = () => resolve()
    retry.onerror = () => { failed.add(retry); resolve() }
    if (link.isConnected) link.replaceWith(retry)
    else document.head.append(retry)
  })
}

/** Share preload and render. A failure belongs to one attempt, never to all later visits. */
export function shareModuleLoad<T>(load: () => Promise<T>) {
  let pending: Promise<T> | undefined
  const failed = new Set<HTMLLinkElement>()
  async function attempt() {
    if (failed.size) {
      await Promise.all(Array.from(failed, link => reloadStyle(link, failed)))
      if (failed.size) throw Error('样式下载失败')
    }
    return download(load, failed)
  }
  return () => pending ??= attempt().catch(error => {
    pending = undefined
    throw error
  })
}
