import { useEffect, useState } from 'react'
import { configValuesEqual as equal } from '../../../../shared/config-edit'

type Records<T extends object> = Record<string, T>
function own<T>(record: Record<string, T>, id: string): T | undefined { return Object.hasOwn(record, id) ? record[id] : undefined }
function field(record: object | undefined, key: string): unknown {
  return record && Object.hasOwn(record, key) ? (record as Record<string, unknown>)[key] : undefined
}
function withField<T extends object>(record: T, key: string, value: unknown): T {
  const next = { ...record }
  if (value === undefined) delete (next as Record<string, unknown>)[key]
  else Object.defineProperty(next, key, { value, enumerable: true, configurable: true, writable: true })
  return next
}

/** The two resource editors retain authored field expectations, including additions and deletions. */
export function useResourceDrafts<T extends object>(saved: Records<T>, initial?: { value: Records<T>; expected: Records<T> }, identityKey?: keyof T) {
  const [draft, setDraft] = useState(() => ({ value: initial?.value ?? saved, expected: initial?.expected ?? saved, saving: false }))
  useEffect(() => {
    setDraft((current) => {
      if (current.saving) return current
      const value = { ...current.value }, expected = { ...current.expected }
      for (const id of new Set([...Object.keys(saved), ...Object.keys(value), ...Object.keys(expected)])) {
        const local = Object.hasOwn(value, id) ? value[id] : undefined
        const baseline = Object.hasOwn(expected, id) ? expected[id] : undefined
        const committed = Object.hasOwn(saved, id) ? saved[id] : undefined
        if (equal(local, baseline)) {
          if (committed) value[id] = expected[id] = committed
          else { delete value[id]; delete expected[id] }
        } else if (local && baseline && committed) {
          // A reused record ID cannot rebase authored fields onto a different
          // owner. Keep the original expectation for the save conflict.
          if (identityKey !== undefined && !equal(baseline[identityKey], committed[identityKey])) continue
          for (const key of new Set([...Object.keys(local), ...Object.keys(baseline), ...Object.keys(committed)])) {
            if (equal(field(local, key), field(baseline, key))) {
              value[id] = withField(value[id]!, key, field(committed, key))
              expected[id] = withField(expected[id]!, key, field(committed, key))
            }
          }
        }
      }
      return equal(value, current.value) && equal(expected, current.expected) ? current : { ...current, value, expected }
    })
  }, [saved, draft.value, draft.expected, draft.saving, identityKey])
  return {
    ...draft,
    dirty: !equal(draft.value, draft.expected),
    /** After a conflict: drop every record draft and take the saved collection. */
    useSaved: (ids?: readonly string[]) => setDraft((current) => {
      if (current.saving) return current
      if (!ids) return { ...current, value: saved, expected: saved }
      const value = { ...current.value }, expected = { ...current.expected }
      for (const id of ids) {
        if (Object.hasOwn(saved, id)) value[id] = expected[id] = saved[id]!
        else { delete value[id]; delete expected[id] }
      }
      return { ...current, value, expected }
    }),
    /** After a conflict: keep the record drafts and save them over the saved collection on the next Save. */
    keepMine: (ids?: readonly string[]) => setDraft((current) => {
      if (current.saving) return current
      if (!ids) return { ...current, expected: saved }
      const expected = { ...current.expected }
      for (const id of ids) {
        if (Object.hasOwn(saved, id)) expected[id] = saved[id]!
        else delete expected[id]
      }
      return { ...current, expected }
    }),
    setValue: (update: (current: Records<T>) => Records<T>) => setDraft((current) => ({ ...current, value: update(current.value) })),
    beginSave: (captured: Records<T> = draft.value, ids?: readonly string[]) => {
      const expected = draft.expected
      setDraft((current) => ({ ...current, saving: true }))
      return {
        value: captured, expected,
        finish: (committed: Records<T> | undefined) => setDraft((current) => {
          if (!committed) return { ...current, saving: false }
          const value = { ...current.value }
          const acceptedExpected = ids ? { ...current.expected } : committed
          for (const id of ids ?? new Set([...Object.keys(captured), ...Object.keys(committed)])) {
            if (ids) {
              if (Object.hasOwn(committed, id)) acceptedExpected[id] = committed[id]!
              else delete acceptedExpected[id]
            }
            const local = own(value, id), submitted = own(captured, id), accepted = own(committed, id)
            if (equal(local, submitted)) {
              if (accepted) value[id] = accepted
              else delete value[id]
            } else if (local && submitted && accepted) {
              for (const key of new Set([...Object.keys(submitted), ...Object.keys(accepted)])) {
                if (equal(field(value[id], key), field(submitted, key))) value[id] = withField(value[id]!, key, field(accepted, key))
              }
            }
          }
          return { value, expected: acceptedExpected, saving: false }
        })
      }
    }
  }
}
