import { styleText } from './style'
import type { BoardCheck, BoardDraft, BoardLinked, BoardLoop, BoardPr, BoardRun, BoardTab, BoardWork } from '../types'
import { cfg, has } from './config'
import { addLoop, closeLoop, loopIdOf, openOf, toInput } from './loops'
import type { Tree } from './map'
import { slackTool, type SlackHit } from './slack'
import { STYLE_TOOL, voiceAsk } from './voice'

const HOUR = 3_600_000
const DAY = 24 * HOUR
const WAITING_LONG = 2 * DAY
const UNSENT_LONG = DAY
const PR_URL = /^https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/pull\/\d+$/

export type Tone = 'error' | 'warning' | 'success' | 'suggestion'

export type Need = {
  id: string
  tone: Tone
  tag: string
  text: string
  tab: BoardTab
  target: string
}

export type Hint = { tone: Tone; text: string }

function days(ms: number): string {
  return ms >= DAY ? `${Math.floor(ms / DAY)}d` : `${Math.max(1, Math.floor(ms / HOUR))}h`
}

export const SLACK_URL = /^https:\/\/[\w-]+\.slack\.com\/archives\//

function prName(link: string): string {
  const number = /\/pull\/(\d+)$/.exec(link)?.[1]

  return number ? `#${number}` : 'the pull request'
}

function isSelf(loop: BoardLoop): boolean {
  return /^(you|me|myself)$/i.test(loop.who.trim())
}

function nameIn(login: string, who: string): boolean {
  const first = who.trim().split(/\s+/)[0]?.toLowerCase() ?? ''

  return first.length >= 3 && login.toLowerCase().includes(first)
}

function reviewAfter(loop: BoardLoop, pr: BoardPr | undefined) {
  if (!pr) return undefined

  return pr.reviews
    .filter(one => nameIn(one.login, loop.who) && Date.parse(one.at) > loop.createdAt)
    .sort((a, b) => b.at.localeCompare(a.at))[0]
}

export function workLine(work: BoardWork): string {
  return [
    work.changed > 0 ? `${work.changed} uncommitted file${work.changed === 1 ? '' : 's'}` : '',
    work.unpushed > 0 ? `${work.unpushed} unpushed commit${work.unpushed === 1 ? '' : 's'}` : '',
    work.unpushed < 0 ? 'branch not on the remote' : '',
  ]
    .filter(Boolean)
    .join(' · ')
}

export function isDirty(work: BoardWork): boolean {
  return work.changed > 0 || work.unpushed > 0
}

export function linksToCheck(loops: BoardLoop[], prs: BoardPr[], linked: BoardLinked): string[] {
  const open = new Set(prs.map(pr => pr.url))
  const links = loops
    .filter(loop => loop.closedAt === 0 && PR_URL.test(loop.link))
    .map(loop => loop.link)
    .filter(link => !open.has(link) && (linked[link]?.state ?? 'OPEN') === 'OPEN')

  return [...new Set(links)].slice(0, 8)
}

export function sweep(
  loops: BoardLoop[],
  prs: BoardPr[],
  linked: BoardLinked,
  now: number,
): { loops: BoardLoop[]; closed: BoardLoop[] } {
  let all = loops
  const closed: BoardLoop[] = []
  for (const loop of loops) {
    if (loop.closedAt > 0 || isSelf(loop) || !PR_URL.test(loop.link)) continue
    const pr = prs.find(one => one.url === loop.link)
    const state = linked[loop.link]?.state
    const review = loop.kind === 'waiting' ? reviewAfter(loop, pr) : undefined
    let note = ''
    if (!pr && (state === 'MERGED' || state === 'CLOSED')) {
      note = `Closed itself: ${prName(loop.link)} was ${state.toLowerCase()}${loop.kind === 'draft' ? ', nothing to send' : ''}.`
    } else if (pr && review?.state === 'APPROVED' && review.at > pr.committedAt) {
      note = `Closed itself: ${review.login} approved after your last commit.`
    }
    if (note) {
      all = closeLoop(all, loop.id, now, note)
      closed.push({ ...loop, note })
    }
  }

  return { loops: all, closed }
}

export function hintOf(
  loop: BoardLoop,
  prs: BoardPr[],
  linked: BoardLinked,
  now: number,
): Hint | undefined {
  const age = now - loop.createdAt
  const state = linked[loop.link]?.state
  if (loop.closedAt === 0 && loop.flags && loop.flags.length > 0) {
    return { tone: 'warning', text: `not my style: ${loop.flags.join(', ')}` }
  }
  if (loop.link && (state === 'MERGED' || state === 'CLOSED')) {
    return { tone: 'warning', text: `${prName(loop.link)} is ${state.toLowerCase()}, still needed?` }
  }
  if (loop.kind === 'waiting') {
    const review = reviewAfter(loop, prs.find(one => one.url === loop.link))
    if (review) {
      return { tone: 'success', text: `${review.login} reviewed since, may be answered` }
    }
    if (loop.createdAt > 0 && age >= WAITING_LONG) {
      return { tone: 'warning', text: `waiting ${days(age)}, nudge?` }
    }
  } else if (loop.kind === 'task') {
    if (loop.createdAt > 0 && age >= UNSENT_LONG) {
      return { tone: 'warning', text: `asked ${days(age)} ago` }
    }
  } else if (loop.createdAt > 0 && age >= UNSENT_LONG) {
    return { tone: 'warning', text: `unsent for ${days(age)}` }
  }

  return undefined
}

export function needsOf(input: {
  tree: Tree
  loops: BoardLoop[]
  work: BoardWork[]
  check: BoardCheck
  now: number
}): Need[] {
  const { tree, loops, work, check, now } = input
  const out: Need[] = []
  if (check.status === 'done' && check.newFailures.length > 0) {
    out.push({
      id: 'check',
      tone: 'error',
      tag: 'Tests',
      text: `Fix ${check.newFailures.length} new test failure${check.newFailures.length === 1 ? '' : 's'} from the last check`,
      tab: 'checks',
      target: '',
    })
  }
  const pr = (ball: string, tone: Tone) =>
    tree.active
      .filter(item => item.ball === ball)
      .forEach(item =>
        out.push({
          id: `pr-${item.pr.url}`,
          tone,
          tag: 'PR',
          text: `${item.label} · #${item.pr.number} ${item.pr.title}`,
          tab: 'prs',
          target: item.pr.url,
        }),
      )
  pr('blocked', 'error')
  pr('ready', 'success')
  pr('you', 'warning')
  for (const one of work.filter(isDirty)) {
    out.push({
      id: `work-${one.repo}`,
      tone: 'warning',
      tag: 'Code',
      text: `${one.repo} · ${workLine(one)}`,
      tab: 'loops',
      target: '',
    })
  }
  const waiting = openOf(loops, 'waiting')
  for (const loop of waiting.filter(isSelf)) {
    out.push({
      id: `loop-${loop.id}`,
      tone: 'warning',
      tag: 'Decide',
      text: loop.title,
      tab: 'loops',
      target: loop.id,
    })
  }
  for (const loop of [...openOf(loops, 'task')].reverse()) {
    out.push({
      id: `loop-${loop.id}`,
      tone: 'suggestion',
      tag: 'Do',
      text: `${loop.who || 'To do'} · ${loop.title}`,
      tab: 'loops',
      target: loop.id,
    })
  }
  for (const loop of [...openOf(loops, 'draft')].reverse()) {
    out.push({
      id: `loop-${loop.id}`,
      tone: 'warning',
      tag: 'Send',
      text: `${loop.who || 'Draft'} · ${loop.title}`,
      tab: 'loops',
      target: loop.id,
    })
  }
  for (const loop of waiting.filter(one => !isSelf(one))) {
    const age = now - loop.createdAt
    if (loop.createdAt > 0 && age >= WAITING_LONG) {
      out.push({
        id: `loop-${loop.id}`,
        tone: 'suggestion',
        tag: 'Nudge',
        text: `${loop.who} · ${loop.title} · ${days(age)}`,
        tab: 'loops',
        target: loop.id,
      })
    }
  }

  return out
}

function listed(loops: BoardLoop[]): string {
  return loops
    .map(
      loop =>
        `- ${loop.id} | ${loop.who} | since ${new Date(loop.createdAt).toISOString().slice(0, 16)}Z | ${loop.title}: ${loop.text}`,
    )
    .join('\n')
}

const FENCE = '```'

export const BLOCK = `Do not call any Workboard tool. End your answer with one fenced block that the Workboard reads and applies, and write nothing after it:

${FENCE}workboard
{"loops": [{"action": "add", "kind": "draft", "who": "...", "title": "...", "text": "...", "link": ""}, {"action": "close", "id": "..."}]}
${FENCE}

An "add" needs kind ("draft" for a message I should send, "waiting" for something owed to me, "task" for something I was asked to do that an agent can run), who, a short title and the full text; link is a pull request URL only when what is owed is a review of that pull request. A "task" also needs "run": {"label": "...", "mode": "read", "repo": "", "prompt": "..."}. A draft that goes with a file or document carries "attachment": the absolute file path or the doc link. A "close" needs the id. With nothing to save, leave the list empty.`

/** BLOCK, letting the style tool through and asking for what I really sent when Voice is on. */
export function blockText(): string {
  if (!has('voice')) return BLOCK

  return `${BLOCK.replace('Do not call any Workboard tool.', `Do not call any Workboard tool except ${STYLE_TOOL}.`)} When you close a draft because I already sent that message myself, add "sent": the text I actually sent.`
}

function voiced(): string {
  return has('voice') ? `\n\n${voiceAsk()}` : ''
}

function repos(): string {
  const names = Object.keys(cfg.checkouts)

  return names.length === 0
    ? '"" (this repository)'
    : `"" (this repository) or ${names.map(name => `"${name}"`).join(', ')}`
}

export const PR_ACTIONS = ['review', 'rereview', 'since', 'summarize', 'fix-comments', 'replies', 'fix-ci', 'resolve', 'explain', 'self-review', 'premerge', 'nudge']

export function tasksText(): string {
  return `Things I am asked to do: when a message or an action item asks me to do something that can be done or started from my computer (my checkouts, \`gh\`, Slack, Trello, the browser, my documents), add a loop of kind "task" for it. That covers a change someone asked for in a pull request, looking into a bug or an error, checking or reviewing a pull request, answering from the code, the data or the docs, writing a document, and moving, commenting on or attaching something in Trello. Give it who asked, a short title, text = what was asked in one or two lines with any detail that matters, link = the Slack permalink or the pull request URL, and "run":
- "label": the button, 2 to 5 words starting with a verb ("Rename the field in #412", "Look into the slow search", "Draft the release notes", "Move card 85 to Code Review").
- "mode": "work" for a code change (in a pull request: say which one and its branch), "make" for a document, a write-up, test cases, a sheet or any file I hand to someone, "act" for a change in Trello, GitHub or Slack, "read" when it only needs looking into and reporting back.
- "repo": ${repos()}.
- "prompt": the full instruction, written for someone who has not seen the conversation: what to do and why, where (repository, branch, pull request, ticket, file, environment), exactly what was asked (quote the asker's words when they are specific), what done looks like. Put in it the link to every example, template, format doc, spec or file that was shared with the ask (Slack file links, SharePoint, Google Drive, Figma, Trello, GitHub), with what each one is for. Never write that a doc cannot be read: the task is run with more tools than you have.
- "pr" and "prAction": only when the ask is exactly one of the Workboard's own pull request actions: "pr" is the pull request URL and "prAction" one of ${PR_ACTIONS.map(one => `"${one}"`).join(', ')} (review, re-review after changes, what changed since my review, summarize, fix the review comments, draft replies to comments, fix failing CI, resolve conflicts, explain it, review my own, pre-merge check, nudge the author). Leave both out otherwise.
Only make a task when there is real work to do on it. Skip what only I can do (a decision, a call, a meeting): that is a waiting loop with who "You" when it is a decision, otherwise nothing. When I also owe the person a reply ("on it", a question back, an answer), add that as a draft too. Do not add a task that is already open.`
}

/** How to read the source; with a server named, only that workspace's Slack tools. */
function sourceText(server = cfg.slackServer): string {
  const p = server ? slackTool(server, 'slack_') : 'slack_'
  const tools = server
    ? `the Slack tools whose names start with ${p} (this project's workspace; use no other Slack connector)`
    : 'the Slack connector tools'

  return `Before you start, read the source. When there is a Slack link, open that message with ${tools} and read the whole thread and the messages around it, in the channel and in any group DM it points to. Then open every example, template, format doc, spec or file that the ask, the thread or the task points to: a Slack file with ${p}read_file; Google Drive with the Drive connector; SharePoint, OneDrive, Figma or any other web page in the in-app browser, where I am usually signed in. When the ask names a format, an example or a template, follow it exactly: the same sections, headings, fields, order, numbering and length. If you cannot open it, tell me which link failed before writing anything; do not guess a format.`
}

const MODE_TEXT: Record<BoardRun['mode'], string> = {
  read: 'Look into it and tell me what you found, with the evidence. Change nothing.',
  work: 'Make the change on the branch named above, or on the pull request\'s branch. If my checkout is on another branch or has uncommitted work, use a separate git worktree instead of switching or stashing. Run the checks that cover it. Then show me the diff and wait: commit and push only when I say so.',
  make: '',
  act: 'Do exactly this action, once, in the tool it names. When something does not match what the task expects (another card, a merged pull request, a comment that is gone), stop and ask me instead of guessing. Slack only as a draft in my Slack drafts.',
}

function makeText(loop: BoardLoop): string {
  const day = new Date(loop.createdAt).toISOString().slice(0, 10)
  const folder = `~/Documents/Workboard/${day}-${loop.id.replace(/^task-/, '').slice(0, 40)}`

  return `Make the deliverable as a real document of mine, not only as text here. Use the same kind of file as the example: a Word example gets a .docx (with python-docx, or the docx skill when one is listed), a Google Doc example gets a new Google Doc in my own Drive that is not shared with anyone, a spreadsheet gets an .xlsx; with no example, write a .docx. Copy the example's layout and styles where you can. Save files in ${folder}. Never edit the team's shared document: I paste or upload it myself. Give me the file path or the doc link first, then a short summary and any open questions. Then work out who the document is for from the thread (the person who asked, or whoever the latest messages say to send it to) and save the message that goes with it as a draft for them in my style, with "attachment" set to the absolute file path or the doc link, and link set to the Slack message it answers.`
}

export function taskPrompt(loop: BoardLoop, server = cfg.slackServer): string {
  const run = loop.run
  const asked = `${loop.who || 'Someone'} asked: ${loop.text || loop.title}${loop.link ? ` (${loop.link})` : ''}`
  const how = run?.mode === 'make' ? makeText(loop) : MODE_TEXT[run?.mode ?? 'read']
  const where = run?.repo ? ` Work in the ${run.repo} checkout (${cfg.checkouts[run.repo] ?? 'see the Workboard settings'}).` : ''

  return `[Workboard task: ${run?.label ?? loop.title}] ${run?.prompt ?? loop.text}${where}\n\nWhere this came from: ${asked}\n\n${sourceText(server)}\n\n${how}\n\nThis is the open task ${loop.id} in the Workboard. When it is done and I agree, close it with the loops tool. If I should tell ${loop.who || 'them'} or anyone else something, save it as a draft for them with the loops tool, in my style; when it goes with a file or document, set its "attachment" to the absolute path or link so I can send them together.`
}

export const UPDATE_RULES = `Keep my open loops up to date with what you read; they are listed below with their ids. For each one that what you read touches:
- Close it, with a note of a few words saying where ("you told Priya in DM, 14:02", "done in the team call"), when it is done, sent, answered, or no longer needed.
- When something changed it (a new detail, a changed ask or scope, a new deadline, another person taking it over, a draft that no longer fits what was said since), add it again with the same id, kind and who and the updated title, text and, for a task, run. Say what changed.
- When something new matches an open loop, update that loop instead of adding a second one.
Leave a loop alone when nothing you read touches it, and leave it open when unsure.`

function known(loops: BoardLoop[]): string {
  const open = loops.filter(loop => loop.closedAt === 0)
  if (open.length === 0) return 'Open loops: none yet.'
  const line = (loop: BoardLoop) =>
    `- ${loop.id} | ${loop.kind} | ${loop.who || 'nobody named'} | since ${new Date(loop.createdAt).toISOString().slice(0, 16)}Z | ${loop.title}: ${loop.text}${loop.run ? ` | button "${loop.run.label}" (${loop.run.mode})` : ''}`

  return `${UPDATE_RULES}\n\nOpen loops:\n${open.map(line).join('\n')}`
}

export function inboxPrompt(note: string, loops: BoardLoop[]): string {
  return `[Workboard: Capture] I dictated or typed this note, so expect speech-to-text slips:\n\n${note.trim()}\n\nSplit it into open loops. A message I need to send becomes a draft: write the message out in my usual style for that person.\n\n${styleText()}${voiced()}\n\n Something I am waiting on from someone becomes a waiting loop, with who owes it and what is owed.\n\n${tasksText()}\n\nSend nothing to anyone. Before the block, answer with one line per loop added, updated or closed.\n\n${known(loops)}\n\n${blockText()}`
}

export function meetingsPrompt(loops: BoardLoop[]): string {
  const scope = `Use only meetings about my ${cfg.meetings.about} work: a meeting counts when its title or notes name ${cfg.meetings.signs.join(', ')}, or when ${cfg.meetings.people.join(', ')} took part and the talk is about ${cfg.meetings.about}. Skip every other meeting completely, even when it has action items for me: ${cfg.meetings.notThese.length > 0 ? `${cfg.meetings.notThese.join(', ')} are not ${cfg.meetings.about}, and a topic` : 'a topic'} shared with ${cfg.meetings.about} (the same product area, for example) does not make a meeting ${cfg.meetings.about}. When unsure, skip it.`

  return `[Workboard: Meetings] Look at my meetings from the last two working days with the meeting-notes connector tools (find them through ToolSearch, for example "meeting"). ${scope} From the meetings you use take the action items that are mine and the things someone owes me. ${tasksText()} Read only: change nothing in the notes and send nothing to anyone. If no meeting-notes tool is connected, say so and save nothing. Before the block, answer with one line naming the meetings used and one naming the meetings skipped, then one line per loop added, updated or closed.\n\n${known(loops)}\n\n${styleText()}${voiced()}\n\n${blockText()}`
}

export function nudgePrompt(loop: BoardLoop, examples = ''): string {
  const shown = examples ? `\n\nHow I write to ${loop.who || 'them'}, from my own Slack messages (already looked up for you):\n${examples}` : ''

  return `[Workboard: Draft nudge] I am still waiting on ${loop.who || 'someone'} for this: "${loop.title}". ${loop.text} Draft a short message I can send to ask where it stands, in my usual style for that person. Do not send or post anything. Save the message as one draft.\n\n${styleText()}${shown}\n\n${examples ? BLOCK : blockText()}`
}

export function slackDraftPrompt(loop: BoardLoop, server = cfg.slackServer): string {
  const p = server ? slackTool(server, 'slack_') : 'slack_'
  const how = server
    ? `with ${p}send_message_draft (load it through ToolSearch, "select:${p}send_message_draft,${p}search_users,${p}read_thread"). Use only tools whose names start with ${p}: that is this project's Slack workspace. If they are not there, create nothing and say why`
    : 'with slack_send_message_draft from the Slack connector tools (find them through ToolSearch, "slack")'
  const where = SLACK_URL.test(loop.link)
    ? `in the conversation of the Slack message at ${loop.link}: as a thread reply (thread_ts) when that message is in a thread or is a channel message, otherwise in the same DM or group DM`
    : `in my direct message with ${loop.who}`
  const unsure = SLACK_URL.test(loop.link)
    ? 'If no Slack tool is connected or you cannot open that message,'
    : `If no Slack tool is connected, if you cannot tell for certain which one person "${loop.who}" is, or if it would be a channel or a group,`

  const file = loop.attachment ?? ''
  const attach = !file
    ? ''
    : /^https?:\/\//.test(file)
      ? ` Add this link on its own line at the end of the message: ${file}`
      : ` The message goes with the file ${file} (expand ~ to my home folder). Slack drafts cannot hold a file, so first upload it privately: ${p}get_file_upload_url with its exact size in bytes, POST the bytes to the returned URL with curl (keep the URL in a shell variable, byte for byte), then ${p}complete_file_upload with only the file_id and a title, and NO channel_id, so the file is shared nowhere. Then add the file link it returns on its own line at the end of the message. If the file is missing or the upload fails, create nothing and say why.`

  return `[Workboard: Slack draft] I confirmed this in the Workboard: put the message below into my Slack drafts ${where}, ${how}. Do not send it: I send it myself from Slack. Use the text exactly as written, once.${attach} ${unsure} create nothing and say why. If Slack answers attached_draft_exists, say that a draft is already waiting in that conversation and create nothing. Keep the loop open: change no loops, so leave the list empty. Before the block, say where the draft is, with the channel link Slack returns.\n\n${BLOCK}\n\nMessage:\n${loop.text}`
}

export type SyncInput = {
  hits?: SlackHit[]
  prs?: BoardPr[]
  viewer?: string
  search?: string
  thread?: string
}

const KIND_LABEL: Record<SlackHit['kind'], string> = {
  toMe: 'to me',
  mine: 'mine',
  group: 'my groups and channels',
}

function prLine(pr: BoardPr, viewer: string): string {
  const whose = pr.author === viewer ? 'mine' : `by ${pr.author}, I review`

  return `- #${pr.number} ${pr.title} (${pr.repo}, ${pr.head} → ${pr.base}, ${whose}${pr.isDraft ? ', draft' : ''})`
}

export function syncPrompt(open: BoardLoop[], sinceAt: number, input: SyncInput = {}): string {
  const since = sinceAt > 0 ? `${new Date(sinceAt).toISOString().slice(0, 16)}Z` : 'the last 24 hours'
  const drafts = open.filter(loop => loop.kind === 'draft')
  const waiting = open.filter(loop => loop.kind === 'waiting')
  const tasks = open.filter(loop => loop.kind === 'task')
  const named = (tool: string) => (cfg.slackServer ? slackTool(cfg.slackServer, tool) : tool)
  const search = input.search || named('slack_search_public_and_private')
  const thread = input.thread || named('slack_read_thread')
  const hits = input.hits
  const viewer = input.viewer ?? ''
  const prs = (input.prs ?? []).filter(pr => viewer !== '' && (pr.author === viewer || pr.requested.includes(viewer) || pr.reviews.some(one => one.login === viewer)))
  const where = hits
    ? `The Workboard already searched Slack for you: DMs and mentions to me, my group DMs and channels since ${since}, and my own messages back to the oldest open loop. They are under "Slack messages" below, newest first, each with its channel id, Message_ts and permalink. Work from them. Open a thread with ${thread} only when a message is a thread reply you cannot judge without the rest of the thread. Search again with ${search} only when an open loop needs evidence these messages cannot hold, with one narrow query (only_my_channels, sort timestamp).`
    : `Search Slack with ${search} (only_my_channels, sort timestamp): DMs to me, mentions of me, my own messages, my group DMs and channels, from a day before each loop's time until now. Open a thread with ${thread} only when a message is a thread reply you cannot judge without the rest of the thread.`
  const listedHits = hits
    ? hits.length > 0
      ? `Slack messages:\n${hits.map(hit => `[${KIND_LABEL[hit.kind]}]\n${hit.block}`).join('\n\n---\n\n')}`
      : 'Slack messages: none in that window.'
    : ''
  const listedPrs = prs.length > 0 ? `My pull requests:\n${prs.slice(0, 20).map(pr => prLine(pr, viewer)).join('\n')}` : 'My pull requests: none known.'

  return `[Workboard: Sync with Slack] Bring my open loops in line with what was actually said on Slack. Read and search only: send, react, draft, schedule or edit nothing. My own messages are from:<@${cfg.slackUserId}>. ${where}

Drafts I still have to send: close one only when I already told that person the same thing in substance myself, in any wording or language, after or shortly before the draft was saved. A related but different message does not count. When the person wrote something after the draft was saved that changes or answers what it says, re-add the draft with the same id and a rewritten text in my style, and say so.

Answers I am waiting for: close one only when that person, or someone answering for them, clearly gave what is owed. When they gave part of it or moved the date, add it again with the same id and the updated text.

Messages that need my reply: since ${since}, in my DMs, group DMs and the channels I am in, threads included. What I am working on is in "My pull requests" and my open loops below. Add a draft only for a message that is clearly waiting on a reply from me in particular: a DM to me that asks me something or asks me to do something; a message anywhere that @-mentions me or names me and asks me something; a reply to something I wrote that asks me a question; or a question about my own pull request or my own ticket that nobody else has answered. Do not draft for: questions to the group or to everyone ("how is everyone", "can someone pick this up", status checks, standup asks); asks for a reviewer or for help that do not name me; announcements, FYIs, links, releases, thanks, "ok", "nice" and other messages that need no reply; discussions between other people, even about work I know; questions someone else is better placed to answer or has already started answering; decisions that are not mine; bots; things already in my open loops; and anything I or someone else already answered. When unsure whether I need to reply, do not add a draft. Add at most ${SYNC_NEW_MOST} new loops in one sync, the most direct and urgent first; the Workboard drops any beyond that. For each draft: who is the sender, a short title, the text is the reply I would send in my style below, and link is the Slack permalink of their message. Say in a draft only what these messages, my pull requests and the project facts support; leave out what you cannot confirm, or say I will check.

${tasksText()} In a sync, add a task only when a DM to me or a message that names or @-mentions me asks me to do something; a general ask to the group gets no task.

Tasks I was asked to do: close one when I said on Slack that it is done, or the person said it is no longer needed. When the asker changed or added to what they want, add it again with the same id and the updated text and run.

${UPDATE_RULES}

Give each close a note of a few words saying where, such as "you told Priya in DM, 14:02" or "Tomas answered in #dev, 11:30". Leave a loop open when unsure. If no Slack tool is connected, say so and close nothing. Before the block, answer with one line per loop: added, updated and how, closed and why, or still open.

${drafts.length > 0 ? `Drafts:\n${listed(drafts)}` : 'Drafts: none'}

${waiting.length > 0 ? `Waiting:\n${listed(waiting)}` : 'Waiting: none'}

${tasks.length > 0 ? `Tasks:\n${listed(tasks)}` : 'Tasks: none'}

${listedPrs}

${styleText({ facts: false })}${voiced()}

${blockText()} A "close" may carry a "note". A reply draft's link is the Slack permalink.${listedHits ? `\n\n${listedHits}` : ''}`
}

const QUOTE_LEAST = 12

export function quotesOf(text: string): string[] {
  const found: string[] = []
  let lines: string[] = []
  const flush = () => {
    const quote = lines.join('\n').trim()
    if (quote.length >= QUOTE_LEAST) found.push(quote)
    lines = []
  }
  for (const line of text.split('\n')) {
    const quoted = /^\s*>\s?(.*)$/.exec(line)
    if (quoted) lines.push(quoted[1] ?? '')
    else flush()
  }
  flush()

  return found
}

export function draftsOf(answer: string): BoardDraft[] {
  const found = /```workboard\s*\n([\s\S]*?)\n```/.exec(answer)
  const saved: BoardDraft[] = []
  if (found) {
    try {
      const body = JSON.parse(found[1] ?? '') as Record<string, unknown>
      for (const raw of Array.isArray(body.loops) ? body.loops : []) {
        const op = (raw ?? {}) as Record<string, unknown>
        const input = op.action === 'add' ? toInput(op) : undefined
        if (input && input.kind === 'draft' && input.text.trim() !== '') {
          saved.push({ who: input.who, text: input.text.trim() })
        }
      }
    } catch {
      // An unreadable block leaves the quotes.
    }
  }
  const text = found ? answer.replace(found[0], '') : answer
  const quotes = quotesOf(text)
    .filter(quote => !saved.some(one => one.text === quote))
    .map(quote => ({ who: '', text: quote }))

  return [...saved, ...quotes]
}

export type Correction = { id: string; who: string; draft: string; sent: string }

export type Applied = {
  text: string
  loops: BoardLoop[]
  cards: unknown
  matches: unknown
  attached: unknown
  saved: number
  closed: number
  skipped: number
  drafts: string[]
  corrections: Correction[]
}

/** The most new loops one Slack sync may add; updates to open loops do not count. */
export const SYNC_NEW_MOST = 3

export function applyAnswer(
  answer: string,
  loops: BoardLoop[],
  now: number,
  newMost = Number.POSITIVE_INFINITY,
): Applied {
  const found = /```workboard\s*\n([\s\S]*?)\n```/.exec(answer)
  const text = (found ? answer.replace(found[0], '') : answer).trim()
  const none = { text, loops, cards: undefined, matches: undefined, attached: undefined, saved: 0, closed: 0, skipped: 0, drafts: [], corrections: [] }
  if (!found) return none
  let body: Record<string, unknown>
  try {
    body = JSON.parse(found[1] ?? '') as Record<string, unknown>
  } catch {
    return { ...none, text: `${text}\n\nThe Workboard could not read what to save.`.trim() }
  }
  let all = loops
  let saved = 0
  let closed = 0
  let added = 0
  let skipped = 0
  const drafts: string[] = []
  const corrections: Correction[] = []
  for (const raw of Array.isArray(body.loops) ? body.loops : []) {
    const op = (raw ?? {}) as Record<string, unknown>
    if (op.action === 'close' && typeof op.id === 'string' && all.some(one => one.id === op.id)) {
      const old = all.find(one => one.id === op.id)
      if (old?.kind === 'draft' && typeof op.sent === 'string' && op.sent.trim() && op.sent.trim() !== old.text.trim()) {
        corrections.push({ id: old.id, who: old.who, draft: old.text, sent: op.sent.trim() })
      }
      all = closeLoop(all, op.id, now, typeof op.note === 'string' ? op.note.slice(0, 120) : '')
      closed += 1
    } else if (op.action === 'add') {
      const input = toInput(op)
      if (input) {
        const id = loopIdOf(input)
        const isNew = !all.some(one => one.id === id && one.closedAt === 0)
        if (isNew && added >= newMost) {
          skipped += 1
          continue
        }
        if (isNew) added += 1
        all = addLoop(all, input, now)
        saved += 1
        if (input.kind === 'draft' && input.text.trim()) drafts.push(id)
      }
    }
  }

  return { text, loops: all, cards: body.cards, matches: body.matches, attached: body.attached, saved, closed, skipped, drafts, corrections }
}
