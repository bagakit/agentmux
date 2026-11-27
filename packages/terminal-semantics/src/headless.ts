import { createRequire } from 'node:module'
import type { Terminal as XtermTerminal } from '@xterm/headless'

export type HeadlessTerminal = XtermTerminal
export const Terminal: typeof XtermTerminal = createRequire(import.meta.url)('./xterm-headless.cjs').Terminal
