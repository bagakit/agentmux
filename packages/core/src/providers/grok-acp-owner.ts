import { fileURLToPath } from 'node:url'
import { grokAcp, grokInterjection, readGrokAcpQuestion } from '@agentmux/providers/grok/provider'
import type { AcpActorPlan } from '@agentmux/providers/acp/acp-actor'
import { acpActor } from './acp-owner.js'

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    const plan = JSON.parse(process.argv[2]!) as AcpActorPlan
    process.exitCode = await acpActor.run({ ...plan, args: grokAcp.launch(plan.args, {}).args }, {
      readQuestion: readGrokAcpQuestion, steer: grokInterjection, observePostTurnActivity: true
    })
  } catch { process.exitCode = 1 }
}
