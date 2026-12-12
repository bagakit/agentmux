/** One page per type bounds both DOM work and the number of preview observers. */
export const materialGroupLimit = 30
export const materialTypes = [
  { group: 'All', label: 'All', hint: 'Search all reference types', empty: 'No matching references.' },
  { group: 'Files / Folders', label: 'Files', hint: 'Browse project files and folders', empty: 'No matching files or folders.' },
  { group: 'Browser', label: 'Browser', hint: 'Find an open browser page', empty: 'No matching browser pages.' },
  { group: 'Capsule', label: 'Capsule', hint: 'Find a Capsule by name or revision', empty: 'No matching capsules.' },
  { group: 'Recall', label: 'Recall', hint: 'Find a note in your Recall library', empty: 'No matching notes.' },
  { group: 'Knowledge', label: 'Knowledge', hint: 'Find a project or topic', empty: 'No matching projects or topics.' }
] as const
export type MaterialFilter = typeof materialTypes[number]['group']
