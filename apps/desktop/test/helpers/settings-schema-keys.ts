import { readFile } from 'node:fs/promises'
import ts from 'typescript'
import { expect } from 'vitest'
import { PERFORMANCE_STATUS_METRICS } from '../../src/shared/toolkit-preferences.js'

/** Reverse the actual durable schema; an added ordinary field must acquire real CLI support. */
export async function scalarSettingsSchemaKeys(sourceFile: string | URL = new URL('../../src/main/config-store.ts', import.meta.url), mapLevels: 2 | 3 | 4 = 3): Promise<string[]> {
  const source = ts.createSourceFile('config-store.ts', await readFile(sourceFile, 'utf8'), ts.ScriptTarget.Latest, true)
  const declarations = new Map<string, ts.Expression>()
  source.forEachChild((node) => {
    if (!ts.isVariableStatement(node)) return
    for (const declaration of node.declarationList.declarations) {
      if (ts.isIdentifier(declaration.name) && declaration.initializer) declarations.set(declaration.name.text, declaration.initializer)
    }
  })
  function leaves(expression: ts.Expression, prefix: string): string[] {
    // This finite shape is generated from the metric catalog. The owner fixture
    // validates its actual durable fields independently of the CLI registry.
    if (prefix === 'toolkit.performance.statusMetrics')
      return PERFORMANCE_STATUS_METRICS.map(({ id }) => `${prefix}.${id}`)
    // Opaque persisted values with one editable public setting. The schema accepts
    // historical payloads; callers still see one setting at the original key.
    if (['appearance.conversationDetailLevel', 'appearance.conversationShowSendReceipts',
      'appearance.conversationConfirmedSendReceipt', 'appearance.conversationImageTemplate', 'focus.projects', 'focus.zonePresentations',
      'goals.freshness', 'goals.loop'].includes(prefix)) return [prefix]
    // The durable metric retains its original name. The public scope is a single JSON setting.
    if (prefix === 'toolkit.agentObservation.metric') return ['toolkit.agentObservation.sessionMetric']
    if (prefix === 'toolkit.agentObservation.scope') return [prefix]
    if (prefix === 'goalsCommonActions') return [`${prefix}.collapsed`]
    if (ts.isIdentifier(expression)) {
      const definition = declarations.get(expression.text)
      expect(definition, `schema declaration ${expression.text}`).toBeDefined()
      return leaves(definition!, prefix)
    }
    if (!ts.isCallExpression(expression) || !ts.isPropertyAccessExpression(expression.expression)) return []
    const target = expression.expression.expression, method = expression.expression.name.text
    // Retired preferences remain readable on disk, outside the live editable catalog.
    if (method === 'describe' && expression.arguments.some(argument => ts.isStringLiteral(argument) &&
      ['Retained historical recovery input; not an editable setting', 'Retained historical preference; not an editable setting'].includes(argument.text))) return []
    if (!ts.isIdentifier(target) || target.text !== 'z') return leaves(target, prefix)
    if (method === 'boolean' || method === 'number' || method === 'enum' || method === 'string') return [prefix]
    // This finite preference array is not a resource collection. Derive its leaf names
    // from the durable schema, independently of the production scalar registry.
    if (method === 'array' && prefix === 'focus.map.levels') {
      const element = expression.arguments[0]
      expect(element, 'Map preference array has a real element schema').toBeDefined()
      const fields = leaves(element!, '')
      expect(fields.length).toBeGreaterThan(0)
      expect(new Set(fields).size).toBe(fields.length)
      return [`${prefix}.count`, ...Array.from({ length: mapLevels }, (_, index) => fields
        .filter(field => index > 0 || field !== 'from' && field !== 'to')
        .map(field => `${prefix}.${index + 1}.${field}`)).flat()]
    }
    if (method !== 'object') return [] // Resource arrays/records and readonly version are separate capabilities.
    const shape = expression.arguments[0]
    expect(shape && ts.isObjectLiteralExpression(shape), `schema object ${prefix}`).toBe(true)
    return (shape as ts.ObjectLiteralExpression).properties.flatMap((property) => {
      expect(ts.isPropertyAssignment(property), `schema member ${prefix}`).toBe(true)
      const member = property as ts.PropertyAssignment
      const name = ts.isIdentifier(member.name) || ts.isStringLiteral(member.name) ? member.name.text : undefined
      expect(name).toBeDefined()
      return leaves(member.initializer, prefix ? `${prefix}.${name}` : name!)
    })
  }
  const root = declarations.get('configSchema')
  expect(root).toBeDefined()
  const found = leaves(root!, '')
  expect(found.length).toBeGreaterThan(0)
  // Selecting a reviewer changes all three address components in one operation.
  const address = ['Host', 'Runtime', 'Session'].map(part => `goals.workflow.reviewer${part}Id`)
  expect(found).toEqual(expect.arrayContaining(address))
  return [...found.filter(key => !address.includes(key)), 'goals.workflow.reviewer']
}
