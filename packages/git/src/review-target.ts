import type { GitReviewResult } from './types.js'

export type Summary = Omit<GitReviewResult, 'hostId' | 'workspacePath' | 'repoPath'>
export const invalid = 'The service did not confirm this review. Check the project and request URL, then try again.'
export const oid = (value: unknown): value is string => typeof value === 'string' && /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/u.test(value)
export const positive = (value: unknown): value is number => Number.isSafeInteger(value) && Number(value) > 0
export function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}
export function record(value: unknown): Record<string, unknown> {
  if (!isRecord(value)) throw new Error(invalid)
  return value
}
export function text(value: unknown): string {
  if (typeof value !== 'string' || !value || value.includes('\0')) throw new Error(invalid)
  return value
}

export type ReviewTarget = { host: string; project: string; number: number; url: string; route: 'pull' | '-/merge_requests' }

/** Match the explicit review URL against the configured fetch source before using a service login. */
export function reviewTarget(source: string, url: string): ReviewTarget {
  const parsed = /^https:\/\/([a-z0-9.-]+(?::[0-9]+)?)\/([A-Za-z0-9_.-]+(?:\/[A-Za-z0-9_.-]+)+)\/(pull|-\/merge_requests)\/([1-9][0-9]*)$/u.exec(url)
  if (!parsed || !positive(Number(parsed[4])) || parsed[3] === 'pull' && parsed[2]!.split('/').length !== 2 || new URL(url).href !== url) {
    throw new Error('Paste the full HTTPS pull or merge request URL ending in /pull/NUMBER or /-/merge_requests/NUMBER.')
  }
  const [, host, project, route, number] = parsed
  if (source !== host + '/' + project) throw new Error('This request belongs to another remote. Open its original repository or check the URL.')
  return { host: host!, project: project!, number: Number(number), url, route: route === 'pull' ? 'pull' : '-/merge_requests' }
}
