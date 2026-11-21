import { ACP_INTERACTION_OPTION } from '../acp/launch-options.js'

export const kiroAcp = {
  protocolId: 'kiro-acp.v1',
  launch(args: readonly string[], env: Record<string, string>) {
    return { args: ['acp', ...args], env }
  },
  selectsAcp: (choices: Readonly<Record<string, string>> | undefined) => choices?.interaction === 'acp'
}

export const kiroProvider = {
  catalog: {
    id: 'kiro', label: 'Kiro CLI', executable: 'kiro-cli', expectedProcess: 'kiro-cli',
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
  buildArgs: (_prompt: string, args: readonly string[]) => ['chat', ...args],
  buildResumeArgs: (sessionId: string, _transcriptPath: string | undefined, _prompt: string | undefined, args: readonly string[]) => ['chat', '--resume-id', sessionId, ...args]
} as const
