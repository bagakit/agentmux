import { fileURLToPath } from 'node:url'
import { ompAcp, readOmpAcpQuestion } from '@agentmux/providers/omp/provider'
import type { AcpActorPlan } from '@agentmux/providers/acp/acp-actor'
import { acpActor } from './acp-owner.js'

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    const plan = JSON.parse(process.argv[2]!) as AcpActorPlan
    process.exitCode = await acpActor.run({ ...plan, args: ompAcp.launch(plan.args, {}).args }, {
      clientCapabilities: { elicitation: { form: {} } },
      readQuestion: readOmpAcpQuestion
    })
  } catch { process.exitCode = 1 }
}
