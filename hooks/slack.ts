import type { BoardLoop } from '../types'

export type HitKind = 'toMe' | 'mine' | 'group'

export type Place = 'dm' | 'group' | 'channel'

export type SlackHit = {
  kind: HitKind
  channel: string
  place: Place | ''
  ts: string
  threadTs: string
  permalink: string
  fromId: string
  fromName: string
  block: string
}

export type SlackPage = { hits: SlackHit[]; cursor: string }

const BLOCK_MOST = 1500

export function textOf(raw: string): { text: string; paging: string } {
  try {
    const body = JSON.parse(raw) as { results?: unknown; pagination_info?: unknown }
    if (typeof body.results === 'string') {
      return { text: body.results, paging: typeof body.pagination_info === 'string' ? body.pagination_info : '' }
    }
  } catch {
    // Not JSON: read the text as it is.
  }

  return { text: raw, paging: raw }
}

function placeOf(name: string): Place | '' {
  if (name === 'DM') return 'dm'
  if (name === 'Group DM') return 'group'
  if (name.startsWith('#')) return 'channel'

  return ''
}

/** One page of `slack_search_public_and_private` in the detailed format. */
export function parseHits(raw: string, kind: HitKind): SlackPage {
  const { text, paging } = textOf(raw)
  const hits: SlackHit[] = []
  for (const part of text.split(/^### Result \d+ of \d+\s*$/m).slice(1)) {
    const block = part.replace(/\n-{3,}\s*$/, '').trim()
    const channel = /^Channel: (.*?) \(ID: ([A-Z0-9]+)\)/m.exec(block)
    const ts = /^Message_ts: (\d+\.\d+)/m.exec(block)?.[1] ?? ''
    if (!channel?.[2] || !ts) continue
    const permalink = /^Permalink: \[[^\]]*\]\((\S+?)\)/m.exec(block)?.[1] ?? ''
    const from = /^From: (.*?)(?: <[^>]*>)? \(ID: ([A-Z0-9]+)\)/m.exec(block)
    hits.push({
      kind,
      channel: channel[2],
      place: placeOf(channel[1] ?? ''),
      ts,
      threadTs: /[?&]thread_ts=(\d+\.\d+)/.exec(permalink)?.[1] ?? '',
      permalink,
      fromId: from?.[2] ?? '',
      fromName: from?.[1] ?? '',
      block: block.length > BLOCK_MOST ? `${block.slice(0, BLOCK_MOST)}…` : block,
    })
  }

  return { hits, cursor: /cursor `([^`]+)`/.exec(paging)?.[1] ?? '' }
}

export type SlackPick = { server: string; problem: string }

export const NO_SLACK = 'No Slack connector in this session.'

const SEARCH_TAIL = '__slack_search_public_and_private'

/** The servers that have the Slack search tool, as their names read in tool names. */
export function slackServersOf(toolNames: string[]): string[] {
  const found: string[] = []
  for (const name of toolNames) {
    if (!name.startsWith('mcp__') || !name.endsWith(SEARCH_TAIL)) continue
    const server = name.slice('mcp__'.length, name.length - SEARCH_TAIL.length)
    if (server && !found.includes(server)) found.push(server)
  }

  return found
}

/** The one server to read: the named one when loaded, the only one when none is named; otherwise none and why. */
export function pickSlackServer(found: string[], wanted: string): SlackPick {
  const name = wanted.trim()
  if (name && found.includes(name)) return { server: name, problem: '' }
  if (name) {
    return {
      server: '',
      problem: `slackServer is "${name}", but no Slack connector with that name is loaded in this session (loaded: ${found.join(', ') || 'none'}). Fix the name in this project's settings or connect it with /mcp. Nothing is read from another workspace.`,
    }
  }
  if (found.length === 0) return { server: '', problem: NO_SLACK }
  if (found.length === 1) return { server: found[0] ?? '', problem: '' }

  return {
    server: '',
    problem: `Several Slack connectors are loaded (${found.join(', ')}). Set slackServer in this project's settings to the one this project reads.`,
  }
}

/** A Slack tool's full name on one server. */
export function slackTool(server: string, tool: string): string {
  return `mcp__${server}__${tool}`
}

export function hitKey(hit: Pick<SlackHit, 'channel' | 'ts'>): string {
  return `${hit.channel}:${hit.ts}`
}

/** The users in a `slack_search_users` answer, concise format. */
export function parseUsers(raw: string): { name: string; id: string }[] {
  return textOf(raw)
    .text.split('\n')
    .map(line => /^\d+\.\s+(.+?)\s+-\s+(U[A-Z0-9]+)\b/.exec(line))
    .filter((found): found is RegExpExecArray => found !== null)
    .map(found => ({ name: found[1] ?? '', id: found[2] ?? '' }))
}

/** The one user a name means, or '' when there is none or more than one. */
export function oneUser(users: { name: string; id: string }[], who: string): string {
  if (users.length === 1) return users[0]?.id ?? ''
  const exact = users.filter(one => one.name.toLowerCase() === who.trim().toLowerCase())

  return exact.length === 1 ? (exact[0]?.id ?? '') : ''
}

const MANY = /,|&|\+|#|\/|\band\b|\bthread\b|\bchannel\b|\bgroup\b|\bteam\b|\bi\b|\bsvi\b/i

/** A `who` that names one person, not a group, a channel or a thread. */
export function isOnePerson(who: string): boolean {
  const name = who.trim()

  return name !== '' && !/^you$/i.test(name) && !MANY.test(name)
}

export type Target = { channel: string; threadTs: string }

/** Where a reply to a Slack permalink goes; undefined when the kind of conversation is unknown. */
export function targetOf(link: string, places: Record<string, Place>): Target | undefined {
  const found = /\/archives\/([CDG][A-Z0-9]+)\/p(\d{10})(\d{6})\b/.exec(link)
  if (!found?.[1]) return undefined
  const channel = found[1]
  const thread = /[?&]thread_ts=(\d+\.\d+)/.exec(link)?.[1]
  if (thread) return { channel, threadTs: thread }
  if (channel.startsWith('D')) return { channel, threadTs: '' }
  const place = places[channel]
  if (place === 'channel') return { channel, threadTs: `${found[2]}.${found[3]}` }
  if (place === 'dm' || place === 'group') return { channel, threadTs: '' }

  return undefined
}

/** The string under `key` anywhere in a JSON answer, or after `key:` in a text one. */
export function fieldOf(raw: string, key: string): string {
  try {
    const walk = (value: unknown): string => {
      if (value === null || typeof value !== 'object') return ''
      const body = value as Record<string, unknown>
      if (typeof body[key] === 'string') return body[key]
      for (const inner of Object.values(body)) {
        const found = walk(inner)
        if (found) return found
      }

      return ''
    }
    const found = walk(JSON.parse(raw))
    if (found) return found
  } catch {
    // Not JSON: look in the text.
  }
  const quoted = new RegExp(`"?${key}"?\\s*[:=]\\s*"?([^\\s"',}]+)`).exec(raw)

  return quoted?.[1] ?? ''
}

export function resultText(result: { content?: readonly unknown[] }): string {
  return (result.content ?? [])
    .map(block =>
      block !== null && typeof block === 'object' && 'text' in block && typeof block.text === 'string'
        ? block.text
        : '',
    )
    .join('\n')
}

/** The draft about to go into Slack; a pre-send check may change its text or stop it. */
export type Outgoing = { loop: BoardLoop; text: string }

export type PreSend = (draft: Outgoing) => Promise<{ text: string } | { deny: string }>

const PRE_SEND: PreSend[] = []

/** Adds a check that runs on every draft before it is put in Slack, in the order added. */
export function addPreSend(check: PreSend): void {
  PRE_SEND.push(check)
}

export async function beforeSend(draft: Outgoing): Promise<{ text: string } | { deny: string }> {
  let text = draft.text
  for (const check of PRE_SEND) {
    const answer = await check({ ...draft, text })
    if ('deny' in answer) return answer
    text = answer.text
  }

  return { text }
}
