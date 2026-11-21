import { useEffect, useState } from 'react'

type Scalar = string | number | boolean

/** Each scalar field retains its own expectation while its draft is dirty or saving. */
export function useSettingDraftRecord<T extends object>(saved: T, equal: (a: unknown, b: unknown) => boolean = Object.is) {
  const [draft, setDraft] = useState({ value: saved, expected: saved, saving: false })
  const keys = Object.keys({ ...saved, ...draft.expected, ...draft.value }) as (keyof T)[]
  useEffect(() => {
    setDraft((current) => {
      if (current.saving) return current
      const value = { ...current.value }, expected = { ...current.expected }
      let changed = false
      for (const key of Object.keys({ ...saved, ...current.expected, ...current.value }) as (keyof T)[]) {
        if (equal(value[key], expected[key]) && !equal(expected[key], saved[key])) {
          value[key] = expected[key] = saved[key]
          changed = true
        }
      }
      return changed ? { ...current, value, expected } : current
    })
  }, [saved, draft.value, draft.expected, draft.saving, equal])
  return {
    ...draft,
    dirty: keys.some((key) => !equal(draft.value[key], draft.expected[key])),
    /** After a conflict: drop this draft and take the saved value. */
    useSaved: () => setDraft((current) => current.saving ? current : { ...current, value: saved, expected: saved }),
    /** After a conflict: keep this draft and save it over the saved value on the next Save. */
    keepMine: () => setDraft((current) => current.saving ? current : { ...current, expected: saved }),
    setField: <K extends keyof T>(key: K, value: T[K]) => setDraft((current) => ({
      ...current, value: { ...current.value, [key]: value }
    })),
    beginSave: () => {
      const { value, expected } = draft
      setDraft((current) => ({ ...current, saving: true }))
      return {
        value,
        expected,
        finish: (committed: boolean) => setDraft((current) => ({
          ...current, expected: committed ? value : current.expected, saving: false
        }))
      }
    }
  }
}

export function useSettingDraft<T extends Scalar>(saved: T) {
  const draft = useSettingDraftRecord({ value: saved })
  return {
    value: draft.value.value,
    expected: draft.expected.value,
    dirty: draft.dirty,
    setValue: (value: T) => draft.setField('value', value),
    useSaved: draft.useSaved,
    keepMine: draft.keepMine,
    beginSave: () => {
      const submitted = draft.beginSave()
      return { value: submitted.value.value, expected: submitted.expected.value, finish: submitted.finish }
    }
  }
}
