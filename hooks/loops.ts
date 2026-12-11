import type { BoardLoop, BoardRun } from '../types'

export type LoopInput = {
  id?: string
  kind: BoardLoop['kind']
  title: string
  who: string
  text: string
  link?: string
  run?: BoardRun
  attachment?: string
}

function obj(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === 'object' ? (value as Record<string, unknown>) : {}
}

function text(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

function kindOf(value: unknown): BoardLoop['kind'] {
  return value === 'waiting' || value === 'task' ? value : 'draft'
}

const PR_LINK = /^https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/pull\/\d+$/

export function toRun(raw: unknown): BoardRun | undefined {
  const run = obj(raw)
  const label = text(run.label).trim()
  const prompt = text(run.prompt).trim()
  if (!label || !prompt) return undefined

  return {
    label: label.slice(0, 48),
    prompt,
    mode: run.mode === 'work' || run.mode === 'make' || run.mode === 'act' ? run.mode : 'read',
    repo: text(run.repo).trim(),
    ...(PR_LINK.test(text(run.pr).trim()) && text(run.prAction).trim()
      ? { pr: text(run.pr).trim(), prAction: text(run.prAction).trim() }
      : {}),
  }
}

export function slug(value: string): string {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 40)
}

export function toLoops(raw: unknown): BoardLoop[] {
  if (!Array.isArray(raw)) return []

  return raw.flatMap(one => {
    const loop = obj(one)
    const id = text(loop.id)
    const kind = kindOf(loop.kind)
    if (!id || !text(loop.title)) return []
    const run = toRun(loop.run)
    const attachment = text(loop.attachment).trim()
    const flags = Array.isArray(loop.flags) ? loop.flags.filter((one): one is string => typeof one === 'string') : []

    return [
      {
        id,
        kind,
        title: text(loop.title),
        who: text(loop.who),
        text: text(loop.text),
        link: text(loop.link),
        note: text(loop.note),
        createdAt: typeof loop.createdAt === 'number' ? loop.createdAt : 0,
        closedAt: typeof loop.closedAt === 'number' ? loop.closedAt : 0,
        ...(run ? { run } : {}),
        ...(attachment ? { attachment } : {}),
        ...(flags.length > 0 ? { flags } : {}),
      } satisfies BoardLoop,
    ]
  })
}

export function toInput(raw: unknown): LoopInput | undefined {
  const input = obj(raw)
  const title = text(input.title).trim()
  if (!title) return undefined

  return {
    id: text(input.id).trim() || undefined,
    kind: kindOf(input.kind),
    title,
    who: text(input.who).trim(),
    text: text(input.text),
    link: text(input.link).trim(),
    run: toRun(input.run),
    attachment: text(input.attachment).trim() || undefined,
  }
}

export function loopIdOf(input: LoopInput): string {
  return input.id ?? `${input.kind}-${slug(input.who)}-${slug(input.title)}`
}

export function addLoop(all: BoardLoop[], input: LoopInput, now: number): BoardLoop[] {
  const id = loopIdOf(input)
  const old = all.find(one => one.id === id)
  const run = input.run ?? (old?.kind === input.kind ? old.run : undefined)
  const attachment = input.attachment ?? (old?.kind === input.kind ? old.attachment : undefined)
  const next: BoardLoop = {
    id,
    kind: input.kind,
    title: input.title,
    who: input.who,
    text: input.text,
    link: input.link ?? '',
    note: '',
    createdAt: old?.createdAt || now,
    closedAt: 0,
    ...(run ? { run } : {}),
    ...(attachment ? { attachment } : {}),
  }

  return [...all.filter(one => one.id !== id), next]
}

export function closeLoop(all: BoardLoop[], id: string, now: number, note = ''): BoardLoop[] {
  return all.map(one => (one.id === id ? { ...one, closedAt: now, note } : one))
}

export function reopenLoop(all: BoardLoop[], id: string): BoardLoop[] {
  return all.map(one => (one.id === id ? { ...one, closedAt: 0, note: '' } : one))
}

export function removeLoop(all: BoardLoop[], id: string): BoardLoop[] {
  return all.filter(one => one.id !== id)
}

export function openOf(all: BoardLoop[], kind: BoardLoop['kind']): BoardLoop[] {
  return all
    .filter(one => one.kind === kind && one.closedAt === 0)
    .sort((a, b) => b.createdAt - a.createdAt)
}

export function listText(all: BoardLoop[]): string {
  const open = all.filter(one => one.closedAt === 0)
  if (open.length === 0) return 'No open loops.'

  return open
    .map(one => `${one.id} | ${one.kind} | ${one.who || 'nobody named'} | ${one.title}`)
    .join('\n')
}

export const LOOPS_NOTE = [
  'The Workboard pane keeps the user\'s open loops, and the user reads them there.',
  'When you write a message for the user to send to someone and it is not sent in the same turn, record it with mcp__workboard__loops: action "add", kind "draft", who, a short title, and the full message as text.',
  'When work is waiting on a person\'s answer or decision, record it the same way with kind "waiting" and what is owed as text.',
  'A new version of a draft takes the earlier one\'s id, so it replaces it. When the user says a draft was sent or an answer arrived, close it with action "close".',
  'Write every draft the way the user writes to that person, in the language they use together, following the style notes and examples you are given.',
  'When someone asks the user to do something that a background agent could do or start (look into a bug, check a pull request, answer from the code or data, write a fix locally), record it with kind "task" and a "run": {label: a 2 to 5 word button name starting with a verb, mode: "read", "work" (changes code), "make" (creates a document or file) or "act" (does something in Trello, GitHub or Slack), repo: the checkout name or "", prompt: the full instruction with every link it needs; and pr plus prAction when it is one of the Workboard\'s pull request actions}. The pane shows it as a button: a pull request action runs in the background, anything else is sent to the main session.',
  'When a draft goes with a file or document (a doc you made, a report, an export), set "attachment" to the absolute file path or the doc link: the pane shows the file beside the draft so the user can attach it in Slack.',
  'Give a waiting loop a pull request link only when what is owed is a review or approval of that pull request: such a loop closes by itself once that person approves it or it merges. A question or decision gets no link.',
].join(' ')

export function unflagged(loop: BoardLoop): BoardLoop {
  if (!loop.flags) return loop
  const copy = { ...loop }
  delete copy.flags

  return copy
}
