import { claudeOutput } from './claude/machine-output.js'
import { codexOutput } from './codex/machine-output.js'

import type { OutputProvider } from './output-source.js'
export type { OutputProvider, OutputSource } from './output-source.js'

export const outputProviders: readonly OutputProvider[] = [codexOutput, claudeOutput]
