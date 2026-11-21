function acpArgs(args: readonly string[]): string[] {
  return ['--profile', 'acp', ...args]
}

export const dshAcp = {
  protocolId: 'dsh-acp.v1',
  launch(args: readonly string[], env: Record<string, string>) {
    return { args: acpArgs(args), env }
  },
  selectsAcp: () => true
}

export const dshProvider = {
  catalog: {
    id: 'dsh', label: 'DeepSeek Harness', executable: 'dsh', expectedProcess: 'dsh',
    promptDelivery: 'post-launch-only',
    hookStrategy: { kind: 'none' },
    resumeStrategy: { kind: 'provider-native', locator: 'session-id' },
    acpStrategy: { kind: 'adapter' },
    capabilities: {
      terminal: true, timeline: 'unavailable', permission: 'none',
      providerResume: true, replyCorrelation: 'none'
    }
  },
  hook: { rules: [] },
  buildArgs: (_prompt: string, args: readonly string[]) => acpArgs(args),
  // The managed ACP owner supplies the original session ID to session/resume.
  buildResumeArgs: (_sessionId: string, _transcriptPath: string | undefined, _prompt: string | undefined, args: readonly string[]) => acpArgs(args)
} as const
