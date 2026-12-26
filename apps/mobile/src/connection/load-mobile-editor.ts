import { shareModuleLoad } from './module-download'

type Editor = typeof import('../conversation/mobile-composer-editor')

let loaded: Editor | undefined

/** Update handoff needs synchronous access to the prepared editor inside the first locked render. */
export function preparedMobileEditor() { return loaded }

export const loadMobileEditor = shareModuleLoad(async () => loaded = await import('../conversation/mobile-composer-editor'))
