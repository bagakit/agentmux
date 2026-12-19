import { createHash } from 'node:crypto'
import { appendFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { relative, resolve } from 'node:path'
import { defineConfig } from 'vitest/config'
import base from '../vitest.config'

const { workspaceSourceExport } = createRequire(import.meta.url)('../../../packages/core/test/helpers/workspace-source-export.mjs')
const root = resolve(import.meta.dirname, '..')
const repository = resolve(root, '../..')
const mutation = process.env.MOBILE_GOAL_MUTATION
const proof = process.env.MOBILE_GOAL_LOADED
const mutations = {
  'accepted-hides-question': ['presentation.ts', 'const request = pendingGoalDecision(goal)', "const request = goalConclusion(goal).kind === 'accepted-open' ? undefined : pendingGoalDecision(goal)"],
  'history-as-question': ['MobileGoalsSurface.tsx', 'const request = pendingGoalDecision(goal)', 'const request = goal.decisionRequests?.at(-1)'],
  'missing-consequence': ['MobileGoalDecision.tsx', '{option.consequence}', '{option.label}'],
  'recommendation-as-answer': ['MobileGoalDecision.tsx', 'optionId: choice', 'optionId: request.recommendedId'],
  'forget-restored-choice': ['MobileGoalDecision.tsx', 'retained?.optionId ?? retrySave?.optionId ?? selected', 'selected'],
  'retry-stale-title': ['presentation.ts', "heading: retry ? '可重试提交'", "heading: retry ? '决定待核对'"],
  'retry-stale-list': ['MobileGoalsSurface.tsx', 'mobileGoalQuestion(goal, submissions, checkedAnswers[goal.id])', 'mobileGoalQuestion(goal, submissions)'],
  'retry-stale-region': ['MobileGoalDecision.tsx', 'aria-label={heading}', "aria-label={retry ? '决定待核对' : heading}"],
  'retry-no-description': ['MobileGoalDecision.tsx', "aria-describedby={group + '-action'}", ''],
  'drop-on-source-change': ['MobileGoalDecision.tsx', "denied ? 'confirmed' : 'unknown'", "denied || !dispatched ? 'confirmed' : 'unknown'"],
  'replace-retry-id': ['MobileGoalDecision.tsx', '{ goalId, operationId, ...goalOwnerParams(address)', '{ goalId, operationId: retained ? randomClientRequestId() : operationId, ...goalOwnerParams(address)'],
  'release-unsaved-answer': ['../recovery/device-workface.ts', "intent.kind === 'answer' || error instanceof DeviceWorkfaceRecordChangedError", 'error instanceof DeviceWorkfaceRecordChangedError'],
  'optimistic-answer-settlement': ['../recovery/device-workface.ts', "intent.kind !== 'answer')\n      .catch", 'true)\n      .catch'],
  'optimistic-answer-submit': ['../recovery/device-workface.ts', "intent.kind !== 'answer').catch", 'true).catch'],
  'rewrite-durable-answer': ['../recovery/device-workface.ts', "if (value.kind === 'answer') return null", "if (value.kind === 'answer') return record"],
  'unbound-delete': ['MobileGoalActions.tsx', '...goalOwnerParams(goal.address)', ''],
  'unbound-replacement': ['MobileGoalDecision.tsx', 'answers.some(intent => !address || !intent.namespace)', 'answers.some(intent => !address && !!intent.namespace)'],
  'accept-foreign-receipt': ['MobileGoalDecision.tsx', '!matchesGoalOwner(goal, address)', 'false'],
  'forget-cold-owner': ['MobileGoalsSurface.tsx', 'savedAnswerOwner(owner.snapshotGoalAnswers(before.scope, goalId))', 'undefined'],
  'downgrade-known-owner': ['MobileGoalDecision.tsx', '!missingOwner && connected', 'connected'],
  'retire-foreign-choice': ['MobileGoalDecision.tsx', '!answerBelongsToGoal(intent, goal, ownerInstanceId)', 'false'],
  'revive-directory-question': ['MobileGoalsSurface.tsx', 'newerGoal(details[row.id], row)', 'row'],
  'keep-withdrawn-intent': ['MobileGoalDecision.tsx', 'if (!resolution) continue', "if (!resolution || resolution.kind === 'withdraw') continue"],
  'reuse-other-device': ['../recovery/device-workface.ts', 'matchesAnswerDevice(this.value, item)', 'true'],
  'wrong-option-receipt': ['MobileGoalDecision.tsx', 'answer.optionId !== choice', 'false']
} as const
if (mutation && !Object.hasOwn(mutations, mutation)) throw new Error('Unknown mobile Goal decision mutation')
const variant = mutation && mutations[mutation as keyof typeof mutations]
const hash = (source: string) => createHash('sha256').update(source).digest('hex')

export default defineConfig({ ...base, root, server: { fs: { allow: [repository] } },
  plugins: [...base.plugins ?? [], { name: 'mobile-goal-decision-source', enforce: 'pre',
    resolveId(id) {
      if (/^@agentmux\/(core|host|demand)(?:\/|$)/.test(id)) return workspaceSourceExport(repository, id)
    },
    transform(original, id) {
      const file = relative(root, id.split('?')[0]!)
      if (!/\.tsx?$/.test(file) || !file.startsWith('src/goals/') && !['src/MobileApp.tsx', 'src/navigation/MobileGoalWork.tsx', 'src/recovery/device-workface.ts'].includes(file)) return
      let code = original
      if (variant && file === relative(root, resolve(root, 'src/goals', variant[0]))) {
        if (original.split(variant[1]).length !== 2) throw new Error('Expected a unique Goal mutation target')
        code = original.replace(variant[1], variant[2])
      }
      if (proof) {
        const row = { file, mutation: code === original ? null : mutation, original: hash(original), evaluated: hash(code) }
        code += `\nimport { appendFileSync as recordGoalModule } from 'node:fs'; recordGoalModule(${JSON.stringify(proof)}, ${JSON.stringify(JSON.stringify(row) + '\n')})\n`
      }
      return code === original ? undefined : { code, map: null }
    }
  }],
  test: { ...base.test, include: ['test/mobile-goals.test.tsx', 'test/mobile-goal-owner.test.tsx', 'test/connected-goal.test.tsx'],
    passWithNoTests: false, fileParallelism: false, maxWorkers: 1 }
})
