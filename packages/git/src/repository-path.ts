/** A path in a Git tree is slash-separated and must be used verbatim, even on Windows. */
export function isRepositoryFilePath(value: unknown): value is string {
  return typeof value === 'string' && !value.includes('\0') &&
    value.split('/').every(part => part !== '' && part !== '.' && part !== '..')
}
