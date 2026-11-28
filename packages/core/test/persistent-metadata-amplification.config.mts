import base from './startup-policy-reevaluation.config.mts'

export default {
  ...base,
  plugins: [
    ...base.plugins,
    {
      name: 'startup-observation-cost-counterfactual',
      enforce: 'pre' as const,
      transform(code: string, id: string) {
        if (process.env.AGENTMUX_METADATA_AMPLIFICATION_MUTANT !== 'retain-inline' ||
            !id.endsWith('/src/agent-session-recovery/startup-observation-history.ts')) return
        const anchor = 'if (!operations) return session'
        if (!code.includes(anchor)) throw new Error('Missing startup observation archive mutation anchor')
        process.stdout.write('MUTATION_APPLIED=retain-inline\n')
        return code.replace(anchor, 'if (true) return session')
      }
    }
  ],
  test: {
    ...base.test,
    include: ['packages/core/test/persistent-metadata-amplification.test.ts', 'packages/core/test/startup-policy-reevaluation.test.ts']
  }
}
