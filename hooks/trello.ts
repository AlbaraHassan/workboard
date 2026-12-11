import type { BoardCard, BoardMatch, BoardPr, BoardTrello } from '../types'
import { cfg } from './config'

export const NO_TRELLO: BoardTrello = { fetchedAt: 0, cards: [] }

const WORKING_LISTS = /working|doing|in progress|review|test/i

function obj(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === 'object' ? (value as Record<string, unknown>) : {}
}

function text(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

export function toCards(raw: unknown): BoardCard[] {
  if (!Array.isArray(raw)) return []

  return raw.flatMap(one => {
    const card = obj(one)
    const title = text(card.title).trim()
    if (!title) return []

    return [
      {
        number: typeof card.number === 'number' ? card.number : 0,
        title,
        list: text(card.list).trim(),
        url: text(card.url).trim(),
        prs: Array.isArray(card.prs)
          ? card.prs.filter(link => typeof link === 'string' && /\/pull\/\d+/.test(link))
          : [],
      } satisfies BoardCard,
    ]
  })
}

const PULL = /^https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/pull\/\d+$/

export function toMatches(raw: unknown): BoardMatch[] {
  if (!Array.isArray(raw)) return []

  return raw.flatMap(one => {
    const match = obj(one)
    const pr = text(match.pr).trim()
    const card = typeof match.card === 'number' ? match.card : Number(match.card)
    if (!PULL.test(pr) || !Number.isFinite(card) || card <= 0) return []
    const sure = match.sure === 'high' || match.sure === 'low' ? match.sure : 'medium'

    return [
      {
        pr,
        card,
        cardUrl: text(match.cardUrl).trim(),
        cardTitle: text(match.cardTitle).trim(),
        sure,
        why: text(match.why).trim().slice(0, 120),
      } satisfies BoardMatch,
    ]
  })
}

export function toAttached(raw: unknown): { pr: string; card: number }[] {
  return toMatches(raw).map(({ pr, card }) => ({ pr, card }))
}

export function toTrello(raw: unknown): BoardTrello {
  const stored = obj(raw)

  return {
    fetchedAt: typeof stored.fetchedAt === 'number' ? stored.fetchedAt : 0,
    cards: toCards(stored.cards),
    matches: toMatches(stored.matches),
  }
}

export function withMatches(trello: BoardTrello, found: BoardMatch[]): BoardTrello {
  const prs = new Set(found.map(one => one.pr))
  const kept = (trello.matches ?? []).filter(one => !prs.has(one.pr))

  return { ...trello, matches: [...kept, ...found.filter(one => !cardOf(trello, one.pr))] }
}

export function withoutMatch(trello: BoardTrello, pr: string): BoardTrello {
  return { ...trello, matches: (trello.matches ?? []).filter(one => one.pr !== pr) }
}

export function withAttached(trello: BoardTrello, attached: { pr: string; card: number }[]): BoardTrello {
  const cards = trello.cards.map(card => {
    const added = attached.filter(one => one.card === card.number && !card.prs.includes(one.pr))

    return added.length === 0 ? card : { ...card, prs: [...card.prs, ...added.map(one => one.pr)] }
  })
  const done = new Set(attached.map(one => one.pr))

  return { ...trello, cards, matches: (trello.matches ?? []).filter(one => !done.has(one.pr)) }
}

function numbersIn(pr: BoardPr): number[] {
  const found = [
    ...pr.title.matchAll(/\[(\d{3,5})\]/g),
    ...pr.head.matchAll(/(?:^|[/_-])(\d{3,5})(?=[/_-]|$)/g),
  ].map(hit => Number(hit[1]))

  return [...new Set(found)]
}

export function guessMatches(trello: BoardTrello, loose: BoardPr[]): BoardMatch[] {
  const asked = new Set((trello.matches ?? []).map(one => one.pr))

  return loose.flatMap(pr => {
    if (asked.has(pr.url)) return []
    const card = numbersIn(pr)
      .map(number => trello.cards.find(one => one.number === number))
      .find(Boolean)
    if (!card) return []
    const where = pr.title.includes(`[${card.number}]`) ? 'the title' : 'the branch name'

    return [
      {
        pr: pr.url,
        card: card.number,
        cardUrl: card.url,
        cardTitle: card.title,
        sure: 'high',
        why: `${where} names card ${card.number}`,
      } satisfies BoardMatch,
    ]
  })
}

export function matchesOf(trello: BoardTrello, loose: BoardPr[]): BoardMatch[] {
  const open = new Set(loose.map(pr => pr.url))

  return [...(trello.matches ?? []).filter(one => open.has(one.pr)), ...guessMatches(trello, loose)]
}

export function cardOf(trello: BoardTrello, prUrl: string): BoardCard | undefined {
  return trello.cards.find(card => card.prs.includes(prUrl))
}

export function byList(cards: BoardCard[]): { list: string; cards: BoardCard[] }[] {
  const groups: { list: string; cards: BoardCard[] }[] = []
  for (const card of cards) {
    const group = groups.find(one => one.list === card.list)
    if (group) group.cards.push(card)
    else groups.push({ list: card.list, cards: [card] })
  }

  return groups
}

export function needsPr(card: BoardCard): boolean {
  return card.prs.length === 0 && WORKING_LISTS.test(card.list)
}

export function withoutCard(trello: BoardTrello, mine: BoardPr[]): BoardPr[] {
  return trello.fetchedAt === 0 ? [] : mine.filter(pr => !cardOf(trello, pr.url))
}

function boardId(): string {
  return cfg.trelloBoard.split('/b/')[1]?.split('/')[0] ?? ''
}

export function syncTrelloPrompt(): string {
  const BOARD_ID = boardId()

  return `[Workboard: Sync Trello] Read my cards on the Trello board ${cfg.trelloBoard} with the in-app browser tools (mcp__Claude_Browser__*, loaded through ToolSearch). Read only: change nothing on Trello, and close the tab you open. Take only the cards I am a member of that are not in Done, in board order, each with its card number, title, list name, card URL and the pull request links attached to it. Do not read or store descriptions or comments. In a tab on the board, same-origin fetches of /1/members/me?fields=id, /1/boards/${BOARD_ID}/lists?fields=name,pos and /1/boards/${BOARD_ID}/cards?fields=name,idList,idShort,shortUrl,idMembers,pos&attachments=true&attachment_fields=url give all of it without opening a card. Do not call any Workboard tool. If the browser is not signed in or a tool is refused, say so and end there. Otherwise answer with how many cards you read, by list, and end with one fenced block that the Workboard reads, with nothing after it:\n\n\`\`\`workboard\n{"cards": [{"number": 123, "title": "...", "list": "...", "url": "...", "prs": ["..."]}]}\n\`\`\``
}

export function attachPrompt(prs: BoardPr[], cards: BoardCard[]): string {
  const lines = prs.map(pr => `- #${pr.number} "${pr.title}" ${pr.url} (branch ${pr.head})`).join('\n')
  const known = cards.map(card => `- ${card.number} | ${card.list} | ${card.title} | ${card.url}`).join('\n')

  return `[Workboard: Find cards] These open pull requests of mine are not attached to any of my Trello cards on ${cfg.trelloBoard}. Work out which card each one belongs to. Read each pull request's description and commits with \`gh pr view <url> --json title,body,headRefName,commits\`: a card number or a card link in them settles it. Otherwise match on what the work is about. The cards I am a member of are below; when none fits, you may read the board with the in-app browser tools (mcp__Claude_Browser__*, loaded through ToolSearch) the same way, read only, and close the tab you open. Change nothing on Trello: I attach them from the Workboard. Leave out a pull request you cannot place. Before the block, answer with one line per pull request: the card and why, or "no card".\n\nPull requests:\n${lines}\n\nMy cards:\n${known || 'none in the snapshot yet'}\n\nDo not call any Workboard tool. End your answer with one fenced block that the Workboard reads, with nothing after it:\n\n\`\`\`workboard\n{"matches": [{"pr": "<pull request url>", "card": 123, "cardUrl": "...", "cardTitle": "...", "sure": "high", "why": "a few words"}]}\n\`\`\`\n\n"sure" is "high" when the pull request names the card, "medium" when the work clearly matches, "low" otherwise.`
}

function shortLink(url: string): string {
  return /\/c\/([A-Za-z0-9]+)/.exec(url)?.[1] ?? ''
}

export function attachCardPrompt(matches: BoardMatch[]): string {
  const lines = matches
    .map(one => `- pull request ${one.pr} → card ${one.card} "${one.cardTitle}" ${one.cardUrl} (card id for the API: ${shortLink(one.cardUrl) || 'find it from the card URL'})`)
    .join('\n')

  return `[Workboard: Attach to Trello] I confirmed this in the Workboard: attach each pull request below to its Trello card, as a link attachment, with the in-app browser tools (mcp__Claude_Browser__*, loaded through ToolSearch). In a tab on ${cfg.trelloBoard}, for each card: read its attachments with a same-origin fetch of /1/cards/<card id>/attachments?fields=url, and when the pull request is already attached, attach nothing. Otherwise POST /1/cards/<card id>/attachments with a JSON body {"url": "<pull request url>", "dsc": "<the value of the dsc cookie from document.cookie>"} and the header Content-Type: application/json. Leave a few seconds between requests, and wait and retry once on a 429. Change nothing else on Trello: no moves, no comments, no other fields. Close the tab you open. If the browser is not signed in or a tool is refused, say so and attach nothing. Before the block, answer with one line per pull request: attached, already attached, or failed and why.\n\n${lines}\n\nDo not call any Workboard tool. End your answer with one fenced block that the Workboard reads, listing only the pull requests that are now on their card, with nothing after it:\n\n\`\`\`workboard\n{"attached": [{"pr": "<pull request url>", "card": 123}]}\n\`\`\``
}
