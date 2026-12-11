import type { BoardDay, BoardLoop } from '../types'

export const NO_DAY: BoardDay = {
  status: 'idle',
  date: '',
  line: '',
  short: '',
  facts: [],
  error: '',
}

export const DAY_QUERY = `query($reviewed: String!, $opened: String!, $me: String!) {
  reviewed: search(query: $reviewed, type: ISSUE, first: 50) {
    nodes {
      ... on PullRequest {
        number
        title
        reviews(author: $me, last: 20) { nodes { submittedAt } }
      }
    }
  }
  opened: search(query: $opened, type: ISSUE, first: 50) {
    nodes { ... on PullRequest { number title createdAt } }
  }
}`

export function dayFields(fromIso: string, viewer: string): string[] {
  const date = fromIso.slice(0, 10)

  return [
    `reviewed=is:pr reviewed-by:@me updated:>=${date}`,
    `opened=is:pr author:@me created:>=${date}`,
    `me=${viewer}`,
  ]
}

const SUBJECTS_SHOWN = 10
const LINE_MOST = 320
const SHORT_MOST = 130

export type DayWork = { repo: string; subjects: string[] }

export function dayStart(now: number): number {
  const day = new Date(now)
  day.setHours(0, 0, 0, 0)

  return day.getTime()
}

export function dayName(now: number): string {
  const day = new Date(now)
  const two = (value: number) => String(value).padStart(2, '0')

  return `${day.getFullYear()}-${two(day.getMonth() + 1)}-${two(day.getDate())}`
}

type Found = {
  number?: number
  title?: string
  createdAt?: string
  reviews?: { nodes?: { submittedAt?: string }[] }
}

function line(pr: Found): string {
  return `#${pr.number} ${pr.title ?? ''}`.trim()
}

export function parseDay(stdout: string, fromIso: string): { reviewed: string[]; opened: string[] } {
  try {
    const body = JSON.parse(stdout) as {
      data?: { reviewed?: { nodes?: Found[] }; opened?: { nodes?: Found[] } }
    }
    const isNumbered = (pr: Found) => typeof pr?.number === 'number'
    const reviewed = (body.data?.reviewed?.nodes ?? [])
      .filter(isNumbered)
      .filter(pr => (pr.reviews?.nodes ?? []).some(one => (one?.submittedAt ?? '') >= fromIso))

    return {
      reviewed: reviewed.map(line),
      opened: (body.data?.opened?.nodes ?? [])
        .filter(isNumbered)
        .filter(pr => (pr.createdAt ?? '') >= fromIso)
        .map(line),
    }
  } catch {
    return { reviewed: [], opened: [] }
  }
}

export function factsOf(
  work: DayWork[],
  github: { reviewed: string[]; opened: string[] },
  loops: BoardLoop[],
  since: number,
): string[] {
  const closed = loops.filter(loop => loop.closedAt >= since).map(loop => loop.title)
  const opened = new Set(github.opened)

  return [
    ...work
      .filter(one => one.subjects.length > 0)
      .map(one => {
        const shown = one.subjects.slice(0, SUBJECTS_SHOWN)
        const more = one.subjects.length - shown.length

        return `${one.repo}, ${one.subjects.length} commit${one.subjects.length === 1 ? '' : 's'}: ${shown.join('; ')}${more > 0 ? `; and ${more} more` : ''}`
      }),
    github.opened.length > 0 ? `Opened: ${github.opened.join(', ')}` : '',
    github.reviewed.some(one => !opened.has(one))
      ? `Reviewed: ${github.reviewed.filter(one => !opened.has(one)).join(', ')}`
      : '',
    closed.length > 0 ? `Closed: ${closed.join(', ')}` : '',
  ].filter(Boolean)
}

export function dayPrompt(facts: string[]): string {
  return [
    'Write a timesheet entry for one working day from the facts below.',
    `Line 1: one line under ${LINE_MOST} characters. Start with the project or feature name when the facts show one, group related work, name pull requests by number, separate groups with semicolons. No full sentences and no "worked on".`,
    `Line 2: the same in under ${SHORT_MOST} characters.`,
    'Answer with those two lines only, no labels. Never mention AI, an assistant or a tool.',
    '',
    'Facts:',
    ...facts.map(one => `- ${one}`),
  ].join('\n')
}

function clip(value: string, most: number): string {
  return value.length > most ? `${value.slice(0, most - 1).trimEnd()}…` : value
}

export function plainLine(facts: string[]): string {
  return clip(facts.join('; '), LINE_MOST)
}

export function linesOf(answer: string, facts: string[]): { line: string; short: string } {
  const lines = answer
    .split('\n')
    .map(one => one.replace(/^(line\s*\d\s*[:.)-]|[-*\d.)]+)\s*/i, '').trim())
    .filter(Boolean)
  const line = lines[0] ?? plainLine(facts)

  return { line, short: lines[1] ?? clip(line, SHORT_MOST) }
}
