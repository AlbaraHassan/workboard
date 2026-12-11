import type { BoardCheck, BoardWork } from '../types'

export function parseStatus(stdout: string): Pick<BoardWork, 'branch' | 'changed' | 'unpushed'> | undefined {
  const lines = stdout.split('\n').filter(line => line !== '')
  const head = lines[0] ?? ''
  if (!head.startsWith('## ')) return undefined
  const branch = (head.slice(3).split('...')[0] ?? '').replace(/^No commits yet on /, '')
  const ahead = /\[ahead (\d+)/.exec(head)

  return {
    branch,
    changed: lines.length - 1,
    unpushed: head.includes('...') ? Number(ahead?.[1] ?? 0) : -1,
  }
}

function where(work: BoardWork): string {
  return `In the ${work.repo} checkout at ${work.path}, on branch \`${work.branch}\``
}

export function showPrompt(work: BoardWork): string {
  return `[Workboard: Show changes] ${where(work)}: summarize the uncommitted changes, file by file, and say whether they look finished. Change nothing, commit nothing.`
}

export function pushPrompt(work: BoardWork): string {
  return `[Workboard: Commit + push] ${where(work)}: I checked the local changes. Commit them on this branch and push it. Do not merge anything.`
}

export const IDLE_CHECK: BoardCheck = {
  status: 'idle',
  finishedAt: 0,
  base: '',
  modules: [],
  run: 0,
  failed: 0,
  added: 0,
  newFailures: [],
  fixed: [],
  error: '',
}

function strings(value: unknown): string[] {
  return Array.isArray(value) ? value.filter(one => typeof one === 'string') : []
}

export function parseCheck(stdout: string, now: number): BoardCheck {
  const line = stdout.trim().split('\n').pop() ?? ''
  let body: Record<string, unknown>
  try {
    body = JSON.parse(line) as Record<string, unknown>
  } catch {
    return { ...IDLE_CHECK, status: 'failed', finishedAt: now, error: 'The check gave no result.' }
  }
  if (typeof body.error === 'string') {
    return { ...IDLE_CHECK, status: 'failed', finishedAt: now, error: body.error }
  }
  const count = (key: string) => (typeof body[key] === 'number' ? (body[key] as number) : 0)

  return {
    status: 'done',
    finishedAt: now,
    base: typeof body.base === 'string' ? body.base : '',
    modules: strings(body.modules),
    run: count('run'),
    failed: count('failed'),
    added: count('added'),
    newFailures: strings(body.newFailures),
    fixed: strings(body.fixed),
    error: '',
  }
}

export function checkText(check: BoardCheck): string {
  if (check.status === 'failed') return `Check failed: ${check.error}`
  if (check.status !== 'done') return 'No check has finished yet.'
  const head = `Check against ${check.base}: ${check.run} run, ${check.failed} failed, ${check.newFailures.length} new failure${check.newFailures.length === 1 ? '' : 's'}, ${check.added} new tests, ${check.fixed.length} fixed.`
  const modules = `Modules: ${check.modules.join(', ')}`

  return [head, modules, ...check.newFailures.map(one => `NEW FAILURE ${one}`)].join('\n')
}

export function checkPrompt(check: BoardCheck): string {
  return `[Workboard: Check result] This is the result of the test check I ran from the Workboard. Keep it as context and wait for what I ask next. Do nothing yet.\n\n${checkText(check)}`
}
