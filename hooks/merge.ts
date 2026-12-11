import type { BoardMerge } from '../types'

export const NO_MERGE: BoardMerge = {
  status: 'idle',
  a: '',
  b: '',
  finishedAt: 0,
  conflicts: [],
  modules: [],
  run: 0,
  failed: 0,
  newFailures: [],
  error: '',
}

function strings(value: unknown): string[] {
  return Array.isArray(value) ? value.filter(one => typeof one === 'string') : []
}

export function parseMerge(stdout: string, now: number, a: string, b: string): BoardMerge {
  const failed = (error: string): BoardMerge => ({
    ...NO_MERGE,
    status: 'failed',
    a,
    b,
    finishedAt: now,
    error,
  })
  let body: Record<string, unknown>
  try {
    body = JSON.parse(stdout.trim().split('\n').pop() ?? '') as Record<string, unknown>
  } catch {
    return failed('The merge check gave no result.')
  }
  if (typeof body.error === 'string') return failed(body.error)
  const count = (key: string) => (typeof body[key] === 'number' ? (body[key] as number) : 0)

  return {
    status: 'done',
    a,
    b,
    finishedAt: now,
    conflicts: strings(body.conflicts),
    modules: strings(body.modules),
    run: count('run'),
    failed: count('failed'),
    newFailures: strings(body.newFailures),
    error: '',
  }
}

export function mergeText(merge: BoardMerge): string {
  if (merge.status === 'failed') return `Merge check failed: ${merge.error}`
  if (merge.status !== 'done') return 'No merge check has finished yet.'
  if (merge.conflicts.length > 0) {
    return [`${merge.a} and ${merge.b} conflict in:`, ...merge.conflicts].join('\n')
  }

  return [
    `${merge.a} and ${merge.b} merge cleanly. ${merge.run} tests run on the merge, ${merge.failed} failing, ${merge.newFailures.length} failing only with both in.`,
    ...merge.newFailures.map(one => `NEW WITH BOTH ${one}`),
  ].join('\n')
}

export function mergePrompt(merge: BoardMerge): string {
  return `[Workboard: Merge check result] This is the result of the merge check I ran from the Workboard. Keep it as context and wait for what I ask next. Do nothing yet.\n\n${mergeText(merge)}`
}
