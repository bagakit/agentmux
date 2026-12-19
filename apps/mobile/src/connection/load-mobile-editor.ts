type Editor = typeof import('../conversation/mobile-composer-editor')

let loaded: Editor | undefined, pending: Promise<Editor> | undefined

/** Update handoff needs synchronous access to the prepared editor inside the first locked render. */
export function preparedMobileEditor() { return loaded }

export function loadMobileEditor() {
  return pending ??= import('../conversation/mobile-composer-editor').then(module => {
    loaded = module
    return module
  }, error => {
    pending = undefined
    throw error
  })
}
