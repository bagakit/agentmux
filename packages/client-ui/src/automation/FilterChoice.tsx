import { SelectionField } from '../components/SelectionField.js'

/** No restriction is different from checking every known value (e.g. an unknown recipient role). */
export function FilterChoice<Key extends string>({ label, all, options, selected, onChange }: {
  label: string
  all: string
  options: readonly { value: Key; label: string }[]
  selected: readonly Key[]
  onChange(next: Key[]): void
}) {
  return <SelectionField multiple appearance="compact" className="aw-filter-choice" menuClassName="aw-filter-options"
    label={label} options={[{ value: '', label: all }, ...options]}
    value={selected.length ? selected : ['']}
    onValueChange={values => onChange(values.at(-1) === '' ? [] : values.filter((value): value is Key => !!value))} />
}
