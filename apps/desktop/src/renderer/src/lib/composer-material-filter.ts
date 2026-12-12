/** One page per type bounds both DOM work and the number of preview observers. */
export const materialGroupLimit = 30
export const materialTypes = [
  { group: 'All', label: 'All', empty: 'No matching references.' },
  { group: 'Files / Folders', label: 'Files', empty: 'No matching files or folders.' },
  { group: 'Browser', label: 'Browser', empty: 'No matching browser pages.' },
  { group: 'Capsule', label: 'Capsule', empty: 'No matching capsules.' },
  { group: 'Recall', label: 'Recall', empty: 'No matching notes.' },
  { group: 'Knowledge', label: 'Knowledge', empty: 'No matching projects or topics.' }
] as const
export type MaterialFilter = typeof materialTypes[number]['group']
