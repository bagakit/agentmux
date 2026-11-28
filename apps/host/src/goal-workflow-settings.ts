import { GOAL_WORKFLOW_TEMPLATE_IDS, GOAL_WORKFLOW_TEMPLATES, resolveGoalWorkflowPreferences, type GoalsPreferences } from './goals-preferences.js'
import { readOriginalMoteConfiguration } from './mote-resources.js'

/** Each consumer checks only the fields that authorize its own action. */
async function readWorkflow(configurationPath: string) {
  const config = await readOriginalMoteConfiguration(configurationPath) as { goals?: GoalsPreferences } | null
  if (!config || typeof config !== 'object' || Array.isArray(config) ||
      (config.goals !== undefined && (!config.goals || typeof config.goals !== 'object' || Array.isArray(config.goals))))
    throw new Error('Cannot read Goals from the saved configuration.')
  const workflow = config.goals?.workflow
  if (workflow !== undefined && (!workflow || typeof workflow !== 'object' || Array.isArray(workflow)))
    throw new Error('The saved Goals workflow is unreadable.')
  return workflow
}

export async function readGoalWorkflowBudget(configurationPath: string) {
  const { maxConcurrent = 0, maxAttempts = 0 } = await readWorkflow(configurationPath) ?? {}
  if (![maxConcurrent, maxAttempts].every(value => Number.isSafeInteger(value) && value >= 0))
    throw new Error('The saved automatic dispatch limits are invalid.')
  return { maxConcurrent, maxAttempts }
}

export async function readGoalWorkflowTemplate(configurationPath: string) {
  const saved = await readWorkflow(configurationPath)
  if (saved?.template !== undefined && !GOAL_WORKFLOW_TEMPLATE_IDS.includes(saved.template))
    throw new Error('The saved Goal workflow template is invalid.')
  return resolveGoalWorkflowPreferences(saved)
}

export async function readGoalWorkflowPlan(configurationPath: string) {
  const config = await readGoalWorkflowTemplate(configurationPath)
  if (config.template === 'off') return null
  return { id: config.template, ...GOAL_WORKFLOW_TEMPLATES[config.template],
    instructions: config.template === 'execution-review'
      ? 'Define the delivery and its repeatable check on the same Ticket. Subsequent Tickets depend on its independent signed review. Keep rework on the same Ticket with a new attempt.'
      : 'Define one evidence Ticket per independent source or question, each with a source check and an expected versioned result. Add a synthesis Ticket that depends on those verified deliveries. Write an explicit synthesis check against the current criteria.',
    completion: 'Prepare the evidence for human acceptance once all relevant Tickets pass.' }
}
