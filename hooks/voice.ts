import type { EngineInterface } from 'claude-code'

import type { BoardVoice, BoardVoiceTry, VoiceExample, VoiceRule, VoiceStats } from '../types'
import { cfg } from './config'
import { textOf } from './slack'

export const STYLE_TOOL = 'mcp__workboard__style_examples'

export const VOICE_RULES: { id: VoiceRule; name: string; does: string }[] = [
  { id: 'diacritics', name: 'No diacritics', does: 'stops č, ć, š, ž and đ, for people who type without them' },
  { id: 'length', name: 'Length', does: 'stops a draft far longer than I write to that person' },
  { id: 'markdown', name: 'No markdown', does: 'stops bold, headings and em dashes' },
  { id: 'greeting', name: 'Greeting', does: 'stops an opener I never use with that person' },
  { id: 'ai', name: 'Generated phrases', does: 'stops phrases such as "feel free to"' },
]

export type VoiceKind = 'dm' | 'mpim' | 'channel'

export type VoiceRow = {
  ts: string
  channel_id: string
  channel_name: string
  kind: VoiceKind
  person: string
  thread_ts: string
  text: string
  context_text: string
  context_author: string
}

export type StyleFinding = { rule: string; text: string }

export const NO_VOICE_STATS: VoiceStats = {
  messages: 0,
  embedded: 0,
  people: [],
  peopleCount: 0,
  lastIngest: 0,
  newestTs: 0,
  isModel: false,
  backfillBefore: '',
  backfillAfter: '',
  backfillDone: 0,
  denials: [],
  corrections: [],
  error: '',
}

export const NO_VOICE: BoardVoice = {
  isLint: true,
  off: ['diacritics'],
  stats: NO_VOICE_STATS,
  job: { status: 'idle', what: '', text: '', pages: 0, added: 0, at: 0 },
}

export const NO_TRY: BoardVoiceTry = { intent: '', person: '', status: 'idle', examples: [], note: '' }

export const VOICE_NOTE = `Before you write any message for the user to send (a draft, a reply, a nudge), call ${STYLE_TOOL} with who (the person, the people, or the #channel), intent (what the message must say) and kind when you know it, and write the message from the examples it returns: the user's own length, openers, case, language and tone with that person. Do not copy an example word for word. When the user edits a draft before sending, the pane keeps the edit as a correction.`

export function voiceAsk(): string {
  return `Before writing each draft, call ${STYLE_TOOL} with who, intent (what the message must say) and kind (dm, mpim or channel) when known, and write the draft from the examples it returns.`
}

export function kindOfWho(who: string): VoiceKind {
  const name = who.trim()
  if (name.startsWith('#')) return 'channel'
  if (/,|&|\+|\band\b|\bi\b/i.test(name)) return 'mpim'

  return 'dm'
}

type Said = { ts: string; author: string; authorId: string; text: string }

const FROM = /From: (.*?)(?: <[^>]*>)? \(ID: ([A-Z0-9]+)\)/

function decoded(text: string): string {
  return text.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&')
}

function quoted(lines: string[]): string {
  return decoded(
    lines
      .filter(line => /^\s*>/.test(line))
      .map(line => line.replace(/^\s*>\s?/, ''))
      .join('\n')
      .trim(),
  )
}

function entriesOf(lines: string[]): Said[] {
  const found: Said[] = []
  let part: string[] = []
  const flush = () => {
    if (part.length === 0) return
    const head = part.join('\n')
    const from = FROM.exec(head)
    const ts = /Message_ts: (\d+\.\d+)/.exec(head)?.[1] ?? ''
    if (ts) found.push({ ts, author: from?.[1] ?? '', authorId: from?.[2] ?? '', text: quoted(part) })
    part = []
  }
  for (const line of lines) {
    if (/^- /.test(line)) flush()
    if (/^- /.test(line) || part.length > 0) part.push(line)
  }
  flush()

  return found
}

type Block = {
  ts: string
  channel: string
  place: string
  participants: { name: string; id: string }[]
  author: string
  authorId: string
  threadTs: string
  text: string
  before: Said[]
  after: Said[]
}

function blockOf(raw: string): Block | undefined {
  const lines = raw.split('\n')
  const at = lines.findIndex(line => /^Text:/.test(line))
  if (at < 0) return undefined
  const head = lines.slice(0, at).join('\n')
  const channel = /^Channel: (.*?) \(ID: ([A-Z0-9]+)\)/m.exec(head)
  const ts = /^Message_ts: (\d+\.\d+)/m.exec(head)?.[1] ?? ''
  if (!channel?.[2] || !ts) return undefined
  const from = FROM.exec(/^From: .*$/m.exec(head)?.[0] ?? '')
  const people = /^Participants: (.*)$/m.exec(head)?.[1] ?? ''
  const participants = [...people.matchAll(/\s*([^,]+?) \(ID: ([A-Z0-9]+)\)/g)].map(one => ({ name: one[1] ?? '', id: one[2] ?? '' }))
  const permalink = /^Permalink: \[[^\]]*\]\((\S+?)\)/m.exec(head)?.[1] ?? ''
  const beforeAt = lines.findIndex(line => /^Context before:/.test(line))
  const afterAt = lines.findIndex(line => /^Context after:/.test(line))
  const bodyEnd = [beforeAt, afterAt].filter(one => one > at).sort((a, b) => a - b)[0] ?? lines.length
  const beforeEnd = afterAt > beforeAt ? afterAt : lines.length

  return {
    ts,
    channel: channel[2],
    place: channel[1] ?? '',
    participants,
    author: from?.[1] ?? '',
    authorId: from?.[2] ?? '',
    threadTs: /[?&]thread_ts=(\d+\.\d+)/.exec(permalink)?.[1] ?? '',
    text: quoted([lines[at]?.replace(/^Text:\s*/, '') ? `> ${lines[at]?.replace(/^Text:\s*/, '')}` : '', ...lines.slice(at + 1, bodyEnd)]),
    before: beforeAt >= 0 ? entriesOf(lines.slice(beforeAt + 1, beforeEnd)) : [],
    after: afterAt >= 0 ? entriesOf(lines.slice(afterAt + 1)) : [],
  }
}

/** My own messages on one detailed search page, each with the message before it, for the style store. */
export function voiceRowsOf(raw: string, me: string): VoiceRow[] {
  if (!me) return []
  const blocks = textOf(raw)
    .text.split(/^### Result \d+ of \d+\s*$/m)
    .slice(1)
    .map(one => blockOf(one.replace(/\n-{3,}\s*$/, '').trim()))
    .filter((one): one is Block => one !== undefined)
  const said = new Map<string, Said>()
  for (const block of blocks) {
    said.set(block.ts, { ts: block.ts, author: block.author, authorId: block.authorId, text: block.text })
    for (const one of [...block.before, ...block.after]) if (one.text && !said.get(one.ts)?.text) said.set(one.ts, one)
  }
  const rows: VoiceRow[] = []
  for (const block of blocks) {
    if (block.authorId !== me || !block.text) continue
    const kind: VoiceKind = block.place === 'DM' ? 'dm' : block.place === 'Group DM' ? 'mpim' : 'channel'
    const others = block.participants.filter(one => one.id !== me).map(one => one.name.trim()).filter(Boolean)
    const last = [...block.before].reverse().find(one => one.authorId !== me) ?? block.before.at(-1)
    const lastText = last ? last.text || said.get(last.ts)?.text || '' : ''
    const around = [...new Set([...block.before, ...block.after].filter(one => one.authorId !== me && one.author).map(one => one.author.trim()))]
    const person =
      kind === 'channel'
        ? block.place.startsWith('#') ? block.place : `#${block.place}`
        : kind === 'dm'
          ? (others[0] ?? (last && last.authorId !== me ? last.author : ''))
          : others.length > 0
            ? [...others].sort().join(', ')
            : around.length > 0 ? around.sort().join(', ') : `Group DM ${block.channel}`
    if (!person) continue
    rows.push({
      ts: block.ts,
      channel_id: block.channel,
      channel_name: kind === 'channel' ? person : '',
      kind,
      person,
      thread_ts: block.threadTs,
      text: block.text,
      context_text: lastText.slice(0, 300),
      context_author: last?.author ?? '',
    })
  }

  return rows
}

export type VoiceRun = { ok: true; value: Record<string, unknown> } | { ok: false; error: string }

/** One call of scripts/voice.py; its last stdout line is JSON. */
export async function runVoice(
  $: EngineInterface,
  args: string[],
  init: { stdin?: string; timeoutMs?: number } = {},
): Promise<VoiceRun> {
  try {
    const ran = await $.process.run([cfg.voicePython, '-I', `${$.plugin.root}/scripts/voice.py`, ...args], {
      timeoutMs: init.timeoutMs ?? 30_000,
      ...(init.stdin !== undefined ? { stdin: init.stdin } : {}),
    })
    const line = ran.stdout.trim().split('\n').pop() ?? ''
    let value: unknown
    try {
      value = JSON.parse(line)
    } catch {
      return { ok: false, error: (ran.stderr.trim().split('\n').pop() || 'voice.py gave no answer').slice(0, 300) }
    }
    if (value === null || typeof value !== 'object' || Array.isArray(value)) return { ok: false, error: 'voice.py gave no answer' }
    const body = value as Record<string, unknown>
    if (typeof body.error === 'string') return { ok: false, error: body.error }

    return { ok: true, value: body }
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) }
  }
}

export async function ingestMessages(
  $: EngineInterface,
  rows: VoiceRow[],
  options: { source: 'backfill' | 'sync' | 'edit'; isEmbedded: boolean; meta?: string[] },
): Promise<VoiceRun> {
  return runVoice(
    $,
    [
      'ingest',
      '--source',
      options.source,
      ...(options.isEmbedded ? [] : ['--no-embed']),
      ...(options.meta ?? []).map(one => `--meta=${one}`),
    ],
    { stdin: rows.map(row => JSON.stringify(row)).join('\n'), timeoutMs: options.isEmbedded ? 300_000 : 60_000 },
  )
}

/** What the lint finds in a draft; nothing when the store cannot be read, so a broken store never blocks a draft. */
export async function lintDraft(
  $: EngineInterface,
  draft: { who: string; kind: VoiceKind; text: string; off: VoiceRule[]; isRecorded: boolean },
): Promise<StyleFinding[]> {
  if (draft.off.length >= VOICE_RULES.length || !draft.text.trim()) return []
  const ran = await runVoice(
    $,
    [
      'lint',
      `--person=${draft.who}`,
      `--kind=${draft.kind}`,
      ...(draft.off.length > 0 ? [`--off=${draft.off.join(',')}`] : []),
      ...(draft.isRecorded ? ['--record'] : []),
    ],
    { stdin: draft.text, timeoutMs: 15_000 },
  )
  if (!ran.ok || !Array.isArray(ran.value.findings)) return []

  return ran.value.findings
    .map(one => (one ?? {}) as Record<string, unknown>)
    .filter(one => typeof one.rule === 'string' && typeof one.text === 'string')
    .map(one => ({ rule: String(one.rule), text: String(one.text) }))
}

export function lintDeny(who: string, found: StyleFinding[]): string {
  return `This draft${who ? ` for ${who}` : ''} does not read like me: ${found.map(one => one.text).join('; ')}. Call ${STYLE_TOOL} with who "${who || 'the person'}" and what the message must say, rewrite it from the examples, then save it again with the same id.`
}

export function numberOf(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0
}

function str(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

function list(value: unknown): Record<string, unknown>[] {
  return Array.isArray(value) ? value.map(one => (one ?? {}) as Record<string, unknown>) : []
}

export function statsOf(value: Record<string, unknown>): VoiceStats {
  const meta = (value.meta ?? {}) as Record<string, unknown>

  return {
    messages: numberOf(value.messages),
    embedded: numberOf(value.embedded),
    people: list(value.people).map(one => ({ person: str(one.person), kind: str(one.kind), count: numberOf(one.count), line: str(one.line) })),
    peopleCount: numberOf(value.peopleCount),
    lastIngest: numberOf(value.lastIngest) * 1000,
    newestTs: numberOf(value.newestTs),
    isModel: value.isModel === true,
    backfillBefore: str(meta.backfill_before),
    backfillAfter: str(meta.backfill_after),
    backfillDone: Number(str(meta.backfill_done)) * 1000 || 0,
    denials: list(value.denials).map(one => ({ ts: numberOf(one.ts) * 1000, person: str(one.person), kind: str(one.kind), rule: str(one.rule), text: str(one.text) })),
    corrections: list(value.corrections).map(one => ({
      ts: numberOf(one.ts) * 1000,
      person: str(one.person),
      kind: str(one.kind),
      draft: str(one.draft),
      sent: str(one.sent),
      loopId: str(one.loopId),
    })),
    error: '',
  }
}

export function examplesOf(value: Record<string, unknown>): VoiceExample[] {
  return [...list(value.examples), ...list(value.recent)].map(one => ({
    id: str(one.id),
    text: str(one.text),
    context: str(one.context),
    person: str(one.person),
    kind: str(one.kind),
    ...(typeof one.score === 'number' ? { score: one.score } : {}),
  }))
}

function line(text: string): string {
  return text.replace(/\s*\n\s*/g, ' / ').trim()
}

/** A query answer as the model reads it. */
export function examplesText(value: Record<string, unknown>): string {
  const person = str(value.person)
  const who = person || str(value.who) || 'them'
  const where = [str(value.kind), str(value.lang)].filter(Boolean).join(', ')
  const scope = str(value.scope)
  const examples = list(value.examples)
  const recent = list(value.recent)
  const corrections = list(value.corrections)
  if (examples.length === 0 && recent.length === 0) {
    return `No messages of mine to ${who} are stored yet. Write it short and plain, in the language I use with them.`
  }
  const head =
    scope === 'relaxed' || !person
      ? `I have written little or nothing to ${who}, so these are my own messages${where ? ` of the same kind (${where})` : ''} to other people.`
      : `My own messages to ${who}${where ? ` (${where})` : ''}.`
  const shownOne = (one: Record<string, unknown>) => {
    const context = str(one.context)

    return context ? `- they wrote "${line(context).slice(0, 160)}" → I wrote "${line(str(one.text))}"` : `- "${line(str(one.text))}"`
  }

  return [
    `${head} Write the new message the way these are written: the same length, opener, case, punctuation, language and tone. Do not copy them word for word.`,
    examples.length > 0 ? `${value.ranked === true ? 'Closest to what you want to say' : 'Latest'}:\n${examples.map(shownOne).join('\n')}` : '',
    recent.length > 0 ? `Most recent:\n${recent.map(shownOne).join('\n')}` : '',
    corrections.length > 0
      ? `What was drafted for ${who} and what I sent instead:\n${corrections.map(one => `- drafted "${line(str(one.draft))}" → sent "${line(str(one.sent))}"`).join('\n')}`
      : '',
    str(value.rules) ? `Measured:\n${str(value.rules)}` : '',
  ]
    .filter(Boolean)
    .join('\n\n')
}
