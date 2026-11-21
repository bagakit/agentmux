import { ACP_INTERACTION_OPTION } from '../acp/launch-options.js'
export { readOmpAcpQuestion } from './acp-questions.js'

export const ompAcp = {
  protocolId: 'omp-acp.v1',
  launch(args: readonly string[], env: Record<string, string>) {
    return { args: ['--mode', 'acp', ...args], env }
  },
  selectsAcp: (choices: Readonly<Record<string, string>> | undefined) => choices?.interaction === 'acp'
}

export const ompProvider = {
  catalog: {
    id: 'omp', label: 'Oh My Pi', executable: 'omp', expectedProcess: 'omp',
    promptDelivery: 'post-launch-only',
    hookStrategy: { kind: 'none' },
    resumeStrategy: { kind: 'provider-native', locator: 'session-id' },
    acpStrategy: { kind: 'adapter' },
    capabilities: {
      terminal: true, timeline: 'unavailable', permission: 'none',
      providerResume: true, replyCorrelation: 'none'
    }
  },
  launchOptions: [ACP_INTERACTION_OPTION],
  hook: { rules: [] },
  buildArgs: (_prompt: string, args: readonly string[]) => [...args],
  buildResumeArgs: (sessionId: string, transcriptPath: string | undefined, _prompt: string | undefined, args: readonly string[]) => ['--resume', transcriptPath ?? sessionId, ...args]
} as const
