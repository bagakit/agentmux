import { realpath } from 'node:fs/promises'
import { createCodexDurableQueueInput } from '@agentmux/providers/codex/native-queue'
import type { AgentProvider } from '../agent-provider.js'
import { AgentMuxError } from '../errors.js'
import { nativeProcessBirth, nativeProcessExecutable, nativeProcessFiles } from '../agent-native-process.js'
import { nativeInputSourceId } from '../native-input-correlation.js'
import { resolveHostExecutable } from '../executable-probe.js'
import { isNativeExecutableObservationGap, nativeInputObservationUnavailable } from '../prompt-preparation.js'
import { locateAppServerNativeSession } from './app-server.js'

export const prepareCodexDurableQueueInput: NonNullable<AgentProvider['prepareNativeInput']> =
  createCodexDurableQueueInput({
    AgentMuxError, nativeInputSourceId, locateAppServerNativeSession,
    queueSourceUnconfirmed: (message, code) => nativeInputObservationUnavailable(message, code, 'queue-source'),
    nativeProcessBirth: (processId, signal) => nativeProcessBirth(processId, signal),
    async nativeProcessExecutable(processId, signal) {
      try { return await nativeProcessExecutable(processId, signal) }
      catch (error) {
        if (isNativeExecutableObservationGap(error)) return { unavailable: error }
        throw error
      }
    },
    async queueClientPath(command) {
      return await realpath(await resolveHostExecutable(command, { env: process.env }))
    },
    nativeProcessFiles: (processId, signal, scope) => nativeProcessFiles(processId, signal, scope)
  })
