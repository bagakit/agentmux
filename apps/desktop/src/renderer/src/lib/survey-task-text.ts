export const displayText = (value: string) => value.normalize('NFKC').trim().replace(/\s+/gu, ' ')
export const normalizeTaskText = (value: string) => displayText(value).toLowerCase()
