import { expect, it } from 'vitest'
import { formatFileReferences } from '../src/lib/composer-file-reference.js'
import { expandSemanticReferences } from '../src/lib/composer-semantic-reference.js'

it('formats selected file references without a trailing typing space', () => {
  const value = formatFileReferences(['/workspace/topic/via-list.md'], '/workspace/topic')

  expect(value.endsWith(' ')).toBe(false)
  expect(expandSemanticReferences(value)).toBe('@via-list.md')
})

it('keeps one separator when a caller appends the formatted reference', () => {
  const value = formatFileReferences(['/workspace/topic/via-list.md'], '/workspace/topic')

  expect(expandSemanticReferences(`alpha ${value} omega`)).toBe('alpha @via-list.md omega')
})
